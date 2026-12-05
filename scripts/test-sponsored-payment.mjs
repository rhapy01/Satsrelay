import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { registerHooks } from 'node:module'
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, http, parseAbi, parseEventLogs, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { compilePermitSwap } from './compile-permit-swap.mjs'
import { compileSponsoredPayment } from './compile-sponsored-payment.mjs'
import { signQuote } from '../packages/satsrelay-sdk/index.js'

const url = process.env.SATSPAY_FORK_RPC_URL ?? 'http://127.0.0.1:18545'
const projectOnly = process.argv.includes('--project-only')
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) throw new Error('Use a local Anvil fork.')
const transport = http(url)
const client = createPublicClient({ transport })
if (await client.getChainId() !== 31612) throw new Error('Use a Mezo Mainnet fork.')
const sponsorKey = generatePrivateKey()
const sponsor = privateKeyToAccount(sponsorKey)
let payer = privateKeyToAccount(generatePrivateKey())
const recipient = privateKeyToAccount(generatePrivateKey())
const wallet = createWalletClient({ account: sponsor, transport })
await client.request({ method: 'anvil_setBalance', params: [sponsor.address, toHex(10n ** 18n)] })
const artifact = await compileSponsoredPayment()
const deployment = await wallet.deployContract({ ...artifact, chain: null })
const { contractAddress: gateway } = await client.waitForTransactionReceipt({ hash: deployment })
assert.ok(gateway)
assert.equal(await client.getCode({ address: gateway }), artifact.runtime)
process.env.ALL_PRIVATE_KEYS = sponsorKey
process.env.SATSRELAY_PROJECT_POLICIES_ACTIVE = 'true'
process.env.SATSRELAY_DAILY_SPONSOR_LIMIT_WEI = '900000000000000'
process.env.AUROVE_MAX_GAS_COST_WEI = '1000000000000000'
process.env.DEFI_MAX_GAS_COST_WEI = '1000000000000000'
process.env.SATSPAY_MEZO_RPC_URL = url
process.env.SATSPAY_MEZO_RPC_TIMEOUT_MS = '45000'
process.env.SPONSORED_PAYMENT_GATEWAY_MAINNET = gateway
const permitArtifact = await compilePermitSwap()
const permitHash = await wallet.deployContract({ ...permitArtifact, chain: null })
const permitDeploy = await client.waitForTransactionReceipt({ hash: permitHash })
assert.ok(permitDeploy.contractAddress)
process.env.PERMIT_SWAP_ALL_ROUTES_MAINNET = permitDeploy.contractAddress
const vaultArtifact = await compilePermitSwap('PermitVault')
const vaultHash = await wallet.deployContract({ ...vaultArtifact, chain: null })
const vaultDeployment = await client.waitForTransactionReceipt({ hash: vaultHash })
assert.ok(vaultDeployment.contractAddress)
process.env.PERMIT_VAULT_MAINNET = vaultDeployment.contractAddress
process.env.PROJECT_PERMIT_SWAP_MAINNET = permitDeploy.contractAddress
process.env.PROJECT_PERMIT_VAULT_MAINNET = vaultDeployment.contractAddress
const forwarderRegistration = await wallet.writeContract({
  address: '0xE6F919e62c370Ef04EDF4cA5E2a901Ea1aa87085',
  abi: parseAbi(['function registerDomainSeparator(string name,string version)']),
  functionName: 'registerDomainSeparator', args: ['SatsRelay Vault', '1'], chain: null,
})
assert.equal((await client.waitForTransactionReceipt({ hash: forwarderRegistration })).status, 'success')
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context)
    if (specifier.startsWith('@/lib/')) return nextResolve(new URL('../lib/' + specifier.slice(6) + '.ts', import.meta.url).href, context)
    if (specifier === './mezo' && context.parentURL?.endsWith('/lib/payments.ts')) {
      return nextResolve(new URL('../lib/mezo.ts', import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { GET: discovery, POST: relay } = await import('../app/api/relay/aurove/route.ts')
const { POST: projectRelay } = await import('../app/api/v1/defi/route.ts')
const { GET: consoleGet, PATCH: consolePatch, POST: consolePost } = await import('../app/api/v1/projects/route.ts')
const { POST: openConsoleSession } = await import('../app/api/v1/projects/session/route.ts')
const { signAuroveAuthorization } = await import('../lib/sign-aurove-authorization.ts')
const { GET: verify } = await import('../app/api/v1/payments/verify/route.ts')
hooks.deregister()
const realFetch = globalThis.fetch
let marketFresh = false
globalThis.fetch = (input, options) => String(input).startsWith('https://api.coingecko.com/')
  ? Promise.resolve(Response.json({ mezo: { btc: 0.000004, last_updated_at: Math.floor(Date.now() / 1000) - (marketFresh ? 0 : 301) } }))
  : realFetch(input, options)
assert.equal((await (await discovery()).json()).quotes.MEZO, undefined)
marketFresh = true
const discoveryData = await (await discovery()).json()
assert.deepEqual(Object.keys(discoveryData.tokens), ['avBTCm', 'avMEZOm'])
const { quotes, feeTokens } = discoveryData
const gasBudget = 300000n * (await client.estimateFeesPerGas()).maxFeePerGas
const btcFee = BigInt(quotes.avBTCm.amount)
assert.equal(btcFee, (gasBudget * 10010n + 9999n) / 10000n)
assert.equal(BigInt(quotes.MEZO.amount), (gasBudget * 10010n * 10n ** 18n + 10000n * 4000000000000n - 1n) / (10000n * 4000000000000n))
assert.ok(BigInt(quotes.MUSD.amount) > 0n)

async function post(handler, body) {
  const response = await handler(new Request('http://localhost/api/v1/payments', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
  const value = await response.json()
  assert.ok(response.ok, JSON.stringify(value))
  return value
}

const cases = [
  ['avBTCm', 'avBTCm'],
  ['avBTCm', 'MUSD'],
  ['avMEZOm', 'avMEZOm'],
]
const holders = ['0x7efb386675d75280D39Aae42964A6776DE0ee0bD', '0x9CBc1537d255768b431488305b1C7EFc2ac95022', '0xE639b9B1fb72C8ea2Fea246Ba0ad0ed7ddfB0E1C', '0x2E529ff21a21175F258DE697Bbd80ed03080d32a', '0x4d094eA480140e19f0e1488D31751b0dd7B757fa']
async function fund(token, amount) {
  const sources = token === feeTokens.mUSDC.address ? ['0xEd812AEc0Fecc8fD882Ac3eccC43f3aA80A6c356', ...holders] : holders
  const balances = await Promise.all(sources.map(holder => client.readContract({
    abi: erc20Abi, address: token, functionName: 'balanceOf', args: [holder],
  })))
  const holder = sources[balances.findIndex(balance => balance >= amount)]
  assert.ok(holder, `No funded fixture wallet for ${token} at this fork block`)
  await client.request({ method: 'anvil_setBalance', params: [holder, toHex(10n ** 18n)] })
  await client.request({ method: 'anvil_impersonateAccount', params: [holder] })
  const funding = await client.request({ method: 'eth_sendTransaction', params: [{
    from: holder,
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [payer.address, amount] }),
  }] })
  assert.equal((await client.waitForTransactionReceipt({ hash: funding })).status, 'success')
  await client.request({ method: 'anvil_stopImpersonatingAccount', params: [holder] })

}

for (const [index, [symbol, feeSymbol]] of (projectOnly ? [] : cases).entries()) {
  const token = feeTokens[symbol].address
  const feeToken = feeTokens[feeSymbol].address
  const quote = quotes[feeSymbol]
  const feeAmount = BigInt(quote.amount)
  const recipientBefore = await client.readContract({ abi: erc20Abi, address: token, functionName: 'balanceOf', args: [recipient.address] })
  const feeBefore = await client.readContract({ abi: erc20Abi, address: feeToken, functionName: 'balanceOf', args: [sponsor.address] })
  await fund(token, 1n + (token === feeToken ? feeAmount : 0n))
  if (token !== feeToken) await fund(feeToken, feeAmount)
  const order = {
    payer: payer.address, sponsor: sponsor.address, token: symbol, recipient: recipient.address,
    amount: '1', id: toHex(randomBytes(32)),
  }
  if (index === 0) {
    const rejected = await relay(new Request('http://localhost/api/relay/aurove', {
      method: 'POST',
      body: JSON.stringify({ action: 'prepare', order, quote: { ...quote, amount: '1' } }),
    }))
    assert.equal(rejected.status, 400)
  }
  const { typedData, authorization } = await post(relay, { action: 'prepare', order, quote })
  assert.equal(Boolean(authorization), index === 0)
  const signature = await payer.signTypedData(typedData)
  const signed = authorization ? await signAuroveAuthorization(async ({ method, params }) => {
    assert.equal(method, 'wallet_signAuthorization')
    const [request] = params
    assert.equal(request.address.toLowerCase(), gateway.toLowerCase())
    return payer.signAuthorization({ address: request.address, chainId: Number(request.chainId), nonce: Number(request.nonce) })
  }, authorization) : undefined
  const sponsorBefore = await client.getBalance({ address: sponsor.address })
  assert.equal(await client.getBalance({ address: payer.address }), 0n)
  const { hash } = await post(relay, {
    action: 'send',
    payment: order,
    quote,
    signature,
    authorization: signed,
  })
  const receipt = await client.waitForTransactionReceipt({ hash })
  assert.equal(receipt.status, 'success')
  assert.equal(receipt.from.toLowerCase(), sponsor.address.toLowerCase())
  assert.ok((await client.getBalance({ address: sponsor.address })) < sponsorBefore)
  assert.equal(await client.getBalance({ address: payer.address }), 0n)
  assert.equal(await client.readContract({ abi: erc20Abi, address: token, functionName: 'balanceOf', args: [recipient.address] }), recipientBefore + 1n)
  assert.equal(await client.readContract({ abi: erc20Abi, address: feeToken, functionName: 'balanceOf', args: [sponsor.address] }), feeBefore + feeAmount)
  const settlements = parseEventLogs({ abi: artifact.abi, eventName: 'PaymentSettled', logs: receipt.logs })
  assert.equal(settlements.length, 1)
  assert.equal(settlements[0].args.id, order.id)
  const verification = new URL('http://localhost/api/v1/payments/verify')
  verification.search = new URLSearchParams({ ...order, hash })
  assert.equal((await (await verify(new Request(verification))).json()).status, 'pending')
  await client.request({ method: 'evm_mine' })
  assert.equal((await (await verify(new Request(verification))).json()).status, 'confirmed')
  verification.searchParams.set('amount', '2')
  assert.equal((await (await verify(new Request(verification))).json()).status, 'mismatch')
  await assert.rejects(client.estimateGas({ account: sponsor.address, to: gateway, data: encodeFunctionData({ abi: artifact.abi, functionName: 'pay', args: [{ ...typedData.message, amount: 1n, feeAmount, deadline: BigInt(typedData.message.deadline) }, signature] }) }), /revert/i)

  const message = { ...typedData.message, amount: 1n, feeAmount, deadline: BigInt(typedData.message.deadline) }
  const changed = encodeFunctionData({ abi: artifact.abi, functionName: 'pay', args: [{ ...message, id: toHex(randomBytes(32)) }, signature] })
  await assert.rejects(client.estimateGas({ account: sponsor.address, to: gateway, data: changed }), /revert/i)
  console.log(`${symbol} sent with zero payer BTC; relayer received the fee in ${feeSymbol}, replay and tampering rejected`)
}

const actionEvent = artifact.abi.filter((entry) => entry.type === 'event' && entry.name === 'ActionSettled')
const musd = feeTokens.MUSD.address
payer = privateKeyToAccount(generatePrivateKey())
async function testDefi(kind, source, output, amount = '1') {
  const order = { payer: payer.address, kind, source, output, amount, id: toHex(randomBytes(32)) }
  const prepared = await post(relay, { action: 'prepare-defi', order })
  const signature = await payer.signTypedData(prepared.typedData)
  const permits = await Promise.all(prepared.permits.map((permit) => payer.signTypedData(permit)))
  assert.equal(prepared.authorization, null)
  assert.ok(permits.length)
  assert.equal(Boolean(prepared.forward), kind === 'deposit' || kind === 'withdraw')
  const input = {
    action: 'send-defi', order, minimum: prepared.minimum, quote: prepared.quote, signature, permits,
    forwardNonce: prepared.forward?.message.nonce,
    forwardSignature: prepared.forward ? await payer.signTypedData(prepared.forward) : undefined,
  }
  const beforeFee = await client.readContract({ abi: erc20Abi, address: musd, functionName: 'balanceOf', args: [sponsor.address] })
  const bad = await relay(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ ...input, minimum: '2' }) }))
  assert.equal(bad.status, 400)
  assert.equal(await client.readContract({ abi: erc20Abi, address: musd, functionName: 'balanceOf', args: [sponsor.address] }), beforeFee)
  const { hash } = await post(relay, input)
  const receipt = await client.waitForTransactionReceipt({ hash })
  assert.equal(receipt.status, 'success')
  const [event] = parseEventLogs({ abi: actionEvent, eventName: 'ActionSettled', logs: receipt.logs })
  assert.equal(event.args.id, order.id)
  assert.ok(event.args.outputAmount >= BigInt(prepared.minimum))
  assert.equal(await client.readContract({ abi: erc20Abi, address: musd, functionName: 'balanceOf', args: [sponsor.address] }), beforeFee + BigInt(prepared.quote.amount))
  assert.equal(await client.getBalance({ address: payer.address }), 0n)
  console.log(`${kind}: ${source} → ${output} settled with zero payer BTC`)
}

if (!projectOnly) {
  await fund(musd, 150n * 10n ** 18n)
  await testDefi('swap', 'MUSD', 'mUSDC')
  await testDefi('swap', 'MUSD', 'mUSDT')
  await testDefi('deposit', 'MUSD', 'sMUSD')
  await testDefi('withdraw', 'sMUSD', 'MUSD')
  payer = privateKeyToAccount(generatePrivateKey())
  await fund(musd, 100n * 10n ** 18n)
  await fund(feeTokens.mUSDC.address, 1000000n)
  await testDefi('lend', 'mUSDC', 'lendingShares')
  await testDefi('redeem-lending', 'lendingShares', 'mUSDC', '0.5')
}

const key = randomBytes(32).toString('hex')
const digest = createHash('sha256').update(key).digest('hex')
process.env.SATSRELAY_PROJECT_KEY_HASHES = digest
process.env.SATSRELAY_SPONSOR_POLICIES = JSON.stringify({
  [digest]: { id: 'fork-test', actions: ['deposit', 'withdraw'], maxGasCostWei: 1e15 },
})
process.env.SATSRELAY_BUDGET_REDIS_URL = 'https://budget.invalid'
process.env.SATSRELAY_BUDGET_REDIS_TOKEN = 'local-test'
const fetchPreviously = globalThis.fetch
let budget = 8_000_000_000_000_000n
const reservations = new Map()
const activity = []
let rejectNextBroadcast = false
const sponsorUsage = () => [...reservations].find(([key]) => key.includes(':sponsor-usage:'))?.[1] ?? 0n
globalThis.fetch = async (input, options) => {
  if (String(input) !== process.env.SATSRELAY_BUDGET_REDIS_URL) {
    if ((input instanceof Request ? input.url : String(input)).replace(/\/$/, '') === url && rejectNextBroadcast) {
      const request = input instanceof Request ? await input.clone().json() : JSON.parse(options?.body ?? '{}')
      if (request.method === 'eth_sendRawTransaction') {
        rejectNextBroadcast = false
        throw new Error('Simulated ambiguous broadcast')
      }
    }
    return fetchPreviously(input, options)
  }
  const [op, , keys, , claim, tx, , , reservationCost] = JSON.parse(options.body)
  if (op === 'GET') {
    const [ , entry ] = JSON.parse(options.body)
    return Response.json({ result: entry.endsWith(':budget-wei') ? budget.toString() : reservations.get(entry)?.toString() ?? null })
  }
  if (op === 'SET') {
    const [, entry, value, condition] = JSON.parse(options.body)
    if (condition === 'NX' && reservations.has(entry)) return Response.json({ result: null })
    reservations.set(entry, value)
    return Response.json({ result: 'OK' })
  }
  if (keys === 1) {
    const [, , , entry, owner] = JSON.parse(options.body)
    if (entry.startsWith('satsrelay:api-limit:')) {
      const count = Number(reservations.get(entry) ?? 0) + 1
      reservations.set(entry, count)
      return Response.json({ result: count })
    }
    return Response.json({ result: reservations.get(entry) === owner && reservations.delete(entry) ? 1 : 0 })
  }
  if (op === 'LRANGE') return Response.json({ result: activity })
  if (op === 'MGET') return Response.json({ result: JSON.parse(options.body).slice(1).map((entry) => reservations.get(entry)?.toString() ?? null) })
  if (keys === 8) {
    const [, , , usage, claimKey, transaction, , , source, rawKey, deadlineKey,
      amount, hash, record, , expires, limit, , raw] = JSON.parse(options.body)
    if (expires <= Math.floor(Date.now() / 1000)) return Response.json({ result: -2 })
    if (reservations.has(claimKey) || reservations.has(transaction)) return Response.json({ result: -1 })
    const nextUsage = BigInt(reservations.get(usage) ?? 0) + BigInt(amount)
    if (nextUsage > BigInt(limit)) return Response.json({ result: 0 })
    reservations.set(usage, nextUsage)
    reservations.set(claimKey, hash)
    reservations.set(transaction, BigInt(amount))
    reservations.set(source, 'satsrelay')
    reservations.set(rawKey, raw)
    reservations.set(deadlineKey, expires)
    activity.unshift(record)
    return Response.json({ result: 1 })
  }
  if (keys === 3 && claim.includes(':tx:')) {
    const [, , , , transaction, source, charge] = JSON.parse(options.body)
    const reserved = reservations.get(transaction)
    if (!reserved || reserved < 0n) return Response.json({ result: 0 })
    if (BigInt(charge) > reserved) return Response.json({ result: -1 })
    assert.equal(reservations.get(source), 'satsrelay')
    reservations.set(transaction, '-' + charge)
    return Response.json({ result: 1 })
  }
  if (keys === 3) {
    const [, , , login, account, owner, identity, project, handle] = JSON.parse(options.body)
    if (reservations.has(login)) return Response.json({ result: 0 })
    if (reservations.has(owner)) return Response.json({ result: -1 })
    reservations.set(login, identity)
    reservations.set(owner, handle)
    if (project) reservations.set(account, project)
    return Response.json({ result: 1 })
  }
  if (claim.includes(':deposit:')) {
    if (reservations.has(claim)) return Response.json({ result: 0 })
    reservations.set(claim, tx)
    budget += BigInt(tx)
    return Response.json({ result: 1 })
  }
  const reserved = reservations.get(claim)
  if (!reserved || reserved < 0n) return Response.json({ result: 0 })
  budget += reserved - BigInt(tx)
  reservations.set(claim, -BigInt(tx))
  return Response.json({ result: 1 })
}
const projectPost = (body) => projectRelay(new Request('http://localhost/api/v1/defi', {
  method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
}))

payer = privateKeyToAccount(generatePrivateKey())
await fund(musd, 5n * 10n ** 18n)
const kind = 'deposit'
const source = 'MUSD'
const output = 'sMUSD'
{
  const order = { payer: payer.address, kind, source, output, amount: '2', id: toHex(randomBytes(32)) }
  const quoteResponse = await projectPost({ action: 'quote', order })
  const prepared = await quoteResponse.json()
  assert.equal(quoteResponse.status, 200, JSON.stringify(prepared))
  assert.equal(prepared.quote.mode, 'project')
  assert.equal(prepared.quote.amount, '0')
  assert.equal(prepared.permits.length, kind === 'deposit' ? 1 : 0)
  const originalBudget = budget
  const previousUsage = sponsorUsage()
  const trustedGateways = [vaultDeployment.contractAddress]
  const invalid = structuredClone(prepared)
  if (invalid.permits.length) invalid.permits[0].message.spender = recipient.address
  else invalid.forward.message.to = recipient.address
  await assert.rejects(signQuote(order, invalid, () => assert.fail('Unexpected wallet prompt'), { trustedGateways }), /unsafe/)
  await assert.rejects(signQuote(order, prepared, () => assert.fail('Unexpected wallet prompt'), { trustedGateways: [] }), /trusted/)
  const signed = await signQuote(order, prepared, (data) => payer.signTypedData(data), { trustedGateways })
  const submission = { action: 'submit', ...signed }
  if (kind === 'deposit') rejectNextBroadcast = true
  const submitResponse = await projectPost(submission)
  const { hash, error } = await submitResponse.json()
  assert.equal(submitResponse.status, 202, error)
  if (kind === 'deposit') {
    assert.equal(rejectNextBroadcast, false)
    const recovered = await projectPost({ action: 'status', hash })
    assert.equal(recovered.status, 200)
  }
  const receipt = await client.waitForTransactionReceipt({ hash })
  assert.equal(receipt.status, 'success')
  const retry = await projectPost(submission)
  assert.equal(retry.status, 202)
  assert.equal((await retry.json()).hash, hash)
  await client.request({ method: 'anvil_mine', params: ['0x1'] })
  assert.equal((await projectPost({ action: 'status', hash })).status, 200)
  const gasCost = receipt.gasUsed * receipt.effectiveGasPrice
  assert.equal(budget, originalBudget)
  assert.ok(sponsorUsage() > previousUsage)
  const settledUsage = sponsorUsage()
  const repeatStatus = await projectPost({ action: 'status', hash })
  assert.equal(repeatStatus.status, 200)
  assert.equal((await repeatStatus.json()).billing.chargeWei, ((gasCost * 10010n + 9999n) / 10000n).toString())
  assert.equal(sponsorUsage(), settledUsage)
  assert.equal(await client.getBalance({ address: payer.address }), 0n)
  console.log(`Project paid for ${kind} and settled the budget exactly once`)
}
const usageKey = [...reservations.keys()].find(key => key.includes(':sponsor-usage:'))
reservations.set(usageKey, 900_000_000_000_000n)
budget = 0n
await fund(musd, 150n * 10n ** 18n)
const fallbackOrder = { payer: payer.address, kind: 'deposit', source: 'MUSD', output: 'sMUSD', amount: '0.5', id: toHex(randomBytes(32)) }
const fallbackQuote = await projectPost({ action: 'quote', order: fallbackOrder })
const fallback = await fallbackQuote.json()
assert.equal(fallbackQuote.status, 200, JSON.stringify(fallback))
assert.ok(BigInt(fallback.quote.amount) > 0n)
console.log('Exhausted sponsor usage falls back to a user-paid token quote')
reservations.delete(usageKey)

process.env.SATSRELAY_FUNDING_ADDRESS = recipient.address
const loginResponse = await openConsoleSession(new Request('http://localhost/api/v1/projects/session', {
  method: 'POST', body: JSON.stringify({
    action: 'create', login: 'fork-test', name: 'Fork project', password: 'fork-test-password', existingKey: key,
  }),
}))
assert.equal(loginResponse.status, 200)
const cookie = loginResponse.headers.get('set-cookie').split(';')[0]
const consoleRequest = (method, body, headers = { cookie }) => new Request('http://localhost/api/v1/projects', {
  method, headers,
  body: body === undefined ? undefined : JSON.stringify(body),
})
assert.equal((await consoleGet(consoleRequest('GET', undefined, { authorization: `Bearer ${key}` }))).status, 401)
const overviewResponse = await consoleGet(consoleRequest('GET'))
assert.equal(overviewResponse.status, 200)
const overview = await overviewResponse.json()
assert.equal(overview.activity.length, 1)
assert.ok(overview.activity.every((item) => item.status === 'settled'))
const pause = { enabled: false, actions: ['deposit'], maxGasCostWei: 1e15 }
assert.equal((await consolePatch(consoleRequest('PATCH', { ...pause, maxGasCostWei: 2e15 }))).status, 400)
budget = 8_000_000_000_000_000n
const beforePause = { ...fallbackOrder, id: toHex(randomBytes(32)) }
const beforePauseQuote = await (await projectPost({ action: 'quote', order: beforePause })).json()
assert.equal(beforePauseQuote.quote.mode, 'project')
const staleSigned = await signQuote(beforePause, beforePauseQuote, (data) => payer.signTypedData(data), {
  trustedGateways: [vaultDeployment.contractAddress],
})
assert.equal((await consolePatch(consoleRequest('PATCH', pause))).status, 200)
assert.equal((await projectPost({ action: 'submit', ...staleSigned })).status, 409)
assert.equal(budget, 8_000_000_000_000_000n)
budget = 0n

const amount = 1_000_000_000_000_000n
const wrongDeposit = await wallet.sendTransaction({ to: recipient.address, value: amount, chain: null })
assert.equal((await consolePost(consoleRequest('POST', { action: 'credit', hash: wrongDeposit }))).status, 400)
const deposit = await wallet.sendTransaction({
  to: overview.funding.address, data: overview.funding.data, value: amount, chain: null,
})
const creditRequest = () => consoleRequest('POST', { action: 'credit', hash: deposit })
assert.equal((await consolePost(creditRequest())).status, 409)
await client.request({ method: 'anvil_mine', params: ['0xb'] })
for (let attempt = 0; attempt < 2; attempt++) {
  const credited = await consolePost(creditRequest())
  assert.equal(credited.status, 200)
  assert.equal((await credited.json()).balanceWei, amount.toString())
}
const pausedQuote = await projectPost({ action: 'quote', order: { ...fallbackOrder, id: toHex(randomBytes(32)) } })
assert.equal(pausedQuote.status, 200)
assert.ok(BigInt((await pausedQuote.json()).quote.amount) > 0n)
const enable = { ...pause, enabled: true }
assert.equal((await consolePatch(consoleRequest('PATCH', { ...enable, maxGasCostWei: 1 }))).status, 200)
const cappedQuote = await projectPost({ action: 'quote', order: { ...fallbackOrder, id: toHex(randomBytes(32)) } })
assert.equal(cappedQuote.status, 200)
assert.ok(BigInt((await cappedQuote.json()).quote.amount) > 0n)
assert.equal((await consolePatch(consoleRequest('PATCH', enable))).status, 200)
const resumedQuote = await projectPost({ action: 'quote', order: { ...fallbackOrder, id: toHex(randomBytes(32)) } })
assert.equal(resumedQuote.status, 200)
assert.equal((await resumedQuote.json()).quote.mode, 'project')
console.log('Password signup preserves the existing project, policy changes affect quotes, and confirmed deposits credit exactly once')
