import { encodeFunctionData, keccak256, parseAbi, type Address, type Hex } from 'viem'
import { defiAssets, testnetSwapAssets } from '@/lib/defi-assets'
import { decodePermitSignatures, signablePermits, type PermitSwapAction } from '@/lib/permit-swap'
import { hexOfSize, parseAddress, paymentChain, paymentClient, testnetPaymentClient, PaymentError } from '@/lib/payments'

const forwarder = '0xE6F919e62c370Ef04EDF4cA5E2a901Ea1aa87085'
const testnetForwarder = '0x5fA3D34F6c1537A0393098F0e124064B66cE8E24'
const forwarderAbi = parseAbi(['function getNonce(address from) view returns (uint256)'])
const abi = parseAbi([
  'function run((address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline) action,bytes signature,(uint8 v,bytes32 r,bytes32 s) inputPermit,(uint8 v,bytes32 r,bytes32 s) feePermit,uint256 nonce,bytes forwardSignature)',
])
const isSavings = (action: PermitSwapAction) => [defiAssets.sMUSD.address.toLowerCase(), testnetSwapAssets.sMUSD.address.toLowerCase()].includes(action.target.toLowerCase())
const isWithdrawal = (action: PermitSwapAction) => isSavings(action) && action.inputToken.toLowerCase() === action.target.toLowerCase()

export async function permitVaultAddress(projectPaid = false, testnet = false) {
  const address = parseAddress(testnet ? '0xc4e974ecb63efc43866ea713e034f7ebd50e27cf' : projectPaid ? process.env.PROJECT_PERMIT_VAULT_MAINNET : process.env.PERMIT_VAULT_MAINNET)
  if (!address) throw new PaymentError(503, 'The sponsored vault is unavailable.')
  const runtime = await (testnet ? testnetPaymentClient : paymentClient).getCode({ address })
  const projectHash = '0x20b5dfc242ddde4cb46079cffcef3161db1fab4ab6e5648081e3ad081794bff6'
  const validHashes = testnet ? ['0xe569812f48cde39b356be52479bce90e207f4a778e72de56eaa849f257793ea4'] : projectPaid ? [projectHash] : [projectHash, '0x70997460b423d12b9776e60449e76420a7af06da09d2f2bbf19b0136748b36b0']
  if (!runtime || !validHashes.includes(keccak256(runtime))) {
    throw new PaymentError(503, 'The sponsored vault contract could not be verified.')
  }
  return address
}

function permitRequests(action: PermitSwapAction, gateway: Address) {
  if (action.feeAmount === 0n) {
    return isWithdrawal(action) ? [] : [{
      token: action.inputToken, value: action.inputAmount, spender: isSavings(action) ? action.target : gateway,
      bareDomain: action.inputToken.toLowerCase() === defiAssets.lendingShares.address.toLowerCase(),
    }]
  }
  const sameToken = action.inputToken.toLowerCase() === action.feeToken.toLowerCase()
  const fee = { token: action.feeToken, value: action.feeAmount, spender: gateway }
  if (isWithdrawal(action)) return [fee]
  if (isSavings(action)) return [
    { token: action.inputToken, value: action.inputAmount, spender: action.target },
    { ...fee, nonceOffset: sameToken ? 1n : 0n },
  ]
  const input = {
    token: action.inputToken, value: action.inputAmount, spender: gateway,
    bareDomain: action.inputToken.toLowerCase() === defiAssets.lendingShares.address.toLowerCase(),
  }
  return sameToken ? [{ ...input, value: input.value + fee.value }] : [input, fee]
}

export function vaultPermitData(action: PermitSwapAction, gateway: Address, testnet = false) {
  return signablePermits(action, permitRequests(action, gateway), testnet)
}

export async function vaultForwardData(action: PermitSwapAction, data: Hex, testnet = false) {
  if (!isSavings(action)) return null
  const target = testnet ? testnetForwarder : forwarder
  const nonce = await (testnet ? testnetPaymentClient : paymentClient).readContract({
    address: target, abi: forwarderAbi, functionName: 'getNonce', args: [action.payer],
  })
  return {
    domain: { name: 'SatsRelay Vault', version: '1', chainId: testnet ? 31611 : paymentChain.id, verifyingContract: target },
    types: { ForwardRequest: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' }, { name: 'gas', type: 'uint256' },
      { name: 'nonce', type: 'uint256' }, { name: 'data', type: 'bytes' },
      { name: 'validUntilTime', type: 'uint256' },
    ] },
    primaryType: 'ForwardRequest',
    message: { from: action.payer, to: action.target, value: 0n, gas: 550_000n, nonce, data, validUntilTime: action.deadline },
  } as const
}

export function vaultExecutionData(action: PermitSwapAction, gateway: Address, signature: Hex, input: Record<string, unknown>) {
  const [first, second] = decodePermitSignatures(permitRequests(action, gateway).length, input.permits)
  let nonce = 0n
  let forwardSignature: Hex = '0x'
  if (isSavings(action)) {
    if (typeof input.forwardNonce !== 'string' || !/^\d{1,78}$/.test(input.forwardNonce) || !hexOfSize(input.forwardSignature, 65)) {
      throw new PaymentError(400, 'Sign the savings vault request in your wallet.')
    }
    nonce = BigInt(input.forwardNonce)
    forwardSignature = input.forwardSignature
  }
  const permits = isWithdrawal(action) ? [second, first] as const : [first, second] as const
  return encodeFunctionData({ abi, functionName: 'run', args: [action, signature, ...permits, nonce, forwardSignature] })
}
