import { getAddress, keccak256, parseAbi, parseSignature, zeroHash, type Address, type ContractFunctionArgs, type Hex } from 'viem'
import { hexOfSize, parseAddress, PaymentError, paymentClient, paymentChain, testnetPaymentClient } from '@/lib/payments'

const projectRuntimeHash = '0xca7c0889f2403b0c7d8cd4ca57705cfb2e33ab6cdbbd18aed7f321f495166b76'
const runtimeHash = '0xc01c485a539a07a079a457fc98ba9ad65cd2815bf5f41f24cd10b76f0993ddf1'
export const swapPermitAbi = parseAbi([
  'function swap((address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline) action,bytes signature,(uint8 v,bytes32 r,bytes32 s) inputPermit,(uint8 v,bytes32 r,bytes32 s) feePermit)',
])
export type PermitSwapAction = ContractFunctionArgs<typeof swapPermitAbi, 'nonpayable', 'swap'>[0]
const permitReadAbi = parseAbi(['function name() view returns(string)', 'function nonces(address owner) view returns(uint256)'])
const permitTypes = {
  Permit: [
    { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export function usesTestnetMezoGateway(input: unknown) {
  const order = input as { source?: unknown; output?: unknown } | null
  return order?.source === 'MEZO' || order?.output === 'MEZO'
}

export async function permitSwapAddress(projectPaid = false, testnet = false, mezo = false) {
  const gateway = parseAddress(testnet ? (mezo ? "0xc0b19cdf713811eb8f494a3560a8768c99e1703a" : process.env.PROJECT_PERMIT_SWAP_TESTNET) : projectPaid ? process.env.PROJECT_PERMIT_SWAP_MAINNET : process.env.PERMIT_SWAP_ALL_ROUTES_MAINNET)
  if (!gateway) throw new PaymentError(503, 'MetaMask swap support is awaiting deployment.')
  const runtime = await (testnet ? testnetPaymentClient : paymentClient).getCode({ address: gateway })
  const validHashes = testnet ? [mezo ? '0x89d7fe2b2889760bd07d8bbbd000edd8f11ce5bb0068454895bd99651e0dd24e' : '0x442d6fbafb0f185b07866a5bb0c1b1529d79010be3652b41babc8a48dc240759'] : projectPaid ? [projectRuntimeHash] : [runtimeHash, projectRuntimeHash]
  if (!runtime || !validHashes.includes(keccak256(runtime))) throw new PaymentError(503, 'The swap contract could not be verified.')
  return gateway
}

export function isPermitSwapOrder(input: unknown) {
  const value = input as Record<string, unknown> | null
  return value?.kind === 'swap'
}

export function swapPermitRequests(action: PermitSwapAction) {
  if (action.feeAmount === 0n) return [{ token: action.inputToken, value: action.inputAmount }]
  if (getAddress(action.inputToken) === getAddress(action.feeToken)) {
    return [{ token: action.inputToken, value: action.inputAmount + action.feeAmount }]
  }
  return [{ token: action.inputToken, value: action.inputAmount }, { token: action.feeToken, value: action.feeAmount }]
}

export async function swapPermitData(action: PermitSwapAction, spender: Address, testnet = false) {
  return signablePermits(action, swapPermitRequests(action).map((request) => ({ ...request, spender })), testnet)
}

export async function signablePermits(action: PermitSwapAction, requests: { token: Address; value: bigint; spender: Address; nonceOffset?: bigint; bareDomain?: boolean }[], testnet = false) {
  return Promise.all(requests.map(async ({ token, value, spender, nonceOffset = 0n, bareDomain }) => {
    const [name, nonce] = await Promise.all([
      bareDomain ? undefined : (testnet ? testnetPaymentClient : paymentClient).readContract({ address: token, abi: permitReadAbi, functionName: 'name' }),
      (testnet ? testnetPaymentClient : paymentClient).readContract({ address: token, abi: permitReadAbi, functionName: 'nonces', args: [action.payer] }),
    ])
    return {
      domain: { ...(name === undefined ? {} : { name, version: '1' }), chainId: testnet ? 31611 : paymentChain.id, verifyingContract: token },
      types: permitTypes, primaryType: 'Permit', message: { owner: action.payer, spender, value, nonce: nonce + nonceOffset, deadline: action.deadline },
    } as const
  }))
}

export function decodeSwapPermits(action: PermitSwapAction, signatures: unknown) {
  return decodePermitSignatures(swapPermitRequests(action).length, signatures)
}

export function decodePermitSignatures(count: number, signatures: unknown) {
  if (!Array.isArray(signatures) || signatures.length !== count ||
      !signatures.every((signature) => hexOfSize(signature, 65))) throw new PaymentError(400, 'Sign the requested token permissions.')
  const permits = signatures.map((signature: Hex) => {
    const { r, s, yParity } = parseSignature(signature)
    if (yParity !== 0 && yParity !== 1) throw new PaymentError(400, 'Invalid token permission signature.')
    return { v: yParity + 27, r, s }
  })
  const empty = { v: 0, r: zeroHash, s: zeroHash }
  return [permits[0] ?? empty, permits[1] ?? empty] as const
}
