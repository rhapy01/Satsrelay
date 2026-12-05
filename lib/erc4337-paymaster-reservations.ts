import { redis } from '@/lib/project-sponsorship'

// Whole gwei keeps Redis Lua arithmetic exact while rounding exposure up.
const reserve = `
local expired = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
for _, id in ipairs(expired) do
  redis.call('HDEL', KEYS[2], id)
  redis.call('HDEL', KEYS[3], id)
  redis.call('ZREM', KEYS[1], id)
end
local existing = redis.call('HGET', KEYS[3], ARGV[3])
if existing and tonumber(redis.call('ZSCORE', KEYS[1], ARGV[3])) > tonumber(ARGV[1]) + 60 then return existing end
if existing or redis.call('ZCARD', KEYS[1]) >= 1000 then return 0 end
local total, projectTotal = 0, 0
local project = ARGV[2]
local entries = redis.call('HGETALL', KEYS[2])
for i = 1, #entries, 2 do
  local cost = tonumber(entries[i+1])
  total = total + cost
  if string.sub(entries[i], 1, #project) == project then
    projectTotal = projectTotal + cost
  end
end
local cost = tonumber(ARGV[4])
if total + cost > tonumber(ARGV[5]) or projectTotal + cost > tonumber(ARGV[6]) then return 0 end
redis.call('HSET', KEYS[2], ARGV[3], cost)
redis.call('HSET', KEYS[3], ARGV[3], ARGV[8])
redis.call('ZADD', KEYS[1], ARGV[7], ARGV[3])
redis.call('EXPIRE', KEYS[1], 900)
redis.call('EXPIRE', KEYS[2], 900)
redis.call('EXPIRE', KEYS[3], 900)
return ARGV[8]
`

export async function reservePaymasterQuote<T>(
  chainId: number, paymaster: string, project: string, cost: bigint, deposit: bigint, expires: number, operation: string, reply: T,
) {
  const projectCap = process.env.SATSRELAY_PAYMASTER_PROJECT_EXPOSURE_WEI
  if (!projectCap || !/^[1-9]\d{0,23}$/.test(projectCap)) throw new Error('Project paymaster exposure limit is unavailable.')
  const units = 1_000_000_000n
  const exposure = (cost + units - 1n) / units
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER) / 2n
  const ceiling = deposit / units
  const key = `satsrelay:{paymaster:${chainId}:${paymaster.toLowerCase()}}`
  const now = Math.floor(Date.now() / 1000)
  const result = await redis(['EVAL', reserve, 3, `${key}:expiry`, `${key}:amount`, `${key}:reply`,
    now, project, `${project}:${operation}`, exposure.toString(),
    (ceiling > maxSafe ? maxSafe : ceiling).toString(), (BigInt(projectCap) / units).toString(), expires + 60, JSON.stringify(reply),
  ])
  if (typeof result !== 'string') throw new TypeError('The paymaster has reached its open-quote exposure limit.')
  return JSON.parse(result) as T
}
