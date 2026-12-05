import { keccak256, stringToHex, type Hex } from 'viem'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { parseAddress, paymentChain, paymentClient, testnetPaymentClient, PaymentError } from '@/lib/payments'

export const projectActions = ['swap', 'deposit', 'withdraw', 'lend', 'redeem-lending', 'call'] as const
export type Project = { enabled?: boolean; id: string; name?: string; account?: string; actions: string[]; maxGasCostWei: number }
export type ProjectFee = { mode: 'project'; symbol: 'MUSD'; amount: '0'; expires: number; proof: string }
const fields = ['payer', 'kind', 'source', 'output', 'amount', 'id'] as const

export async function projectPolicy(digest: string): Promise<Project | undefined> {
  const policies = JSON.parse(process.env.SATSRELAY_SPONSOR_POLICIES ?? '{}')
  const policy = Object.hasOwn(policies, digest) ? policies[digest] : await issuedProjectPolicy(digest)
  if (!policy) return
  if (typeof policy.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(policy.id) || !Array.isArray(policy.actions) ||
      !policy.actions.every((action: string) => (projectActions as readonly string[]).includes(action)) ||
      (policy.enabled !== undefined && typeof policy.enabled !== 'boolean') ||
      !Number.isSafeInteger(policy.maxGasCostWei) || policy.maxGasCostWei <= 0) {
    throw new PaymentError(503, 'The project sponsorship policy is invalid.')
  }
  return policy
}

function proof(key: string, project: Project, order: unknown, expires: number) {
  const input = order as Record<string, unknown> | null
  return createHmac('sha256', key).update(JSON.stringify([
    'SatsRelay project sponsorship', project.id, expires, ...fields.map((field) => input?.[field]),
  ])).digest('hex')
}

export function projectFee(key: string, project: Project, order: unknown): ProjectFee {
  const expires = Math.floor(Date.now() / 1000) + 90
  return { mode: 'project', symbol: 'MUSD', amount: '0', expires, proof: proof(key, project, order, expires) }
}

export function verifyProjectFee(key: string, project: Project, order: unknown, input: unknown): ProjectFee {
  const fee = input as Partial<ProjectFee>
  if (fee?.mode !== 'project' || fee.symbol !== 'MUSD' || fee.amount !== '0' ||
      typeof fee.expires !== 'number' || !Number.isSafeInteger(fee.expires) ||
      fee.expires <= Math.floor(Date.now() / 1000) || typeof fee.proof !== 'string' || !/^[0-9a-f]{64}$/.test(fee.proof) ||
      !timingSafeEqual(Buffer.from(fee.proof, 'hex'), Buffer.from(proof(key, project, order, fee.expires), 'hex'))) {
    throw new PaymentError(409, 'Get a fresh sponsorship quote for this project.')
  }
  return fee as ProjectFee
}

function redisSettings() {
  if (process.env.SATSRELAY_BUDGET_REDIS_URL || process.env.SATSRELAY_BUDGET_REDIS_TOKEN) {
    return { url: process.env.SATSRELAY_BUDGET_REDIS_URL, token: process.env.SATSRELAY_BUDGET_REDIS_TOKEN }
  }
  if (process.env.KV_REST_API_URL || process.env.KV_REST_API_TOKEN) {
    return { url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN }
  }
  return { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN }
}

export function hasSharedProjectStorage() {
  const { url, token } = redisSettings()
  return Boolean(url && token)
}

export async function redis(command: (string | number)[]) {
  const { url, token } = redisSettings()
  if (!url || !token) throw new PaymentError(503, 'Project budget storage is unavailable.')
  try {
    const endpoint = new URL(url)
    if (endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' &&
        !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)))) {
      throw new Error()
    }
    const response = await fetch(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(command) })
    const body = await response.json()
    if (!response.ok || body.error || !Object.hasOwn(body, 'result')) throw new Error()
    return body.result as unknown
  } catch {
    throw new PaymentError(503, 'Project budget storage is unavailable.')
  }
}

export const issuedProjectKey = (digest: string) => `satsrelay:{onboarding}:key:${digest}`

export async function issuedProjectPolicy(digest: string): Promise<Project | undefined> {
  const { url, token } = redisSettings()
  if (!url && !token) return
  const stored = await redis(['GET', issuedProjectKey(digest)])
  return typeof stored === 'string' ? JSON.parse(stored) as Project : undefined
}

const rateLimit = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
return count
`

export async function checkSharedProjectRate(digest: string, limit = 30) {
  const { url, token } = redisSettings()
  if (!url && !token) return false
  const count = await redis(['EVAL', rateLimit, 1, `satsrelay:api-limit:${digest}`])
  if (typeof count !== 'number' || !Number.isSafeInteger(count)) {
    throw new PaymentError(503, 'Project request limits are unavailable.')
  }
  if (count > limit) throw new PaymentError(429, 'Project request limit reached. Try again shortly.')
  return true
}

const budgetKey = (project: Project) => `satsrelay:{${project.id}}:budget-wei`
const configuredDailySponsorLimit = process.env.SATSRELAY_DAILY_SPONSOR_LIMIT_WEI
const dailySponsorLimit = configuredDailySponsorLimit && /^[1-9]\d{0,14}$/.test(configuredDailySponsorLimit)
  ? BigInt(configuredDailySponsorLimit) : 15_000_000_000_000n
export const projectPoliciesActive = process.env.SATSRELAY_PROJECT_POLICIES_ACTIVE === 'true'
const sponsorUsageKey = (project: Project, chainId: number) =>
  `satsrelay:{${project.id}}:sponsor-usage${chainId === 31611 ? ':testnet' : ''}:${new Date().toISOString().slice(0, 10)}`

export async function canSponsor(project: Project | undefined, kind: unknown, amount: bigint, chainId: number = paymentChain.id): Promise<boolean> {
  if (!project || !projectAllowsAction(project, kind) || amount > BigInt(project.maxGasCostWei)) return false
  const usage = String(await redis(['GET', sponsorUsageKey(project, chainId)]) ?? '0')
  return /^[0-9]+$/.test(usage) && BigInt(usage) + amount <= dailySponsorLimit
}

export function projectAllowsAction(project: Project, kind: unknown) {
  return project.enabled !== false && typeof kind === 'string' && project.actions.includes(kind)
}

const reserve = `
if tonumber(redis.call('TIME')[1]) >= tonumber(ARGV[5]) then return -2 end
local policy = redis.call('GET', KEYS[5])
local paid = ARGV[4] == 'call'
if policy and ARGV[7] == 'true' then
  local settings = cjson.decode(policy)
  if not settings.enabled or (not paid and tonumber(ARGV[1]) > settings.maxGasCostWei) then return 0 end
  local allowed = false
  for _, action in ipairs(settings.actions) do if action == ARGV[4] then allowed = true end end
  if not allowed then return 0 end
end
if redis.call('EXISTS', KEYS[2], KEYS[3]) > 0 then return -1 end
if not paid then
  local used = tonumber(redis.call('GET', KEYS[1]) or '0')
  if not used or used + tonumber(ARGV[1]) > tonumber(ARGV[6]) then return 0 end
  redis.call('INCRBY', KEYS[1], ARGV[1])
  redis.call('EXPIRE', KEYS[1], 172800)
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', 86400)
redis.call('SET', KEYS[3], ARGV[1])
redis.call('SET', KEYS[6], 'satsrelay')
if ARGV[8] ~= '' then
  redis.call('SET', KEYS[7], ARGV[8], 'EXAT', ARGV[5])
  redis.call('SET', KEYS[8], ARGV[5], 'EX', 86400)
end
redis.call('LPUSH', KEYS[4], ARGV[3])
redis.call('LTRIM', KEYS[4], 0, 99)
return 1
`

function projectClaimKey(project: Project, order: unknown, chainId: number) {
  const input = order as Record<string, unknown>
  return `satsrelay:{${project.id}}:action${chainId === 31611 ? ':testnet' : ''}:${String(input.payer).toLowerCase()}:${String(input.id).toLowerCase()}`
}

export async function existingProjectTransaction(project: Project, order: unknown, chainId: number = paymentChain.id) {
  const stored = await redis(['GET', projectClaimKey(project, order, chainId)])
  return typeof stored === 'string' && /^0x[0-9a-f]{64}$/i.test(stored) ? stored : undefined
}

const broadcastKey = (project: Project, hash: string, chainId: number) =>
  `satsrelay:{${project.id}}:broadcast:${chainId}:${hash.toLowerCase()}`

export async function projectBroadcastDeadline(project: Project, hash: Hex, chainId: number) {
  const stored = await redis(['GET', broadcastKey(project, hash, chainId) + ':deadline'])
  const seconds = Number(stored)
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
}

export async function pendingProjectBroadcast(project: Project, hash: Hex, chainId: number) {
  const raw = await redis(['GET', broadcastKey(project, hash, chainId)])
  if (typeof raw === 'string' && /^0x[0-9a-f]+$/i.test(raw) && keccak256(raw as Hex) === hash.toLowerCase()) return raw as Hex
}

export async function debitProject(project: Project, order: unknown, cost: bigint, hash: string, expires: number, chainId: number = paymentChain.id, serializedTransaction?: Hex) {
  const input = order as Record<string, unknown>
  if (typeof input.kind !== 'string' || !projectAllowsAction(project, input.kind) || (input.kind !== 'call' && cost > BigInt(project.maxGasCostWei))) {
    throw new PaymentError(409, 'Project sponsorship is unavailable. Request a new quote.')
  }
  const result = await redis(['EVAL', reserve, 8, sponsorUsageKey(project, chainId), projectClaimKey(project, order, chainId),
    transactionKey(project, hash), activityKey(project), policyKey(project), fundingSourceKey(project, hash), broadcastKey(project, hash, chainId), broadcastKey(project, hash, chainId) + ':deadline',
    cost.toString(), hash, JSON.stringify({ hash, kind: input.kind, createdAt: Date.now(), sponsor: 'SatsRelay', chainId }),
    input.kind, expires, dailySponsorLimit.toString(), String(projectPoliciesActive), serializedTransaction ?? ''])
  if (result === -2) throw new PaymentError(409, 'The sponsorship quote expired. Request a new quote.')
  if (result === -1) throw new PaymentError(409, 'This sponsored action has already been submitted.')
  if (result !== 1) throw new PaymentError(409, 'SatsRelay sponsorship is unavailable under the current limits.')
}

const unlock = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

const localBroadcastLocks = new Set<string>()

export async function withSponsorBroadcastLock<T>(sponsor: string, task: (hold: () => void) => Promise<T>, chainId: number = paymentChain.id) {
  // Legacy installations without project sponsorship keep their existing local lock.
  const { url, token } = redisSettings()
  const key = `satsrelay:broadcast:${chainId}:${sponsor.toLowerCase()}`
  if (!url && !token && !process.env.SATSRELAY_SPONSOR_POLICIES) {
    if (localBroadcastLocks.has(key)) throw new PaymentError(429, 'The SatsRelay sponsor is submitting another action. Retry shortly.')
    localBroadcastLocks.add(key)
    try { return await task(() => undefined) }
    finally { localBroadcastLocks.delete(key) }
  }
  const owner = randomUUID()
  if (await redis(['SET', key, owner, 'NX', 'PX', 90_000]) !== 'OK') {
    throw new PaymentError(429, 'The SatsRelay sponsor is submitting another action. Retry shortly.')
  }
  let hold = false
  try {
    return await task(() => { hold = true })
  } finally {
    if (!hold) await redis(['EVAL', unlock, 1, key, owner]).catch(() => undefined)
  }
}

export function projectGasCharge(gasCost: bigint) {
  return (gasCost * 10_010n + 9_999n) / 10_000n
}

const transactionKey = (project: Project, hash: string) => `satsrelay:{${project.id}}:tx:${hash.toLowerCase()}`
const fundingSourceKey = (project: Project, hash: string) => `${transactionKey(project, hash)}:funding-source`

const settle = `
local reserved = tonumber(redis.call('GET', KEYS[2]))
if not reserved or reserved < 0 then return 0 end
local actual = tonumber(ARGV[1])
if actual > reserved then return -1 end
if redis.call('GET', KEYS[3]) ~= 'satsrelay' then
  redis.call('INCRBY', KEYS[1], string.format('%.0f', reserved - actual))
end
redis.call('SET', KEYS[2], '-' .. ARGV[1])
return 1
`

export async function projectTransactionBilling(project: Project, hash: string, gasCost?: bigint) {
  const key = transactionKey(project, hash)
  const stored = await redis(['GET', key])
  const amount = typeof stored === 'number' && Number.isSafeInteger(stored) ? String(stored) : stored
  if (typeof amount !== 'string' || !/^-?[0-9]+$/.test(amount)) return
  if (amount.startsWith('-')) return { status: 'settled', chargeWei: amount.slice(1) } as const
  if (gasCost === undefined) return { status: 'reserved' } as const
  const charge = projectGasCharge(gasCost)
  const result = await redis(['EVAL', settle, 3, budgetKey(project), key, fundingSourceKey(project, hash), charge.toString()])
  if (result === -1) throw new PaymentError(503, 'The project gas charge requires reconciliation.')
  return { status: 'settled', chargeWei: charge.toString() } as const
}

export async function recordProjectActivity(project: Project, order: unknown, gasCost: bigint, hash: string, chainId: number) {
  const input = order as Record<string, unknown>
  if (typeof input.kind !== 'string' || !projectActions.includes(input.kind as typeof projectActions[number]) ||
      !/^0x[0-9a-f]{64}$/i.test(hash) || gasCost <= 0n) return
  const key = transactionKey(project, hash)
  const recorded = await redis(['SET', key, projectGasCharge(gasCost).toString(), 'EX', 86400, 'NX'])
  if (recorded !== 'OK') return
  await redis(['SET', fundingSourceKey(project, hash), 'satsrelay', 'EX', 86400])
  await redis(['LPUSH', activityKey(project), JSON.stringify({
    hash, kind: input.kind, createdAt: Date.now(), sponsor: 'SatsRelay', chainId,
  })])
  await redis(['LTRIM', activityKey(project), 0, 99])
}

const policyKey = (project: Project) => `satsrelay:{${project.id}}:policy`
const activityKey = (project: Project) => `satsrelay:{${project.id}}:activity`

export async function loadProjectPolicy(digest: string) {
  const defaults = await projectPolicy(digest)
  if (!defaults) return
  const stored = await redis(['GET', policyKey(defaults)])
  if (stored === null) return defaults
  if (typeof stored !== 'string') throw new PaymentError(503, 'Project policy could not be read.')
  const settings = JSON.parse(stored) as Project
  if (!settings || typeof settings.enabled !== 'boolean' || !Array.isArray(settings.actions) ||
      !Number.isSafeInteger(settings.maxGasCostWei) || settings.maxGasCostWei <= 0) {
    throw new PaymentError(503, 'Project policy could not be read.')
  }
  return {
    id: defaults.id, name: defaults.name, enabled: defaults.enabled !== false && settings.enabled,
    actions: defaults.actions.filter((action) => settings.actions.includes(action)),
    maxGasCostWei: Math.min(defaults.maxGasCostWei, settings.maxGasCostWei),
  }
}

export async function saveProjectPolicy(digest: string, input: unknown) {
  const defaults = await projectPolicy(digest)
  if (!defaults) throw new PaymentError(403, 'This key has no sponsorship project.')
  const data = input as Partial<Project> | null
  if (!data || typeof data.enabled !== 'boolean' || (data.enabled && defaults.enabled === false) ||
      !Array.isArray(data.actions) || data.actions.length > projectActions.length ||
      !data.actions.every((action) => defaults.actions.includes(action)) ||
      (data.enabled && data.actions.length === 0) ||
      typeof data.maxGasCostWei !== 'number' || !Number.isSafeInteger(data.maxGasCostWei) ||
      data.maxGasCostWei <= 0 || data.maxGasCostWei > defaults.maxGasCostWei) {
    throw new PaymentError(400, 'Choose allowed actions and a spending cap within the project limit.')
  }
  await redis(['SET', policyKey(defaults), JSON.stringify({
    enabled: data.enabled, actions: [...new Set(data.actions)], maxGasCostWei: data.maxGasCostWei,
  })])
}

export async function projectOverview(digest: string) {
  const defaults = await projectPolicy(digest)
  const project = await loadProjectPolicy(digest)
  if (!defaults || !project) throw new PaymentError(403, 'This key has no sponsorship project.')
  const [balance, entries] = await Promise.all([redis(['GET', budgetKey(project)]), redis(['LRANGE', activityKey(project), 0, 19])])
  if (!Array.isArray(entries)) throw new PaymentError(503, 'Project activity could not be read.')
  const records = entries.map((entry) => JSON.parse(String(entry)) as { hash: string; kind: string; createdAt: number; chainId?: number })
  const amounts = records.length ? await redis(['MGET', ...records.map(({ hash }) => transactionKey(project, hash))]) : []
  if (!Array.isArray(amounts)) throw new PaymentError(503, 'Gas charges could not be read.')
  const activity = records.flatMap((item, index) => {
    const value = String(amounts[index] ?? '')
    if (!/^-?[0-9]+$/.test(value)) return []
    return [{ ...item, status: value.startsWith('-') ? 'settled' : 'reserved', amountWei: value.replace(/^-/, '') }]
  })
  return {
    project: { ...project, enabled: project.enabled !== false },
    limits: { actions: defaults.actions, maxGasCostWei: defaults.maxGasCostWei },
    balanceWei: String(balance ?? '0'),
    projectPoliciesActive,
    funding: projectFunding(project),
    activity,
  }
}

const fundingConfirmations = 12

function projectFunding(project: Project) {
  const address = parseAddress(process.env.SATSRELAY_FUNDING_ADDRESS)
  if (!address) return null
  const data = keccak256(stringToHex(`SatsRelay Mezo gas budget v1:${project.id}`))
  return { address, data, confirmations: fundingConfirmations }
}

const credit = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
local updated = redis.pcall('INCRBY', KEYS[1], ARGV[1])
if type(updated) == 'table' and updated.err then return -1 end
redis.call('SET', KEYS[2], ARGV[1])
return 1
`

export async function creditProjectDeposit(project: Project, hash: Hex) {
  const funding = projectFunding(project)
  if (!funding) throw new PaymentError(503, 'Wallet top-ups are unavailable.')
  const [transaction, receipt, tip] = await Promise.all([
    paymentClient.getTransaction({ hash }),
    paymentClient.getTransactionReceipt({ hash }),
    paymentClient.getBlockNumber({ cacheTime: 0 }),
  ]).catch((error) => {
    if (error instanceof Error && ['TransactionNotFoundError', 'TransactionReceiptNotFoundError'].includes(error.name)) {
      throw new PaymentError(409, 'The deposit is awaiting confirmation.')
    }
    throw error
  })
  if (receipt.status !== 'success' || transaction.to?.toLowerCase() !== funding.address.toLowerCase() ||
      transaction.from.toLowerCase() === funding.address.toLowerCase() ||
      transaction.input.toLowerCase() !== funding.data.toLowerCase() || transaction.value <= 0n) {
    throw new PaymentError(400, 'This transaction is not a valid deposit for this project.')
  }
  if (transaction.blockHash !== receipt.blockHash || tip - receipt.blockNumber + 1n < BigInt(fundingConfirmations)) {
    throw new PaymentError(409, `The deposit needs ${fundingConfirmations} Mezo confirmations.`)
  }
  const [canonical, treasuryCode] = await Promise.all([
    paymentClient.getBlock({ blockNumber: receipt.blockNumber }),
    paymentClient.getCode({ address: funding.address, blockNumber: receipt.blockNumber }),
  ])
  if (canonical.hash !== receipt.blockHash) throw new PaymentError(409, 'The deposit is awaiting final confirmation.')
  if (treasuryCode && treasuryCode !== '0x') throw new PaymentError(400, 'The configured treasury cannot receive wallet top-ups.')
  const deposit = `satsrelay:{${project.id}}:deposit:${hash.toLowerCase()}`
  const result = await redis(['EVAL', credit, 2, budgetKey(project), deposit, transaction.value.toString()])
  if (result === -1) throw new PaymentError(409, 'The deposit exceeds the supported budget balance. Contact SatsRelay.')
  if (result !== 0 && result !== 1) throw new PaymentError(503, 'The deposit could not be credited.')
}

export async function reconcileProjectCharge(project: Project, hash: Hex, testnet = false) {
  const client = testnet ? testnetPaymentClient : paymentClient
  const receipt = await client.getTransactionReceipt({ hash }).catch((error) => {
    if (error instanceof Error && error.name === 'TransactionReceiptNotFoundError') return undefined
    throw error
  })
  const confirmed = receipt && await client.getBlockNumber({ cacheTime: 0 }) > receipt.blockNumber
  return projectTransactionBilling(project, hash, confirmed ? receipt.gasUsed * receipt.effectiveGasPrice : undefined)
}
