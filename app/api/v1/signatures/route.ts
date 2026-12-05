import { isAddress, parseAbi, type Hex } from 'viem'
import { authenticateProject } from '@/lib/project-auth'
import { hexOfSize, paymentClient, testnetPaymentClient, paymentError, PaymentError, readPaymentBody } from '@/lib/payments'

const abi = parseAbi(['function isValidSignature(bytes32 digest, bytes signature) view returns (bytes4)'])
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    await authenticateProject(request)
    const input = await readPaymentBody(request) as Record<string, unknown> | null
    const { chainId, account, digest, signature } = input ?? {}
    if ((chainId !== 31611 && chainId !== 31612) ||
        typeof account !== 'string' || !isAddress(account) || !hexOfSize(digest, 32) ||
        typeof signature !== 'string' || !/^0x(?:[\da-f]{2}){0,8192}$/i.test(signature)) {
      throw new PaymentError(400, 'Provide a Mezo chain, account, digest, and contract signature.')
    }
    const client = chainId === 31611 ? testnetPaymentClient : paymentClient
    try {
      const result = await client.readContract({
        address: account, abi, functionName: 'isValidSignature', args: [digest, signature as Hex],
      })
      return Response.json({ valid: result === '0x1626ba7e' })
    } catch (error) {
      if (error instanceof Error && error.name === 'ContractFunctionExecutionError' &&
          'cause' in error && error.cause instanceof Error &&
          ['ContractFunctionRevertedError', 'ContractFunctionZeroDataError'].includes(error.cause.name)) {
        return Response.json({ valid: false })
      }
      throw error
    }
  } catch (error) {
    return paymentError(error)
  }
}
