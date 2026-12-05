import type { ProjectFee } from '@/lib/project-sponsorship'
import { permitVaultAddress, vaultExecutionData, vaultForwardData, vaultPermitData } from '@/lib/permit-vault'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { encodeFunctionData, erc20Abi, formatUnits, keccak256, maxUint256, parseAbi, parseEventLogs, parseUnits, recoverTypedDataAddress, zeroAddress, type Address, type Hex } from 'viem'
import { defiAssets, testnetSwapAssets, defiKinds, swapOutputs, swapSymbols, vaultAssets, type DefiKind, type DefiSymbol } from '@/lib/defi-assets'
import { decodeSwapPermits, isPermitSwapOrder, permitSwapAddress, swapPermitAbi, swapPermitData, usesTestnetMezoGateway } from '@/lib/permit-swap'
import { feeQuotes, parseFeeQuote } from '@/lib/aurove-fees'
import { feeTokens, hexOfSize, parseAddress, paymentChain, paymentClient, testnetPaymentClient, PaymentError, type FeeSymbol } from '@/lib/payments'

const router = '0x16A76d3cd3C1e3CE843C6680d6B37E9116b5C706'
const factory = '0x83FE469C636C4081b87bA5b3Ae9991c6Ed104248' as const
const routerAbi = parseAbi([
  'function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,(address from,address to,bool stable,address factory)[] routes,address to,uint256 deadline) returns(uint256[])',
])
const clRouter = '0x37cDd11919ec3860eaD9efB8673d7476E5326225'
const clRouterAbi = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,int24 tickSpacing,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256 amountOut)',
])
const vaultAbi = parseAbi(['function deposit(uint256 amount)', 'function withdraw(uint256 amount)'])
const lendingAbi = parseAbi([
  'function asset() view returns(address)',
  'function previewDeposit(uint256 assets) view returns(uint256)',
  'function previewRedeem(uint256 shares) view returns(uint256)',
  'function deposit(uint256 assets,address receiver) returns(uint256)',
  'function redeem(uint256 shares,address receiver,address owner) returns(uint256)',
])
const actionTypes = {
  Action: [
    { name: 'payer', type: 'address' }, { name: 'sponsor', type: 'address' },
    { name: 'target', type: 'address' }, { name: 'dataHash', type: 'bytes32' },
    { name: 'inputToken', type: 'address' }, { name: 'inputAmount', type: 'uint256' },
    { name: 'outputToken', type: 'address' }, { name: 'minimumOutput', type: 'uint256' },
    { name: 'value', type: 'uint256' }, { name: 'feeToken', type: 'address' },
    { name: 'feeAmount', type: 'uint256' }, { name: 'id', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export const actionAbi = parseAbi([
  'function act((address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline) action,bytes data,bytes signature)',
  'event ActionSettled(bytes32 indexed id,address indexed payer,address indexed target,uint256 outputAmount)',
])

function orderFrom(input: unknown, testnet = false) {
  const order = input as Record<string, unknown> | null
  const payer = parseAddress(order?.payer)
  if (!defiKinds.some((kind) => kind === order?.kind)) throw new PaymentError(400, 'Choose a supported action.')
  const kind = order?.kind as DefiKind
  const source = kind === 'swap' ? order?.source : vaultAssets[kind].source
  const output = kind === 'swap' ? order?.output : vaultAssets[kind].output
  const id = order?.id
  if (!payer || !hexOfSize(id, 32) || BigInt(id) === 0n ||
      typeof source !== 'string' || typeof output !== 'string' || source === output ||
      (kind === 'swap' && (!swapSymbols.some((symbol) => symbol === source) || !swapOutputs(source).some((symbol) => symbol === output)))) {
    throw new PaymentError(400, 'Choose a supported action and asset pair.')
  }
  if (testnet && (kind === 'lend' || kind === 'redeem-lending')) throw new PaymentError(400, 'The lending vault is unavailable on Testnet.')
  const sourceToken = defiAssets[source as DefiSymbol]
  const raw = order?.amount
  if (typeof raw !== 'string' || raw.length > 80 || !/^\d+(\.\d+)?$/.test(raw) ||
      (raw.split('.')[1]?.length ?? 0) > sourceToken.decimals) throw new PaymentError(400, 'Enter a valid amount.')
  const amount = parseUnits(raw, sourceToken.decimals)
  if (amount <= 0n || amount > maxUint256) throw new PaymentError(400, 'Enter a valid amount.')
  return { payer, kind, source: source as DefiSymbol, output: output as DefiSymbol, amount, id } as const
}

function routesFor(source: DefiSymbol, output: DefiSymbol, testnet: boolean) {
  const path = source === 'MUSD' || output === 'MUSD' ? [source, output] : [source, 'MUSD', output] as const
  return path.slice(1).map((symbol, index) => ({
    from: (testnet ? testnetSwapAssets : defiAssets)[path[index]].address, to: (testnet ? testnetSwapAssets : defiAssets)[symbol].address,
    stable: symbol !== 'BTC' && path[index] !== 'BTC' && symbol !== 'MEZO' && path[index] !== 'MEZO', factory: testnet ? '0x4947243CC818b627A5D06d14C4eCe7398A23Ce1A' as const : factory,
  }))
}

const balanceOf = (account: `0x${string}`, token: `0x${string}`) =>
  paymentClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] })

function clParams(order: ReturnType<typeof orderFrom>, deadline: bigint, minimum: bigint) {
  return {
    tokenIn: defiAssets[order.source].address, tokenOut: defiAssets[order.output].address,
    tickSpacing: 200, recipient: order.payer, deadline, amountIn: order.amount,
    amountOutMinimum: minimum, sqrtPriceLimitX96: 0n,
  }
}

function swapCalldata(order: ReturnType<typeof orderFrom>, deadline: bigint, minimum: bigint, testnet: boolean) {
  return !testnet && usesClRouter(order) ? encodeFunctionData({
    abi: clRouterAbi, functionName: 'exactInputSingle', args: [clParams(order, deadline, minimum)],
  }) : encodeFunctionData({
    abi: routerAbi, functionName: 'swapExactTokensForTokens',
    args: [order.amount, minimum, routesFor(order.source, order.output, testnet), order.payer, deadline],
  })
}

function usesClRouter(order: ReturnType<typeof orderFrom>) {
  return order.source === 'MEZO' || order.output === 'MEZO'
}

const quotedSwapGas = (gasUsed: bigint) => (gasUsed * 102n + 99n) / 100n

type QuoteContext = { gateway: Address; sponsor: Address; testnet?: boolean }

async function simulateDefiQuote(order: ReturnType<typeof orderFrom>, feeToken: Address, context: QuoteContext, projectFee?: ProjectFee) {
  // The funded wallet only participates in eth_simulateV1. The temporary
  // signer signs token permissions for the simulation only.
  const shadow = privateKeyToAccount(generatePrivateKey())
  const { gateway, sponsor, testnet = false } = context
  const assets = testnet ? testnetSwapAssets : defiAssets
  const deadline = BigInt(projectFee?.expires ?? Math.floor(Date.now() / 1000) + 120)
  const token = assets[order.source].address
  const swap = order.kind === 'swap'
  const fromOutput = (order.kind === 'withdraw' || order.kind === 'redeem-lending') &&
    defiAssets[order.output].address.toLowerCase() === feeToken.toLowerCase()
  const { target, data } = actionCall({ ...order, payer: shadow.address }, gateway, deadline, 1n, testnet)
  const message = {
    payer: shadow.address, sponsor, target, dataHash: keccak256(data),
    inputToken: token, inputAmount: order.amount, outputToken: (testnet ? testnetSwapAssets : defiAssets)[order.output].address,
    minimumOutput: 1n, value: 0n, feeToken, feeAmount: projectFee ? 0n : 1n, id: order.id, deadline,
  } as const
  const signature = await shadow.signTypedData({
    domain: { name: 'SatsRelay Sponsored Payment', version: '2', chainId: testnet ? 31611 : paymentChain.id, verifyingContract: gateway },
    primaryType: 'Action', types: actionTypes, message,
  })
  const [permitData, forward] = await Promise.all([
    swap ? swapPermitData(message, gateway, testnet) : vaultPermitData(message, gateway, testnet),
    swap ? null : vaultForwardData(message, data, testnet),
  ])
  const permits = await Promise.all(permitData.map((permission) => shadow.signTypedData(permission)))
  const callData = swap
    ? encodeFunctionData({ abi: swapPermitAbi, functionName: 'swap', args: [message, signature, ...decodeSwapPermits(message, permits)] })
    : vaultExecutionData(message, gateway, signature, {
      permits, forwardNonce: forward?.message.nonce.toString(),
      forwardSignature: forward ? await shadow.signTypedData(forward) : undefined,
    })
  const sameToken = !projectFee && token.toLowerCase() === feeToken.toLowerCase()
  const funding: { account: Address; to: Address; data: Hex }[] = [{ account: order.payer, to: token, data: encodeFunctionData({
    abi: erc20Abi, functionName: 'transfer', args: [shadow.address, order.amount + (sameToken ? 2n : 0n)],
  }) }]
  if (!projectFee && !sameToken && !fromOutput) funding.push({ account: order.payer, to: feeToken, data: encodeFunctionData({
    abi: erc20Abi, functionName: 'transfer', args: [shadow.address, 2n],
  }) })
  const [block] = await (testnet ? testnetPaymentClient : paymentClient).simulateBlocks({ validation: false, blocks: [{
    calls: [...funding, {
      account: sponsor, to: gateway, gas: 900_000n,
      data: callData,
    }],
  }] })
  const call = block?.calls.at(-1)
  if (!call || call.status !== 'success' || block.calls.some((entry) => entry.status !== 'success')) return
  const [settled] = parseEventLogs({ abi: actionAbi, eventName: 'ActionSettled', logs: call.logs ?? [] })
  if (settled) return { expected: settled.args.outputAmount, gas: swap ? quotedSwapGas(call.gasUsed) : (call.gasUsed * 120n + 99n) / 100n }
}

async function prepareQuote(key: string, order: ReturnType<typeof orderFrom>, context: QuoteContext) {
  const source = defiAssets[order.source].address
  const [gasPrice, inputBalance, mezo, musd] = await Promise.all([
    paymentClient.getGasPrice(), balanceOf(order.payer, source),
    balanceOf(order.payer, feeTokens.MEZO.address).catch(() => undefined),
    balanceOf(order.payer, feeTokens.MUSD.address).catch(() => undefined),
  ])
  if (inputBalance < order.amount) throw new PaymentError(422, `Your wallet does not have enough ${order.source}.`)
  const balances: Partial<Record<FeeSymbol, bigint>> = { MEZO: mezo, MUSD: musd }
  const inputSymbol = Object.hasOwn(feeTokens, order.source) ? order.source as FeeSymbol : undefined
  if (inputSymbol) balances[inputSymbol] = inputBalance
  let shortfall: string | undefined
  for (const symbol of new Set<FeeSymbol>(['MEZO', 'MUSD', ...(inputSymbol ? [inputSymbol] : [])])) {
    const reserved = symbol === order.source ? order.amount : 0n
    const available = (balances[symbol] ?? 0n) - reserved + (order.kind === 'withdraw' && symbol === 'MUSD' ? order.amount : 0n)
    if (available <= 0n) continue
    const simulation = await simulateDefiQuote(order, feeTokens[symbol].address, context)
    if (!simulation) continue
    const quote = (await feeQuotes(key, simulation.gas * gasPrice, [symbol]))[symbol]
    if (!quote) continue
    const fee = BigInt(quote.amount)
    if (available < fee) {
      shortfall ??= `The estimated fee is ${formatUnits(fee, feeTokens[symbol].decimals)} ${symbol}. Your wallet needs ${formatUnits(fee - available, feeTokens[symbol].decimals)} more ${symbol} after reserving the action amount.`
      continue
    }
    const minimum = order.kind === 'deposit' || order.kind === 'withdraw' ? order.amount : simulation.expected * 995n / 1000n
    if (!minimum) throw new PaymentError(422, 'The amount is too small for this action.')
    return { order, fee: quote, expected: simulation.expected.toString(), minimum: minimum.toString() }
  }
  throw new PaymentError(422, shortfall ?? 'Could not find an action quote and an available fee asset. Check the input and fee token balances.')
}

export async function prepareProjectDefi(input: unknown, context: QuoteContext, fee: ProjectFee) {
  const order = orderFrom(input, context.testnet)
  const [simulation, gasPrice] = await Promise.all([
    simulateDefiQuote(order, zeroAddress, context, fee),
    (context.testnet ? testnetPaymentClient : paymentClient).getGasPrice(),
  ])
  if (!simulation) return
  const minimum = order.kind === 'withdraw' || order.kind === 'deposit' ? order.amount : simulation.expected * 995n / 1000n
  if (minimum <= 0n) return
  return { order, fee, minimum: minimum.toString(), expected: simulation.expected.toString(), cost: simulation.gas * gasPrice }
}

export async function prepareDefi(key: string, input: unknown, context?: QuoteContext) {
  if (!context) throw new PaymentError(503, 'Action simulation is unavailable.')
  return prepareQuote(key, orderFrom(input), context)
}

function actionCall(order: ReturnType<typeof orderFrom>, gateway: Address, deadline: bigint, minimum: bigint, testnet: boolean) {
  const lending = order.kind === 'lend' || order.kind === 'redeem-lending'
  const concentrated = !testnet && order.kind === 'swap' && usesClRouter(order)
  const data = order.kind === 'swap'
    ? swapCalldata(order, deadline, minimum, testnet)
    : order.kind === 'lend' ? encodeFunctionData({
    abi: lendingAbi, functionName: 'deposit', args: [order.amount, order.payer],
  }) : order.kind === 'redeem-lending' ? encodeFunctionData({
    abi: lendingAbi, functionName: 'redeem', args: [order.amount, order.payer, gateway],
  }) : encodeFunctionData({
    abi: vaultAbi, functionName: order.kind, args: [order.amount],
  })
  const target: Address = order.kind === 'swap' ? (concentrated ? clRouter : testnet ? '0x9a1ff7FE3a0F69959A3fBa1F1e5ee18e1A9CD7E9' : router) : lending ? defiAssets.lendingShares.address : (testnet ? testnetSwapAssets : defiAssets).sMUSD.address
  return { data, target }
}

export function makeDefiAction(key: string, sponsor: Address, gateway: Address, input: unknown, quote: unknown, minimum: unknown, projectFee?: ProjectFee, testnet = false) {
  const order = orderFrom(input, testnet)
  if (typeof minimum !== 'string' || !/^[1-9][0-9]{0,77}$/.test(minimum) || BigInt(minimum) > maxUint256 ||
      ((order.kind === 'deposit' || order.kind === 'withdraw') && BigInt(minimum) !== order.amount)) throw new PaymentError(400, 'Get a new action quote.')
  if (order.payer === sponsor) throw new PaymentError(400, 'Use a different wallet from the sponsor.')
  const { feeToken, feeAmount, deadline } = projectFee ? { feeToken: zeroAddress, feeAmount: projectFee.amount, deadline: projectFee.expires } : parseFeeQuote(key, quote, order.source)
  const { data, target } = actionCall(order, gateway, BigInt(deadline), BigInt(minimum), testnet)
  const message = {
    payer: order.payer, sponsor, target,
    dataHash: keccak256(data), inputToken: (testnet ? testnetSwapAssets : defiAssets)[order.source].address,
    inputAmount: order.amount, outputToken: (testnet ? testnetSwapAssets : defiAssets)[order.output].address, minimumOutput: BigInt(minimum),
    value: 0n, feeToken, feeAmount: BigInt(feeAmount), id: order.id, deadline: BigInt(deadline),
  } as const
  const typedData = {
    domain: { name: 'SatsRelay Sponsored Payment', version: '2', chainId: testnet ? 31611 : paymentChain.id, verifyingContract: gateway },
    primaryType: 'Action', types: actionTypes, message,
  } as const
  return { data, message, typedData }
}

export async function signedDefiAction(key: string, sponsor: `0x${string}`, input: Record<string, unknown>, projectFee?: ProjectFee, testnet = false) {
  const permitSwap = isPermitSwapOrder(input.order)
  const gateway = permitSwap ? await permitSwapAddress(Boolean(projectFee), testnet, usesTestnetMezoGateway(input.order)) : await permitVaultAddress(Boolean(projectFee), testnet)
  const { message, typedData } = makeDefiAction(key, sponsor, gateway, input.order, input.quote, input.minimum, projectFee, testnet)
  const signature = input.signature
  if (!hexOfSize(signature, 65) ||
      await recoverTypedDataAddress({ ...typedData, signature }).catch(() => zeroAddress) !== message.payer) {
    throw new PaymentError(400, 'The action signature does not match your wallet.')
  }
  const call = permitSwap
    ? encodeFunctionData({ abi: swapPermitAbi, functionName: 'swap', args: [message, signature, ...decodeSwapPermits(message, input.permits)] })
    : vaultExecutionData(message, gateway, signature, input)
  return { payer: message.payer, gateway, permitSwap, data: call }
}
