import { createHmac, timingSafeEqual } from 'node:crypto'
import { createPublicClient, http, parseAbi, parseUnits } from 'viem'
import { feeTokens, paymentChain, PaymentError, type FeeSymbol } from '@/lib/payments'

const factor = 10_000n
const marginBps = 10n
const quoteLifetime = 90
const maxPriceAge = 300
export const transferQuoteGas = 300_000n
const market = createPublicClient({ chain: paymentChain, transport: http(process.env.SATSPAY_PRICE_RPC_URL, { timeout: 5_000, retryCount: 0 }) })
const router = '0x16A76d3cd3C1e3CE843C6680d6B37E9116b5C706'
const factory = '0x83FE469C636C4081b87bA5b3Ae9991c6Ed104248' as const
const routerAbi = parseAbi(['function getAmountsOut(uint256 amountIn,(address from,address to,bool stable,address factory)[] routes) view returns(uint256[])'])
const symbols = ['BTC', 'avBTCm', 'MEZO', 'avMEZOm', 'MUSD', 'mUSDC', 'mUSDT'] as const
type Rate = { btc: bigint; units: bigint; expires: number }
type Quote = { symbol: FeeSymbol; amount: string; expires: number; proof: string }

function proofFor(key: string, symbol: FeeSymbol, amount: string, expires: number) {
  return createHmac('sha256', key).update(JSON.stringify(['SatsRelay dynamic fee', symbol, amount, expires])).digest('hex')
}

function requiredFee(gasCost: bigint, rate: Rate) {
  const numerator = gasCost * (factor + marginBps) * rate.units
  const denominator = factor * rate.btc
  return (numerator + denominator - 1n) / denominator
}

const rates = new Map<FeeSymbol, Rate>()
const pending = new Map<FeeSymbol, Promise<Rate | undefined>>()

async function fetchRate(symbol: FeeSymbol): Promise<Rate | undefined> {
  if (symbol === 'MEZO') {
    const headers: HeadersInit = {}
    if (process.env.COINGECKO_DEMO_API_KEY) headers['x-cg-demo-api-key'] = process.env.COINGECKO_DEMO_API_KEY
    const response = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=mezo&vs_currencies=btc&include_last_updated_at=true', {
      headers, signal: AbortSignal.timeout(4_000), cache: 'no-store',
    })
    if (!response.ok) return
    const { mezo } = await response.json()
    const now = Math.floor(Date.now() / 1000)
    if (typeof mezo?.btc !== 'number' || !Number.isFinite(mezo.btc) || mezo.btc <= 0 ||
        !Number.isSafeInteger(mezo.last_updated_at) || mezo.last_updated_at > now + 30 ||
        mezo.last_updated_at <= now - maxPriceAge) return
    const btc = parseUnits(mezo.btc.toFixed(18), 18)
    return btc > 0n ? { btc, units: 10n ** 18n, expires: mezo.last_updated_at + maxPriceAge } : undefined
  }

  const units = 10n ** BigInt(feeTokens[symbol].decimals)
  const path = symbol === 'MUSD' ? ['MUSD', 'BTC'] as const : [symbol, 'MUSD', 'BTC'] as const
  const routes = path.slice(1).map((to, index) => ({
    from: feeTokens[path[index]].address, to: feeTokens[to].address, stable: to === 'MUSD', factory,
  }))
  const amounts = await market.readContract({ address: router, abi: routerAbi, functionName: 'getAmountsOut', args: [units, routes] })
  const btc = amounts.at(-1) ?? 0n
  return btc > 0n ? { btc, units, expires: Math.floor(Date.now() / 1000) + 30 } : undefined
}

async function feeRate(symbol: FeeSymbol) {
  if (symbol === 'BTC' || symbol === 'avBTCm') return { btc: 1n, units: 1n, expires: Number.MAX_SAFE_INTEGER }
  const asset = symbol === 'avMEZOm' ? 'MEZO' : symbol
  const now = Math.floor(Date.now() / 1000)
  const cached = rates.get(asset)
  if (cached && cached.expires > now + 10) return cached
  let request = pending.get(asset)
  if (!request) {
    request = fetchRate(asset).then((rate) => {
      if (rate) rates.set(asset, rate)
      return rate
    }).catch(() => undefined).finally(() => pending.delete(asset))
    pending.set(asset, request)
  }
  return request
}

export async function feeQuotes(key: string, gasCost: bigint, requested: readonly FeeSymbol[] = symbols) {
  const quotes: Partial<Record<FeeSymbol, Quote>> = {}
  await Promise.all(requested.map(async (symbol) => {
    const rate = await feeRate(symbol)
    if (!rate) return
    const expires = Math.floor(Date.now() / 1000) + quoteLifetime
    const amount = requiredFee(gasCost, rate).toString()
    if (amount === '0' || expires <= Math.floor(Date.now() / 1000)) return
    quotes[symbol] = { symbol, amount, expires, proof: proofFor(key, symbol, amount, expires) }
  }))
  return quotes
}

export async function checkFeeCoverage(symbol: FeeSymbol, amount: bigint, gasCost: bigint) {
  const rate = await feeRate(symbol)
  if (!rate || rate.expires <= Math.floor(Date.now() / 1000)) throw new PaymentError(503, 'Fee pricing is temporarily unavailable.')
  if (amount < requiredFee(gasCost, rate)) {
    throw new PaymentError(409, 'Gas costs changed. Review a fresh service fee quote and sign again.')
  }
}

export function parseFeeQuote(key: string, input: unknown, transferSymbol: unknown) {
  const quote = input as Partial<Quote> | null
  if (!quote || !quote.symbol || !Object.hasOwn(feeTokens, quote.symbol) ||
      (quote.symbol !== 'MEZO' && quote.symbol !== 'MUSD' && quote.symbol !== transferSymbol) ||
      typeof quote.amount !== 'string' || !/^[1-9][0-9]{0,77}$/.test(quote.amount) ||
      typeof quote.expires !== 'number' || !Number.isSafeInteger(quote.expires) ||
      typeof quote.proof !== 'string' || !/^[\da-f]{64}$/.test(quote.proof)) {
    throw new PaymentError(400, 'Provide a valid service fee quote.')
  }
  const expected = proofFor(key, quote.symbol, quote.amount, quote.expires)
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(quote.proof, 'hex'))) {
    throw new PaymentError(400, 'The service fee quote is invalid.')
  }
  if (quote.expires <= Math.floor(Date.now() / 1000)) throw new PaymentError(409, 'The service fee quote expired. Refresh the fee and try again.')
  return { symbol: quote.symbol, feeToken: feeTokens[quote.symbol].address, feeAmount: quote.amount, deadline: String(quote.expires) }
}
