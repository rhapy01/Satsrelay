import { relayPrivateKey } from '@/lib/relay-credentials'
import { quoteNftApprovalGas } from '@/lib/nft-approval-gas'
import { relayContractCall, sponsoredCallSettlement, sponsoredSmartAccount } from '@/lib/contract-sponsorship'
import { privateKeyToAccount } from 'viem/accounts'
import { authenticateProject } from '@/lib/project-auth'
import { relayRequest } from '@/lib/aurove-relay'
import { loadProjectPolicy, pendingProjectBroadcast, projectBroadcastDeadline, projectActions, projectPoliciesActive, projectPolicy, projectTransactionBilling } from '@/lib/project-sponsorship'
import { hexOfSize, paymentClient, testnetPaymentClient, paymentError, PaymentError, readPaymentBody } from '@/lib/payments'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const digest = await authenticateProject(request)
    const configuredProject = await (projectPoliciesActive ? loadProjectPolicy(digest) : projectPolicy(digest))
    const project = configuredProject && !projectPoliciesActive
      ? { ...configuredProject, enabled: true, actions: [...projectActions], maxGasCostWei: 1_500_000_000_000 }
      : configuredProject
    const input = await readPaymentBody(request) as Record<string, unknown> | null
    const chainId = input?.chainId ?? 31612
    if (chainId !== 31611 && chainId !== 31612) throw new PaymentError(400, 'Choose a supported Mezo chain ID.')
    const testnet = chainId === 31611
    const client = testnet ? testnetPaymentClient : paymentClient
    if (input?.action === 'quote-nft-approval-gas') return await quoteNftApprovalGas(input, project, chainId)
    if (input?.action === 'sponsor-health') {
      const key = relayPrivateKey(chainId)
      if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new PaymentError(503, 'The relayer is unavailable.')
      const address = privateKeyToAccount(`0x${key}`).address
      const threshold = (testnet ? process.env.SATSRELAY_TESTNET_BALANCE_WARNING_WEI : process.env.SATSRELAY_MAINNET_BALANCE_WARNING_WEI) ?? '0'
      if (!/^(0|[1-9][0-9]{0,77})$/.test(threshold)) throw new PaymentError(503, 'The relayer funding threshold is invalid.')
      const balance = await client.getBalance({ address })
      return Response.json({ chainId, address, asset: 'BTC', balanceWei: balance.toString(), warningThresholdWei: threshold,
        status: balance === 0n ? 'empty' : balance < BigInt(threshold) ? 'low' : 'funded' })
    }
    if (input?.action === 'smart-account') return Response.json(await sponsoredSmartAccount(input.owner, chainId))
    if (input?.action === 'quote-call' || input?.action === 'submit-call') return await relayContractCall(input, project, chainId)
    if (input?.action === 'status') {
      const hash = input.hash
      if (!hexOfSize(hash, 32)) {
        throw new PaymentError(400, 'Provide a valid transaction hash.')
      }
      try {
        const receipt = await client.getTransactionReceipt({ hash })
        const billing = project ? await (async () => {
          const finalized = await client.getBlockNumber({ cacheTime: 0 }) > receipt.blockNumber
          return projectTransactionBilling(project, hash, finalized ? receipt.gasUsed * receipt.effectiveGasPrice : undefined)
        })().catch(() => ({ status: 'unavailable' })) : undefined
        return Response.json({
          hash, status: receipt.status === 'success' ? 'confirmed' : 'reverted',
          blockNumber: receipt.blockNumber.toString(),
          networkGas: { asset: 'BTC', paidBy: receipt.from, amountWei: (receipt.gasUsed * receipt.effectiveGasPrice).toString() },
          billing, serviceFee: sponsoredCallSettlement(receipt, chainId),
        })
      } catch (error) {
        if (error instanceof Error && error.name === 'TransactionReceiptNotFoundError') {
          // Resending identical signed bytes keeps the same hash and nonce.
          // Only the project that reserved the call can trigger recovery.
          const [raw, deadline] = project ? await Promise.all([
            pendingProjectBroadcast(project, hash, chainId).catch(() => undefined),
            projectBroadcastDeadline(project, hash, chainId).catch(() => undefined),
          ]) : []
          if (raw && (!deadline || deadline > Math.floor(Date.now() / 1000))) {
            await client.sendRawTransaction({ serializedTransaction: raw }).catch(() => undefined)
          }
          return Response.json({ hash, status: 'unconfirmed',
            broadcastRetry: deadline ? { expires: deadline, state: deadline > Math.floor(Date.now() / 1000) ? 'available' : 'expired' } : undefined })
        }
        throw error
      }
    }
    if (input?.action !== 'quote' && input?.action !== 'submit') {
      throw new PaymentError(400, 'Choose quote, submit, or status.')
    }
    return relayRequest(new Request(request.url, {
      method: 'POST', body: JSON.stringify({ ...input, action: input.action === 'quote' ? 'prepare-defi' : 'send-defi' }),
    }), project, testnet)
  } catch (error) {
    return paymentError(error)
  }
}
