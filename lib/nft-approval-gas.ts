import { encodeFunctionData, keccak256, parseAbi, toHex, zeroAddress } from 'viem'
import { relayContractCall } from '@/lib/contract-sponsorship'
import { hexOfSize, parseAddress, PaymentError, testnetPaymentClient } from '@/lib/payments'
import type { Project } from '@/lib/project-sponsorship'

const fundingGateway = '0xacac93ea772d583190aa427e6bc9ea60f562feb6'
const fundingRuntime = '0xd70bd3807e86e8d4850fd2eab7b88d84356baea02df6d6698a8a3e99e8a438a2'
const nftAbi = parseAbi([
  'function approve(address spender,uint256 tokenId)',
  'function ownerOf(uint256 tokenId) view returns(address)',
  'function getApproved(uint256 tokenId) view returns(address)',
  'function isApprovedForAll(address owner,address operator) view returns(bool)',
])
const fundingAbi = parseAbi(['function fundApproval(address collection,uint256 tokenId,address spender)'])

export async function quoteNftApprovalGas(input: Record<string, unknown>, project: Project | undefined, chainId: number) {
  if (chainId !== 31611) throw new PaymentError(400, 'NFT approval funding is available on Mezo Testnet.')
  const payer = parseAddress(input.payer)
  const collection = parseAddress(input.collection)
  const spender = parseAddress(input.spender)
  const id = input.id
  if (!payer || !collection || !spender || [payer, collection, spender].includes(zeroAddress) ||
      payer === spender || collection === spender || !hexOfSize(id, 32) || BigInt(id) === 0n ||
      typeof input.tokenId !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(input.tokenId) || BigInt(input.tokenId) >= 2n ** 256n) {
    throw new PaymentError(400, 'Provide a wallet, NFT collection, spender, token ID, and unique request ID.')
  }
  const gateway = parseAddress(fundingGateway)
  if (!gateway) throw new PaymentError(503, 'NFT approval funding is unavailable.')
  const client = testnetPaymentClient
  const tokenId = BigInt(input.tokenId)
  const [owner, approved, operator, code] = await Promise.all([
    client.readContract({ address: collection, abi: nftAbi, functionName: 'ownerOf', args: [tokenId] }),
    client.readContract({ address: collection, abi: nftAbi, functionName: 'getApproved', args: [tokenId] }),
    client.readContract({ address: collection, abi: nftAbi, functionName: 'isApprovedForAll', args: [payer, spender] }),
    client.getCode({ address: gateway }),
  ]).catch(() => { throw new PaymentError(422, 'The NFT ownership and approval could not be checked.') })
  if (!code || keccak256(code) !== fundingRuntime) throw new PaymentError(503, 'The approval funding contract could not be verified.')
  if (owner.toLowerCase() !== payer.toLowerCase()) throw new PaymentError(422, 'The connected wallet does not own this NFT.')
  if (operator || approved.toLowerCase() === spender.toLowerCase()) return Response.json({ status: 'already-approved' })

  const data = encodeFunctionData({ abi: nftAbi, functionName: 'approve', args: [spender, tokenId] })
  const fees = await client.estimateFeesPerGas()
  const estimate = await client.estimateGas({ account: payer, to: collection, data }).catch(() => {
    throw new PaymentError(422, 'The NFT approval could not be simulated.')
  })
  // The intrinsic floor also protects against RPCs that underestimate calldata gas.
  const gas = ((estimate > 80_000n ? estimate : 80_000n) * 12n + 9n) / 10n
  const value = gas * fees.maxFeePerGas
  const approval = { from: payer, to: collection, data, gas: toHex(gas), maxFeePerGas: toHex(fees.maxFeePerGas),
    maxPriorityFeePerGas: toHex(fees.maxPriorityFeePerGas) }
  const order = {
    execution: 'forwarded-native', payer, target: gateway, value: value.toString(), id,
    data: encodeFunctionData({ abi: fundingAbi, functionName: 'fundApproval', args: [collection, tokenId, spender] }),
  }
  const response = await relayContractCall({ action: 'quote-call', order }, project, 31611)
  return Response.json({ status: 'funding-required', order, approval, prepared: await response.json() })
}
