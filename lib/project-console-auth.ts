import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { PaymentError } from '@/lib/payments'
import { checkSharedProjectRate, issuedProjectKey, projectActions, projectPolicy, redis } from '@/lib/project-sponsorship'

const sessionName = 'satsrelay_console'
const sessionLifetime = 8 * 60 * 60
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const loginKey = (login: string) => `satsrelay:{onboarding}:login:${login}`
const sessionKey = (token: string) => `satsrelay:{onboarding}:session:${hash(token)}`
const keyIndex = (account: string) => `satsrelay:{onboarding}:api-keys:${account}`

function derivePassword(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key))
  })
}

export function checkConsoleOrigin(request: Request) {
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) throw new PaymentError(403, 'Open the console on SatsRelay.')
}

function readSession(request: Request) {
  const value = request.headers.get('cookie')?.match(/(?:^|;\s*)satsrelay_console=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1]
  return value
}

export async function authenticateConsole(request: Request, { recent = false } = {}) {
  const token = readSession(request)
  if (!token) throw new PaymentError(401, 'Sign in to your project.')
  const stored = await redis(['GET', sessionKey(token)])
  const session = typeof stored === 'string' && stored.startsWith('{')
    ? JSON.parse(stored) as { account: string; createdAt: number }
    : { account: stored, createdAt: 0 }
  const { account, createdAt } = session
  if (typeof account !== 'string' || !/^[0-9a-f]{64}$/.test(account)) throw new PaymentError(401, 'Sign in to your project.')
  if (recent && (!Number.isSafeInteger(createdAt) || Date.now() - createdAt > 10 * 60_000)) {
    throw new PaymentError(403, 'Sign in again before creating an API key.')
  }
  await checkSharedProjectRate('console:' + account)
  return account
}

const createAccount = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
if not redis.call('SET', KEYS[3], ARGV[3], 'NX') then return -1 end
redis.call('SET', KEYS[1], ARGV[1])
if ARGV[2] ~= '' then redis.call('SET', KEYS[2], ARGV[2]) end
return 1
`

export async function openConsoleSession(request: Request, input: unknown) {
  checkConsoleOrigin(request)
  const body = input as Record<string, unknown> | null
  const login = typeof body?.login === 'string' ? body.login.trim().toLowerCase() : ''
  const password = typeof body?.password === 'string' ? body.password : ''
  if (!/^[a-z0-9][a-z0-9-]{2,47}$/.test(login) || password.length < 12 || password.length > 128) {
    throw new PaymentError(400, 'Enter a project handle and a password of at least 12 characters.')
  }
  const source = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (source && /^[0-9a-f:.]{3,45}$/i.test(source)) await checkSharedProjectRate('login-source:' + hash(source))
  await checkSharedProjectRate('login:' + hash(login))
  let account: string
  if (body?.action === 'create') {
    await checkSharedProjectRate('console-creation')
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 2 || name.length > 100) throw new PaymentError(400, 'Enter a project name between 2 and 100 characters.')
    const existingKey = typeof body.existingKey === 'string' ? body.existingKey.trim() : ''
    account = existingKey ? hash(existingKey) : hash('SatsRelay project account ' + randomUUID())
    const existing = existingKey ? await projectPolicy(account) : undefined
    if (existingKey && (!existing || existing.account)) throw new PaymentError(401, 'Enter the original key for your existing project.')
    const salt = randomBytes(32).toString('hex')
    const passwordHash = (await derivePassword(password, salt)).toString('hex')
    const project = { id: 'project-' + randomUUID(), name, actions: [...projectActions], maxGasCostWei: 1_500_000_000_000 }
    const claimed = await redis(['EVAL', createAccount, 3, loginKey(login), issuedProjectKey(account),
      `satsrelay:{onboarding}:owner:${account}`, JSON.stringify({ account, salt, passwordHash }),
      existing ? '' : JSON.stringify(project), login])
    if (claimed !== 1) throw new PaymentError(409, claimed === -1
      ? 'This project already has a password. Sign in using its project handle.'
      : 'This project handle is already taken.')
  } else if (body?.action === 'login') {
    const stored = await redis(['GET', loginKey(login)])
    const identity = typeof stored === 'string' ? JSON.parse(stored) : undefined
    const supplied = await derivePassword(password, identity?.salt ?? 'satsrelay-unknown-login')
    if (!identity || !timingSafeEqual(supplied, Buffer.from(identity.passwordHash, 'hex'))) {
      throw new PaymentError(401, 'The project handle or password is incorrect.')
    }
    account = identity.account
  } else {
    throw new PaymentError(400, 'Choose sign in or project creation.')
  }
  const token = randomBytes(32).toString('base64url')
  const previous = readSession(request)
  if (previous) await redis(['DEL', sessionKey(previous)])
  await redis(['SET', sessionKey(token), JSON.stringify({ account, createdAt: Date.now() }), 'EX', sessionLifetime])
  const response = NextResponse.json({ ready: true }, { headers: { 'Cache-Control': 'no-store' } })
  response.cookies.set(sessionName, token, { httpOnly: true, secure: new URL(request.url).protocol === 'https:',
    sameSite: 'strict', path: '/', maxAge: sessionLifetime })
  return response
}

export async function closeConsoleSession(request: Request) {
  checkConsoleOrigin(request)
  const token = readSession(request)
  if (token) await redis(['DEL', sessionKey(token)])
  const response = NextResponse.json({ ready: false }, { headers: { 'Cache-Control': 'no-store' } })
  response.cookies.set(sessionName, '', { httpOnly: true, secure: new URL(request.url).protocol === 'https:',
    sameSite: 'strict', path: '/', maxAge: 0 })
  return response
}

export async function consoleKeys(account: string) {
  const data = await redis(['HGETALL', keyIndex(account)])
  if (!Array.isArray(data)) throw new PaymentError(503, 'API keys could not be loaded.')
  return data.filter((_, index) => index % 2 === 1).map((value) => JSON.parse(String(value)))
}

const addKey = `
if redis.call('HLEN', KEYS[1]) >= 10 then return 0 end
if not redis.call('SET', KEYS[2], ARGV[2], 'NX') then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return 1
`

export async function generateConsoleKey(account: string) {
  const project = await projectPolicy(account)
  if (!project) throw new PaymentError(401, 'Sign in to your project.')
  const projectKey = 'sr_' + randomBytes(32).toString('base64url')
  const id = hash(projectKey)
  const item = { id, prefix: projectKey.slice(0, 10), createdAt: Date.now() }
  if (await redis(['EVAL', addKey, 2, keyIndex(account), issuedProjectKey(id), id,
    JSON.stringify({ ...project, account }), JSON.stringify(item)]) !== 1) {
    throw new PaymentError(409, 'Revoke a key before creating another. Each project can have up to 10 keys.')
  }
  return { projectKey, item }
}

export async function revokeConsoleKey(account: string, id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new PaymentError(400, 'Provide a valid API key ID.')
  const script = `if redis.call('HDEL', KEYS[1], ARGV[1]) == 0 then return 0 end
  return redis.call('DEL', KEYS[2])`
  if (await redis(['EVAL', script, 2, keyIndex(account), issuedProjectKey(id), id]) !== 1) {
    throw new PaymentError(404, 'API key not found.')
  }
}
