import { reservePaymasterQuote } from '@/lib/erc4337-paymaster-reservations'
import { concatHex, decodeAbiParameters, encodeAbiParameters, erc20Abi, keccak256, padHex, parseAbi, parseAbiParameters, toHex, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { feeQuotes } from '@/lib/aurove-fees'
import { mezoNetworks } from '@/lib/mezo'
import { feeTokens, parseAddress, paymentClient, testnetPaymentClient } from '@/lib/payments'

const quoteAbi = parseAbiParameters('(address token,uint128 maximumTokenCharge,uint128 maximumGasCost,uint128 settlementBudget,uint48 validUntil,bytes32 project)')
const operationAbi = parseAbiParameters('address,uint256,bytes32,bytes32,bytes32,uint256,bytes32,bytes32')
const signingAbi = parseAbiParameters('uint256,address,bytes32,(address token,uint128 maximumTokenCharge,uint128 maximumGasCost,uint128 settlementBudget,uint48 validUntil,bytes32 project)')
const paymasterAbi = parseAbi(['function signer() view returns (address)', 'function mezo() view returns (address)', 'function musd() view returns (address)', 'function balanceOf(address) view returns (uint256)'])
const entryPoint = '0x0000000071727de22e5e9d8baf0edac6f37da032'
const verification = 180_000n
const settlement = 80_000n
const limit128 = (1n << 128n) - 1n

function number(value: unknown, limit = limit128) {
  if (typeof value !== 'string' || !/^0x[\da-f]{1,64}$/i.test(value) || BigInt(value) > limit) throw new TypeError('Invalid gas or nonce field.')
  return BigInt(value)
}

function data(value: unknown = '0x'): Hex {
  if (typeof value !== 'string' || !/^0x(?:[\da-f]{2}){0,8192}$/i.test(value)) throw new TypeError('Invalid UserOperation bytes.')
  return value as Hex
}

const packed = (left: bigint, right: bigint) => concatHex([padHex(toHex(left), { size: 16 }), padHex(toHex(right), { size: 16 })])

export async function tokenPaymaster(chainId: 31611 | 31612, project: string, stub: boolean, input: unknown) {
  const network = chainId === 31611 ? 'TESTNET' : 'MAINNET'
  const paymaster = parseAddress(process.env[`SATSRELAY_${network}_TOKEN_PAYMASTER`])
  const key = process.env.SATSRELAY_PAYMASTER_SIGNER_KEY?.trim().replace(/^0x/i, '')
  const cap = process.env.SATSRELAY_PAYMASTER_MAX_GAS_COST_WEI
  if (!paymaster || !key || !/^[\da-f]{64}$/i.test(key) || !cap || !/^[1-9]\d{0,37}$/.test(cap)) {
    throw new Error('Token paymaster configuration is unavailable.')
  }
  const userOp = input as Record<string, unknown>
  const sender = parseAddress(userOp?.sender)
  if (!sender) throw new TypeError('Invalid sender.')
  const reply = { paymaster, paymasterVerificationGasLimit: toHex(verification), paymasterPostOpGasLimit: toHex(settlement) }
  const registry = chainId === 31611 ? {
    MEZO: { address: mezoNetworks[31611].tokens.MEZO }, MUSD: { address: mezoNetworks[31611].tokens.MUSD },
  } : feeTokens
  if (stub) {
    const placeholder = encodeAbiParameters(quoteAbi, [{
      token: registry.MEZO.address, maximumTokenCharge: 1n, maximumGasCost: BigInt(cap), settlementBudget: 0n,
      validUntil: 2 ** 48 - 1, project: `0x${project}` as Hex,
    }])
    return { ...reply, paymasterData: concatHex([placeholder, `0x${'ff'.repeat(65)}`]) }
  }
  const factory = userOp.factory === undefined ? undefined : parseAddress(userOp.factory)
  if ((!factory && userOp.factory !== undefined) || (!factory && userOp.factoryData !== undefined)) throw new TypeError('Invalid account factory.')
  const nonce = number(userOp.nonce, (1n << 256n) - 1n)
  const verificationGas = number(userOp.verificationGasLimit)
  const callGas = number(userOp.callGasLimit)
  const preVerificationGas = number(userOp.preVerificationGas)
  const maxFee = number(userOp.maxFeePerGas)
  const priority = number(userOp.maxPriorityFeePerGas)
  if (priority > maxFee) throw new TypeError('Invalid fee settings.')
  const maximumGasCost = (verificationGas + callGas + preVerificationGas + verification + settlement) * maxFee
  if (!maximumGasCost || maximumGasCost > BigInt(cap)) throw new TypeError('Gas cost exceeds the configured paymaster ceiling.')
  const client = chainId === 31611 ? testnetPaymentClient : paymentClient
  const signer = privateKeyToAccount(`0x${key}`)
  // Mainnet-fork MUSD automatic-refund settlement used 85,859 gas.
  const settlementGas = process.env.SATSRELAY_PAYMASTER_SETTLEMENT_GAS?.trim() || '86000'
  if (!/^[1-9]\d{0,5}$/.test(settlementGas)) throw new Error('Invalid settlement gas budget.')
  const settlementBudget = BigInt(settlementGas) * await client.getGasPrice()
  if (settlementBudget + maximumGasCost > limit128) throw new Error('The fee budget exceeds the quote format.')
  const [authorizedSigner, mezo, musd, deposit, quotes] = await Promise.all([
    client.readContract({ address: paymaster, abi: paymasterAbi, functionName: 'signer' }),
    client.readContract({ address: paymaster, abi: paymasterAbi, functionName: 'mezo' }),
    client.readContract({ address: paymaster, abi: paymasterAbi, functionName: 'musd' }),
    client.readContract({ address: entryPoint, abi: paymasterAbi, functionName: 'balanceOf', args: [paymaster] }),
    feeQuotes(`erc4337:${chainId}:${project}:${sender}`, maximumGasCost + settlementBudget, ['MEZO', 'MUSD']),
  ])
  if (deposit < maximumGasCost || authorizedSigner.toLowerCase() !== signer.address.toLowerCase() ||
      mezo.toLowerCase() !== registry.MEZO.address.toLowerCase() || musd.toLowerCase() !== registry.MUSD.address.toLowerCase()) {
    throw new Error('The paymaster is unfunded or misconfigured.')
  }
  const operation = keccak256(encodeAbiParameters(operationAbi, [
    sender, nonce, keccak256(factory ? concatHex([factory, data(userOp.factoryData)]) : '0x'),
    keccak256(data(userOp.callData)), packed(verificationGas, callGas), preVerificationGas,
    packed(priority, maxFee), packed(verification, settlement),
  ]))
  for (const symbol of ['MEZO', 'MUSD'] as const) {
    const price = quotes[symbol]
    if (!price || BigInt(price.amount) > limit128) continue
    const token = registry[symbol].address
    const maximumTokenCharge = BigInt(price.amount)
    const [balance, allowance] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [sender] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [sender, paymaster] }),
    ])
    if (balance < maximumTokenCharge || allowance < maximumTokenCharge) continue
    const quote = { token, maximumTokenCharge, maximumGasCost, settlementBudget, validUntil: price.expires, project: `0x${project}` as Hex }
    const hash = keccak256(encodeAbiParameters(signingAbi, [BigInt(chainId), paymaster, operation, quote]))
    const signature = await signer.sign({ hash })
    const response = { ...reply, paymasterData: concatHex([encodeAbiParameters(quoteAbi, [quote]), signature]),
      tokenCharge: { symbol, token, maximum: price.amount, settlementBudgetWei: settlementBudget.toString(), expires: price.expires } }
    return reservePaymasterQuote(chainId, paymaster, project, maximumGasCost, deposit, price.expires, operation, response)
  }
  throw new TypeError('The smart account needs an approved MEZO or MUSD fee balance.')
}

export function verifyPaymasterProject(input: unknown, paymaster: string, project: string) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const op = input as Record<string, unknown>
  // This endpoint uses the unpacked v0.7 RPC shape.
  if (op.paymasterAndData !== undefined) return false
  if (typeof op.paymaster !== 'string' || op.paymaster.toLowerCase() !== paymaster.toLowerCase()) return true
  if (typeof op.paymasterData !== 'string' || !/^0x[0-9a-f]{514}$/i.test(op.paymasterData)) return false
  try {
    const [quote] = decodeAbiParameters(quoteAbi, op.paymasterData.slice(0, 386) as Hex)
    return quote.project.toLowerCase() === '0x' + project.toLowerCase()
  } catch {
    return false
  }
}
