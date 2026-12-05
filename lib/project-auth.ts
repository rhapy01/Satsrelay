import { createHash } from 'node:crypto'
import { PaymentError } from '@/lib/payments'
import { checkSharedProjectRate, issuedProjectKey, issuedProjectPolicy, redis } from '@/lib/project-sponsorship'

const limits = new Map<string, { count: number; resetsAt: number }>()

export async function authenticateProject(request: Request) {
  const key = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/i)?.[1]
  const projects = (process.env.SATSRELAY_PROJECT_KEY_HASHES ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  const digest = key && createHash('sha256').update(key).digest('hex')
  let projectDigest = digest
  if (digest && key?.startsWith('sr_') && !projects.includes(digest)) {
    const issued = await issuedProjectPolicy(digest)
    if (issued?.account) {
      projectDigest = await redis(['EXISTS', issuedProjectKey(issued.account)]) === 1 ? issued.account : undefined
    } else if (!issued) projectDigest = undefined
  } else if (digest && !projects.includes(digest)) projectDigest = undefined
  if (!digest || !projectDigest) {
    throw new PaymentError(401, 'Provide a valid SatsRelay project key.')
  }
  const bucketKey = `api:${projectDigest}`
  if (await checkSharedProjectRate(bucketKey)) return projectDigest
  const now = Date.now()
  const bucket = limits.get(bucketKey)
  if (!bucket || bucket.resetsAt <= now) {
    limits.set(bucketKey, { count: 1, resetsAt: now + 60_000 })
  } else if (++bucket.count > 30) {
    throw new PaymentError(429, 'Project request limit reached. Try again shortly.')
  }
  return projectDigest
}
