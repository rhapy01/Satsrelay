import { createPublicClient, fallback, getAddress, http, isAddress, keccak256, maxUint256, parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import { defiAssets } from '@/lib/defi-assets'
import { MAINNET_TOKENS, mezoNetworks, mezoMainnet, mezoTestnet } from './mezo'

export const auroveTokens = {
  avBTCm: { address: '0xf333171788de7005695b2e8fb9cae97ba9c4dd7a', decimals: 18 },
  avMEZOm: { address: '0xb894b11a78b762c82cb095148f5bc11dc93c3560', decimals: 18 },
} as const

export const feeTokens = { ...auroveTokens, BTC: defiAssets.BTC, mUSDC: defiAssets.mUSDC, mUSDT: defiAssets.mUSDT, MEZO: { address: MAINNET_TOKENS.MEZO, decimals: 18 }, MUSD: { address: MAINNET_TOKENS.MUSD, decimals: 18 } } as const
export type FeeSymbol = keyof typeof feeTokens

export const paymentChain = mezoMainnet
export const testnetPaymentClient = createPublicClient({ chain: mezoTestnet, transport: http() })
export const gatewayCodeHash = '0x90fafcc4f7ad3258ba069d537d708f10eb702333944b779a3f3fce72917b7163'
const configuredTimeout = Number(process.env.SATSPAY_MEZO_RPC_TIMEOUT_MS)
const rpcTimeout = Number.isInteger(configuredTimeout) && configuredTimeout >= 1000 && configuredTimeout <= 60000 ? configuredTimeout : 8000
const configuredRpc = process.env.SATSPAY_MEZO_RPC_URL
const publicRpcUrls = ['https://mezo.drpc.org', mezoMainnet.rpcUrls.default.http[0], 'https://mainnet.mezo.public.validationcloud.io']
export const paymentClient = createPublicClient({
  chain: paymentChain,
  transport: configuredRpc
    ? http(configuredRpc, { timeout: rpcTimeout, retryCount: 0 })
    : fallback(publicRpcUrls.map((url) => http(url, { timeout: rpcTimeout, retryCount: 0 })), { retryCount: 0 }),
})

export const paymentTypes = {
  Payment: [
    { name: 'payer', type: 'address' },
    { name: 'sponsor', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'feeToken', type: 'address' },
    { name: 'feeAmount', type: 'uint256' },
    { name: 'id', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export const paymentAbi = parseAbi([
  'function pay((address payer,address sponsor,address token,address recipient,uint256 amount,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline) payment, bytes signature)',
  'event PaymentSettled(bytes32 indexed id, address indexed payer, address indexed sponsor, address token, address recipient, uint256 amount)',
  'event ServiceFeePaid(bytes32 indexed id, address indexed token, address indexed recipient, uint256 amount)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
])

export class PaymentError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export function parseAddress(value: unknown): Address | undefined {
  if (typeof value !== 'string' || !isAddress(value)) return
  const address = getAddress(value)
  if (address !== zeroAddress) return address
}

export function hexOfSize(value: unknown, bytes: number): value is Hex {
  return typeof value === 'string' && value.length === 2 + bytes * 2 && /^0x[0-9a-f]+$/i.test(value) && value.startsWith('0x')
}

export function parseOrder(input: unknown, chainId: 31611 | 31612 = 31612) {
  if (!input || typeof input !== 'object') throw new PaymentError(400, 'Provide payment details.')
  const order = input as Record<string, unknown>
  const payer = parseAddress(order.payer)
  const sponsor = parseAddress(order.sponsor)
  const recipient = parseAddress(order.recipient)
  if (!payer || !sponsor || !recipient || payer === sponsor || payer === recipient) {
    throw new PaymentError(400, 'Provide valid payer, sponsor and recipient addresses. The payer must differ from both.')
  }
  if (order.token !== 'avBTCm' && order.token !== 'avMEZOm' && order.token !== 'MEZO' && order.token !== 'MUSD') throw new PaymentError(400, 'Choose a supported transfer token.')
  if (typeof order.amount !== 'string' || !/^[1-9][0-9]{0,77}$/.test(order.amount) || BigInt(order.amount) > maxUint256) {
    throw new PaymentError(400, 'Provide a positive integer amount in base units as a decimal string.')
  }
  if (!hexOfSize(order.id, 32) || BigInt(order.id) === 0n) throw new PaymentError(400, 'Provide a nonzero 32-byte payment ID.')
  if (chainId === 31611 && order.token !== 'MEZO' && order.token !== 'MUSD') {
    throw new PaymentError(400, 'This token is unavailable on Mezo Testnet.')
  }
  const token = chainId === 31611 && (order.token === 'MEZO' || order.token === 'MUSD')
    ? mezoNetworks[31611].tokens[order.token] : feeTokens[order.token].address
  return { payer, sponsor, recipient, token, amount: order.amount, id: order.id }
}

export function parsePayment(input: unknown) {
  const order = parseOrder(input)
  const deadline = (input as Record<string, unknown>).deadline
  if (typeof deadline !== 'string' || !/^[1-9][0-9]{0,11}$/.test(deadline)) throw new PaymentError(400, 'Provide the payment deadline as Unix seconds.')
  const { feeToken = zeroAddress, feeAmount = '0' } = input as Record<string, unknown>
  if (typeof feeToken !== 'string' || !isAddress(feeToken) || typeof feeAmount !== 'string' ||
      !/^(0|[1-9][0-9]{0,77})$/.test(feeAmount) || BigInt(feeAmount) > maxUint256 ||
      ((feeToken === zeroAddress) !== (feeAmount === '0'))) throw new PaymentError(400, 'Provide valid service fee details.')
  return { ...order, deadline, feeToken, feeAmount }
}

export function paymentTypedData(gateway: Address, payment: ReturnType<typeof parsePayment>) {
  return {
    domain: { name: 'SatsRelay Sponsored Payment', version: '2', chainId: paymentChain.id, verifyingContract: gateway },
    types: paymentTypes,
    primaryType: 'Payment',
    message: { ...payment, amount: BigInt(payment.amount), feeAmount: BigInt(payment.feeAmount), deadline: BigInt(payment.deadline) },
  } as const
}

export async function paymentGateway(chainId: 31611 | 31612 = 31612) {
  const client = chainId === 31611 ? testnetPaymentClient : paymentClient
  const gateway = parseAddress(chainId === 31611 ? process.env.SPONSORED_PAYMENT_GATEWAY_TESTNET
    : process.env.SPONSORED_PAYMENT_GATEWAY_MAINNET)
  if (!gateway) throw new PaymentError(503, 'Sponsored payments are awaiting gateway deployment.')
  const [id, code] = await Promise.all([client.getChainId(), client.getCode({ address: gateway })])
  if (id !== chainId || !code || keccak256(code) !== gatewayCodeHash) throw new PaymentError(503, 'The configured sponsored payment gateway could not be verified.')
  return gateway
}

export async function paymentDelegation(payer: Address, gateway: Address) {
  const code = (await paymentClient.getCode({ address: payer }))?.toLowerCase()
  if (code === `0xef0100${gateway.slice(2).toLowerCase()}`) return null
  if (code && code !== '0x') throw new PaymentError(409, 'The payer already has account code or another wallet delegation.')
  const nonce = await paymentClient.getTransactionCount({ address: payer, blockTag: 'pending' })
  return { address: gateway, chainId: paymentChain.id, nonce }
}

export async function readPaymentBody(request: Pick<Request, 'body'>, maxBytes = 16_384): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) throw new PaymentError(400, 'Provide a JSON body.')
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new PaymentError(413, 'The payment request exceeds 8 KiB.')
    }
    body += decoder.decode(value, { stream: true })
  }
  try { return JSON.parse(body + decoder.decode()) } catch { throw new PaymentError(400, 'Provide a valid JSON body.') }
}

export function paymentError(error: unknown) {
  if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status })
  return Response.json({ error: 'Mezo RPC is temporarily unavailable.' }, { status: 503 })
}
