import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { PaymentError } from '@/lib/payments'
import { issuedProjectKey, projectActions, redis } from '@/lib/project-sponsorship'

const queue = 'satsrelay:{onboarding}:pending'
const rate = 'satsrelay:{onboarding}:requests'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

const create = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], 3600) end
if count > 60 then return 0 end
if redis.call('SET', KEYS[2], ARGV[1], 'NX') then return 1 end
return -1
`

export async function createProject(input: unknown) {
  const body = input as { name?: unknown } | null
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (name.length < 2 || name.length > 100) throw new PaymentError(400, 'Enter a project name between 2 and 100 characters.')
  const projectKey = 'sr_' + randomBytes(32).toString('base64url')
  const project = {
    id: 'project-' + randomUUID(), name, actions: [...projectActions], maxGasCostWei: 1_500_000_000_000,
  }
  const result = await redis(['EVAL', create, 2, rate, issuedProjectKey(hash(projectKey)), JSON.stringify(project)])
  if (result === 0) throw new PaymentError(429, 'Project creation is busy. Try again later.')
  if (result !== 1) throw new PaymentError(503, 'The project could not be created. Try again shortly.')
  return { projectKey, projectId: project.id }
}

export function authenticateOnboardingOperator(request: Request) {
  const secret = process.env.SATSRELAY_ONBOARDING_OPERATOR_KEY
  if (!secret || secret.length < 32) throw new PaymentError(503, 'Operator access is unavailable.')
  const supplied = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/i)?.[1]
  if (!supplied || !timingSafeEqual(Buffer.from(hash(supplied)), Buffer.from(hash(secret)))) {
    throw new PaymentError(401, 'Operator access is required.')
  }
}

export async function listProjectRequests() {
  const rows = await redis(['HVALS', queue])
  if (!Array.isArray(rows)) throw new PaymentError(503, 'Access requests are unavailable.')
  return rows.map((row) => JSON.parse(String(row)))
    .sort((a, b) => a.submittedAt - b.submittedAt)
}

const approve = `
local record = redis.call('HGET', KEYS[1], ARGV[1])
if not record then return false end
if not redis.call('SET', KEYS[2], ARGV[2], 'NX') then return false end
redis.call('HDEL', KEYS[1], ARGV[1])
return record
`

export async function resolveProjectRequest(input: unknown) {
  const data = input as Record<string, unknown> | null
  if (!data || typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/.test(data.id)) {
    throw new PaymentError(400, 'Provide a valid access request ID.')
  }
  if (data.action === 'reject') {
    if (await redis(['HDEL', queue, data.id]) !== 1) throw new PaymentError(404, 'This access request is no longer pending.')
    return { status: 'rejected' }
  }
  if (data.action !== 'approve' || typeof data.maxGasCostWei !== 'number' ||
      !Number.isSafeInteger(data.maxGasCostWei) || data.maxGasCostWei <= 0) {
    throw new PaymentError(400, 'Approve with a positive gas cost limit or reject the request.')
  }
  const projectKey = 'sr_' + randomBytes(32).toString('base64url')
  const project = { id: 'project-' + data.id, actions: [...projectActions], maxGasCostWei: data.maxGasCostWei }
  const record = await redis(['EVAL', approve, 2, queue, issuedProjectKey(hash(projectKey)), data.id, JSON.stringify(project)])
  if (typeof record !== 'string') throw new PaymentError(404, 'This access request is no longer pending.')
  return { status: 'approved', project, contact: JSON.parse(record).email, projectKey }
}
