import { relayPrivateKey, relayQuoteSecret } from '@/lib/relay-credentials'
import { checkSharedProjectRate, hasSharedProjectStorage, redis, withSponsorBroadcastLock } from '@/lib/project-sponsorship'
import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createPublicClient, createWalletClient, encodeFunctionData, http, isAddress, keccak256, parseAbi, recoverTypedDataAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { checkFeeCoverage, feeQuotes, parseFeeQuote } from '@/lib/aurove-fees'
import { PaymentError, paymentError, readPaymentBody } from '@/lib/payments'
import { isMezoChainId, mezoNetworks, transferTypes } from '@/lib/mezo'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const domain = (chainId: number, verifyingContract: `0x${string}`) => ({
  name: 'Mezo Gasless Transfer', version: '1', chainId, verifyingContract,
}) as const

const recentRelays = new Map<string, number[]>()
type RelayBroadcast = { hash: `0x${string}`; raw?: `0x${string}`; expires: number }
const recentTransactions = new Map<string, RelayBroadcast>()
const MAX_SPONSORED_GAS_COST_WEI = 150_000_000_000n
const MAX_SPONSORED_GAS_LIMIT = 100_000n
const transferAbi = parseAbi(['function execute(address owner,address token,address recipient,uint256 amount,uint256 fee,uint256 deadline,bytes signature,uint256 permitDeadline,uint8 v,bytes32 r,bytes32 s)'])
const nonceAbi = parseAbi(['function nonce(address owner) view returns (uint256)'])
const implementationAbi = parseAbi(['function feeRecipient() view returns (address)', 'function mezoToken() view returns (address)', 'function musdToken() view returns (address)', 'function FEE_VERSION() view returns (uint256)'])

function config(chainId: 31611 | 31612) {
  const network = mezoNetworks[chainId]
  const suffix = chainId === 31611 ? 'TESTNET' : 'MAINNET'
  const delegate = process.env[`DYNAMIC_DELEGATE_CONTRACT_ADDRESS_${suffix}`] as `0x${string}` | undefined
  const mezoToken = (process.env[`MEZO_TOKEN_ADDRESS_${suffix}`] ?? network.tokens.MEZO) as `0x${string}`
  const musdToken = (process.env[`MUSD_TOKEN_ADDRESS_${suffix}`] ?? network.tokens.MUSD) as `0x${string}`
  const rawPrivateKey = relayPrivateKey(chainId)
  if (!delegate || !mezoToken || !musdToken || !rawPrivateKey) return null
  if (![delegate, mezoToken, musdToken].every((address) => isAddress(address)) || !/^[0-9a-fA-F]{64}$/.test(rawPrivateKey)) return null
  const privateKey = `0x${rawPrivateKey}` as `0x${string}`
  try {
    const feeRecipient = privateKeyToAccount(privateKey).address
    return { chainId, chain: network.chain, delegate, mezoToken, musdToken, feeRecipient, privateKey }
  } catch {
    return null
  }
}

function requestedChainId(request: Request): 31611 | 31612 | null {
  const raw = new URL(request.url).searchParams.get('chainId')
  const chainId = Number(raw)
  return isMezoChainId(chainId) ? chainId : null
}

async function limitRelayRequest(request: Request) {
  const action = request.method.toLowerCase()
  await checkSharedProjectRate('public-relay:' + action, 300)
  const source = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (source && /^[a-f0-9:.]{3,45}$/i.test(source)) {
    await checkSharedProjectRate('public-relay-source:' + action + ':' + createHash('sha256').update(source).digest('hex'), 30)
  }
}

export async function GET(request: Request) {
  try { await limitRelayRequest(request) }
  catch (error) { return paymentError(error) }
  const chainId = requestedChainId(request)
  if (!chainId) return NextResponse.json({ error: 'Choose Mezo Testnet or Mainnet.' }, { status: 400 })
  const settings = config(chainId)
  if (!settings) return NextResponse.json({ ready: false }, { status: 200 })
  try {
    const client = createPublicClient({ chain: settings.chain, transport: http() })
    const abi = parseAbi(['function feeRecipient() view returns (address)', 'function mezoToken() view returns (address)', 'function musdToken() view returns (address)', 'function FEE_VERSION() view returns (uint256)', 'function decimals() view returns (uint8)'])
    const [delegateCode, mezoCode, musdCode, feeRecipient, mezoToken, musdToken, feeVersion, mezoDecimals, musdDecimals] = await Promise.all([
      client.getBytecode({ address: settings.delegate }), client.getBytecode({ address: settings.mezoToken }),
      client.getBytecode({ address: settings.musdToken }),
      client.readContract({ address: settings.delegate, abi, functionName: 'feeRecipient' }),
      client.readContract({ address: settings.delegate, abi, functionName: 'mezoToken' }),
      client.readContract({ address: settings.delegate, abi, functionName: 'musdToken' }),
      client.readContract({ address: settings.delegate, abi, functionName: 'FEE_VERSION' }),
      client.readContract({ address: settings.mezoToken, abi, functionName: 'decimals' }),
      client.readContract({ address: settings.musdToken, abi, functionName: 'decimals' }),
    ])
    const relayer = privateKeyToAccount(settings.privateKey)
    const [relayerBalance, gasPrice] = await Promise.all([
      client.getBalance({ address: relayer.address }),
      client.getGasPrice(),
    ])
    const ready = [delegateCode, mezoCode, musdCode].every((code) => code && code !== '0x') &&
      feeRecipient.toLowerCase() === settings.feeRecipient.toLowerCase() &&
      mezoToken.toLowerCase() === settings.mezoToken.toLowerCase() && musdToken.toLowerCase() === settings.musdToken.toLowerCase() &&
      feeVersion === 2n && Number(mezoDecimals) === 18 && Number(musdDecimals) === 18 &&
      MAX_SPONSORED_GAS_LIMIT * gasPrice <= MAX_SPONSORED_GAS_COST_WEI && relayerBalance >= MAX_SPONSORED_GAS_LIMIT * gasPrice
    const quotes = ready ? await feeQuotes(relayQuoteSecret(settings.privateKey.toLowerCase()), MAX_SPONSORED_GAS_LIMIT * gasPrice, ['MEZO', 'MUSD']) : {}
    return NextResponse.json({
      ready: ready && Object.keys(quotes).length > 0,
      chainId: settings.chainId,
      delegate: settings.delegate,
      tokens: {
        MEZO: { address: settings.mezoToken, decimals: Number(mezoDecimals) },
        MUSD: { address: settings.musdToken, decimals: Number(musdDecimals) },
      },
      serviceFees: {
        ...(quotes.MEZO && { MEZO: { ...quotes.MEZO, decimals: Number(mezoDecimals) } }),
        ...(quotes.MUSD && { MUSD: { ...quotes.MUSD, decimals: Number(musdDecimals) } }),
      },
    })
  } catch {
    return NextResponse.json({ ready: false }, { status: 200 })
  }
}

export async function POST(request: Request) {
  let body: Record<string, any> | null
  try {
    await limitRelayRequest(request)
    body = await readPaymentBody(request) as typeof body
  }
  catch (error) { return paymentError(error) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Provide transfer details.' }, { status: 400 })
  }
  const chainId = Number(body.chainId)
  if (!isMezoChainId(chainId)) return NextResponse.json({ error: 'Choose Mezo Testnet or Mainnet.' }, { status: 400 })
  const settings = config(chainId)
  if (!settings) return NextResponse.json({ error: `Relayer is not configured for Mezo ${chainId === 31611 ? 'Testnet' : 'Mainnet'}.` }, { status: 503 })

  try {
    const sender = body.sender as `0x${string}`
    const token = body.token as `0x${string}`
    const recipient = body.recipient as `0x${string}`
    const amount = BigInt(body.amount)
    const fee = BigInt(body.fee)
    const nonce = BigInt(body.nonce)
    const deadline = BigInt(body.deadline)
    const signature = body.signature as `0x${string}`
    const permitDeadline = BigInt(body.permitDeadline)
    const permit = body.permit

    if (![sender, token, recipient].every((address) => isAddress(address)) || amount <= 0n || fee < 0n || nonce < 0n) {
      return NextResponse.json({ error: 'Invalid transfer details.' }, { status: 400 })
    }
    if (![settings.mezoToken, settings.musdToken].some((allowedToken) => allowedToken.toLowerCase() === token.toLowerCase())) {
      return NextResponse.json({ error: 'Only MEZO and MUSD transfers are supported.' }, { status: 400 })
    }
    const symbol = token.toLowerCase() === settings.mezoToken.toLowerCase() ? 'MEZO' : 'MUSD'
    if (permitDeadline <= 0n || !permit || ![27, 28].includes(Number(permit.v)) || !/^0x[0-9a-fA-F]{64}$/.test(permit.r) || !/^0x[0-9a-fA-F]{64}$/.test(permit.s)) {
      return NextResponse.json({ error: 'Invalid or expired token permit.' }, { status: 400 })
    }
    if (sender.toLowerCase() === recipient.toLowerCase()) return NextResponse.json({ error: 'Sender and recipient must be different.' }, { status: 400 })
    const recovered = await recoverTypedDataAddress({
      domain: domain(settings.chainId, settings.delegate), types: transferTypes, primaryType: 'Transfer',
      message: { token, recipient, amount, fee, nonce, deadline }, signature,
    })
    if (recovered.toLowerCase() !== sender.toLowerCase()) return NextResponse.json({ error: 'Transfer signature does not match sender.' }, { status: 401 })

    const publicClient = createPublicClient({ chain: settings.chain, transport: http() })
    const [delegateCode, tokenCode] = await Promise.all([
      publicClient.getBytecode({ address: settings.delegate }),
      publicClient.getBytecode({ address: token }),
    ])
    if (!delegateCode || delegateCode === '0x' || !tokenCode || tokenCode === '0x') {
      return NextResponse.json({ error: `Delegate or token contract is not deployed on Mezo ${chainId === 31611 ? 'Testnet' : 'Mainnet'}.` }, { status: 503 })
    }
    const [configuredFeeRecipient, configuredMezo, configuredMusd, configuredFeeVersion] = await Promise.all([
      publicClient.readContract({ address: settings.delegate, abi: implementationAbi, functionName: 'feeRecipient' }),
      publicClient.readContract({ address: settings.delegate, abi: implementationAbi, functionName: 'mezoToken' }),
      publicClient.readContract({ address: settings.delegate, abi: implementationAbi, functionName: 'musdToken' }),
      publicClient.readContract({ address: settings.delegate, abi: implementationAbi, functionName: 'FEE_VERSION' }),
    ])
    if (configuredFeeRecipient.toLowerCase() !== settings.feeRecipient.toLowerCase() || configuredMezo.toLowerCase() !== settings.mezoToken.toLowerCase() || configuredMusd.toLowerCase() !== settings.musdToken.toLowerCase() || configuredFeeVersion !== 2n) {
      return NextResponse.json({ error: 'Relayer settings do not match the deployed delegate contract.' }, { status: 503 })
    }
    const account = privateKeyToAccount(settings.privateKey)
    const walletClient = createWalletClient({ account, chain: settings.chain, transport: http() })
    const data = encodeFunctionData({
      abi: transferAbi,
      functionName: 'execute', args: [sender, token, recipient, amount, fee, deadline, signature, permitDeadline, Number(permit.v), permit.r, permit.s],
    })
    const now = Date.now()
    const relayKey = `${settings.chainId}:${sender.toLowerCase()}`
    const requestId = `${chainId}:${settings.delegate}:${keccak256(data)}`
    const cacheKey = `satsrelay:legacy-transfer:${requestId}`
    const shared = hasSharedProjectStorage()
    const accepted = (hash: `0x${string}`) => NextResponse.json({
      hash, explorer: `${settings.chain.blockExplorers.default.url}/tx/${hash}`,
    }, { status: 202 })
    const readSaved = async () => {
      const cached = shared ? await redis(['GET', cacheKey]) : null
      return typeof cached === 'string'
        ? (/^0x[0-9a-f]{64}$/.test(cached) ? { hash: cached as `0x${string}` } : JSON.parse(cached) as RelayBroadcast)
        : recentTransactions.get(requestId)
    }
    const saved = await readSaved()
    if (saved && (!('raw' in saved) || !saved.raw ||
        await publicClient.getTransaction({ hash: saved.hash }).catch(() => null))) return accepted(saved.hash)
    return await withSponsorBroadcastLock(account.address, async hold => {
      for (const [id, entry] of recentTransactions) {
        if (entry.expires <= now) recentTransactions.delete(id)
      }
      const previous = await readSaved()
      const broadcast = async (record: RelayBroadcast & { raw: `0x${string}` }) => {
        try {
          const hash = await walletClient.sendRawTransaction({ serializedTransaction: record.raw as `0x${string}` })
          if (hash !== record.hash) throw new Error('The relay RPC returned an unexpected transaction hash.')
        } catch {
          const known = await publicClient.getTransaction({ hash: record.hash }).catch(() => null)
          if (!known) {
            hold()
            throw new PaymentError(503, 'Broadcast is unconfirmed. Retry the same signed transfer.')
          }
        }
        return accepted(record.hash)
      }
      if (previous) {
        if (!('raw' in previous) || !previous.raw) return accepted(previous.hash)
        const known = await publicClient.getTransaction({ hash: previous.hash }).catch(() => null)
        if (known) return accepted(previous.hash)
        const currentTime = BigInt(Math.floor(Date.now() / 1000))
        if (deadline <= currentTime || permitDeadline <= currentTime) {
          throw new PaymentError(409, 'The saved transaction was not found and its authorization has expired.')
        }
        return broadcast({ ...previous, raw: previous.raw })
      }
      const quote = parseFeeQuote(relayQuoteSecret(settings.privateKey.toLowerCase()), body.quote, symbol)
      if (quote.symbol !== symbol || BigInt(quote.feeAmount) !== fee || BigInt(quote.deadline) !== deadline) {
        return NextResponse.json({ error: 'Transfer does not match the service fee quote.' }, { status: 400 })
      }
      if (deadline < BigInt(Math.floor(Date.now() / 1000)) || deadline > BigInt(Math.floor(Date.now() / 1000) + 300)) {
        return NextResponse.json({ error: 'Signature expired or deadline exceeds five minutes.' }, { status: 400 })
      }
      const currentTime = BigInt(Math.floor(Date.now() / 1000))
      if (permitDeadline <= currentTime || permitDeadline > currentTime + 300n) {
        throw new PaymentError(400, 'Invalid or expired token permit.')
      }
      for (const [key, times] of recentRelays) {
        if (times[times.length - 1] <= now - 10 * 60_000) recentRelays.delete(key)
      }
      await checkSharedProjectRate('public-relay-wallet:' + relayKey, 5)
      const recent = (recentRelays.get(relayKey) ?? []).filter(time => now - time < 10 * 60 * 1000)
      if (recent.length >= 5) throw new PaymentError(429, 'Relay limit reached for this wallet. Try again later.')
      const pendingNonce = await publicClient.readContract({
        address: settings.delegate, abi: nonceAbi, functionName: 'nonce', args: [sender], blockTag: 'pending',
      })
      if (pendingNonce !== nonce) throw new PaymentError(409, 'Transfer signature nonce is stale. Refresh and sign again.')
      const estimatedGas = await publicClient.estimateGas({ account: account.address, to: settings.delegate, data })
      const gasLimit = (estimatedGas * 120n) / 100n
      if (gasLimit > MAX_SPONSORED_GAS_LIMIT) return NextResponse.json({ error: 'Estimated gas exceeds the profitable relay limit.' }, { status: 400 })
      const [gasPrice, relayerBalance] = await Promise.all([
        publicClient.getGasPrice(), publicClient.getBalance({ address: account.address }),
      ])
      if (gasLimit * gasPrice > MAX_SPONSORED_GAS_COST_WEI) return NextResponse.json({ error: 'Network gas is above the current sponsor limit. Try again when fees fall.' }, { status: 503 })
      if (relayerBalance < gasLimit * gasPrice) return NextResponse.json({ error: 'The relayer needs more BTC gas funding.' }, { status: 503 })

      await checkFeeCoverage(symbol, fee, gasLimit * gasPrice)
      if ([deadline, permitDeadline].some(expiry => expiry <= BigInt(Math.floor(Date.now() / 1000)))) {
        throw new PaymentError(409, 'The transfer authorization expired. Review a fresh quote.')
      }
      recent.push(now)
      recentRelays.set(relayKey, recent)
      const sponsorNonce = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' })
      const serializedTransaction = await account.signTransaction({
        chainId, nonce: sponsorNonce, to: settings.delegate, data, gas: gasLimit, gasPrice, type: 'legacy',
      })
      const record = { hash: keccak256(serializedTransaction), raw: serializedTransaction, expires: now + 10 * 60_000 }
      if (shared && await redis(['SET', cacheKey, JSON.stringify(record), 'EX', 600, 'NX']) !== 'OK') {
        throw new PaymentError(409, 'This transfer already has a pending broadcast. Retry the same signed transfer.')
      }
      recentTransactions.set(requestId, record)
      return broadcast(record)
    }, settings.chainId)
  } catch (error) {
    if (error instanceof PaymentError) return paymentError(error)
    console.error('[relay] submission rejected', error instanceof Error ? error.name : 'UnknownError')
    return NextResponse.json({ error: 'Relay submission failed. No success is assumed; check the wallet and network configuration.' }, { status: 400 })
  }
}
