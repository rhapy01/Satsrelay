import { relayPrivateKey, relayQuoteSecret } from '@/lib/relay-credentials'
import { canSponsor, debitProject, existingProjectTransaction, projectAllowsAction, projectFee, projectGasCharge, projectPoliciesActive, recordProjectActivity, verifyProjectFee, withSponsorBroadcastLock, type Project } from '@/lib/project-sponsorship'
import { permitVaultAddress, vaultForwardData, vaultPermitData } from '@/lib/permit-vault'
import { isPermitSwapOrder, permitSwapAddress, swapPermitData, usesTestnetMezoGateway } from '@/lib/permit-swap'
import { createWalletClient, http, keccak256, type Chain } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { checkFeeCoverage, feeQuotes, parseFeeQuote, transferQuoteGas } from '@/lib/aurove-fees'
import { makeDefiAction, prepareDefi, prepareProjectDefi, signedDefiAction } from '@/lib/defi-actions'
import { buildSponsoredTransaction } from '@/lib/build-sponsored-transaction'
import { auroveTokens, feeTokens, parseOrder, paymentChain, paymentClient, testnetPaymentClient, paymentDelegation, paymentError, PaymentError, paymentGateway, parseAddress, paymentTypedData, readPaymentBody } from '@/lib/payments'



const recent: { payer: string; time: number }[] = []
let sponsorBusy = false

function sponsorSettings(chainId: 31611 | 31612 = 31612) {
  const key = relayPrivateKey(chainId)
  const gasBudget = process.env.AUROVE_MAX_GAS_COST_WEI ?? '500000000000'
  if (!key || !/^[\da-f]{64}$/i.test(key) || !/^[1-9]\d{0,17}$/.test(gasBudget)) {
    throw new PaymentError(503, 'The SatsRelay BTC sponsor is not configured.')
  }
  return { sponsor: privateKeyToAccount(`0x${key}`), maxCost: BigInt(gasBudget), key: relayQuoteSecret(key) }
}

export async function GET() {
  try {
    const { sponsor, key } = sponsorSettings()
    const gateway = await paymentGateway()
    const [balance, quotes] = await Promise.all([paymentClient.getBalance({ address: sponsor.address }), paymentClient.estimateFeesPerGas().then(({ maxFeePerGas }) => feeQuotes(key, transferQuoteGas * maxFeePerGas))])
    return Response.json({ ready: balance > 0n, gateway, tokens: auroveTokens, feeTokens, quotes })
  } catch (error) {
    if (!(error instanceof PaymentError)) console.error('[SatsRelay] Sponsor could not complete the request', error instanceof Error ? { name: error.name, message: 'shortMessage' in error ? error.shortMessage : undefined, cause: error.cause instanceof Error && 'shortMessage' in error.cause ? error.cause.shortMessage : undefined } : 'UnknownError')
    return paymentError(error)
  }
}

export async function relayRequest(request: Request, project?: Project, testnet = false) {
  try {
    const input = await readPaymentBody(request) as Record<string, unknown> | null
    const { sponsor, maxCost, key } = sponsorSettings(testnet ? 31611 : 31612)
    const client = testnet ? testnetPaymentClient : paymentClient
    const chain: Chain = client.chain
    const proofKey = testnet ? 'testnet:' + key : key
    if (testnet && !project) throw new PaymentError(400, 'Testnet actions require a project key.')
    if (input?.action === 'prepare-defi') {
      const permitSwap = isPermitSwapOrder(input.order)
      const userGateway = () => permitSwap ? permitSwapAddress() : permitVaultAddress()
      const kind = (input.order as Record<string, unknown> | undefined)?.kind
      const quoteProject = async () => {
        const testnetProjectQuote = testnet && input.userPays !== true
        const mainnetProjectQuote = projectPoliciesActive && input.userPays === false
        if (!project || (!testnetProjectQuote && !mainnetProjectQuote) || !await canSponsor(project, kind, 1n, chain.id) ||
            !(permitSwap ? (testnet ? (usesTestnetMezoGateway(input.order) || process.env.PROJECT_PERMIT_SWAP_TESTNET) : process.env.PROJECT_PERMIT_SWAP_MAINNET) : (testnet || process.env.PROJECT_PERMIT_VAULT_MAINNET))) return
        const gateway = await (permitSwap ? permitSwapAddress(true, testnet, usesTestnetMezoGateway(input.order)) : permitVaultAddress(true, testnet))
        const quote = await prepareProjectDefi(input.order, { gateway, sponsor: sponsor.address, testnet }, projectFee(proofKey, project, input.order))
        if (quote && await canSponsor(project, kind, projectGasCharge(quote.cost * 12n / 10n), chain.id)) return { quote, gateway }
      }
      const payer = parseAddress((input.order as Record<string, unknown> | undefined)?.payer)
      if (!payer) throw new PaymentError(400, 'Connect a valid wallet.')
      const authorization = null
      const sponsored = await quoteProject()
      if (testnet && !sponsored) throw new PaymentError(409, 'Testnet sponsorship is unavailable for this swap.')
      const gateway = sponsored?.gateway ?? await userGateway()
      const { order, fee, expected, minimum } = sponsored?.quote ?? await prepareDefi(key, input.order, { gateway, sponsor: sponsor.address })
      const { typedData, data, message: action } = makeDefiAction(key, sponsor.address, gateway, input.order, fee, minimum, sponsored?.quote.fee, testnet)
      const message = Object.fromEntries(Object.entries(typedData.message).map(([field, value]) => [field, typeof value === 'bigint' ? value.toString() : value]))
      const [permissions, forwardRequest] = await Promise.all([permitSwap ? swapPermitData(action, gateway, testnet) : vaultPermitData(action, gateway, testnet), permitSwap ? null : vaultForwardData(action, data, testnet)])
      const permits = permissions.map((item) => ({
        ...item, message: { ...item.message, value: item.message.value.toString(), nonce: item.message.nonce.toString(), deadline: item.message.deadline.toString() },
      }))
      const forward = forwardRequest && { ...forwardRequest, message: Object.fromEntries(Object.entries(forwardRequest.message).map(([field, value]) => [field, typeof value === 'bigint' ? value.toString() : value])) }
      return Response.json({ typedData: { ...typedData, message }, data, authorization, permits, forward, quote: fee, expected, minimum, output: order.output })
    }
    if (input?.action === 'prepare') {
      const details = { ...input.order as Record<string, unknown>, sponsor: sponsor.address }
      const order = parseOrder(details)
      const fee = parseFeeQuote(key, input.quote, (input.order as Record<string, unknown>)?.token)
      const gateway = await paymentGateway()
      const { feeToken, feeAmount, deadline } = fee
      const payment = { ...order, feeToken, feeAmount, deadline }
      const typedData = paymentTypedData(gateway, payment)
      const authorization = await paymentDelegation(order.payer, gateway)
      return Response.json({ typedData: { ...typedData, message: payment }, authorization })
    }
    const defi = input?.action === 'send-defi'
    if (!defi && input?.action !== 'send') throw new PaymentError(400, 'Choose a supported relay action.')
    const details = input.payment as Record<string, unknown> | undefined
    const source = (input.order as Record<string, unknown> | undefined)?.source
    const wantsSponsorship = defi && (input.quote as Record<string, unknown> | undefined)?.mode === 'project'
    if (testnet && !wantsSponsorship) {
      throw new PaymentError(409, 'Request a new SatsRelay-sponsored quote.')
    }
    if (wantsSponsorship && !project) throw new PaymentError(401, 'Project sponsorship requires a project API key.')
    const funded = wantsSponsorship && project ? verifyProjectFee(proofKey, project, input.order, input.quote) : undefined
    const feeQuote = funded ? undefined : parseFeeQuote(key, input.quote, defi ? source : details?.token)
    const payment = defi ? undefined : { ...details, ...feeQuote, sponsor: sponsor.address }
    const payer = payment ? parseOrder(payment).payer : parseAddress((input.order as Record<string, unknown> | undefined)?.payer)
    if (!payer) throw new PaymentError(400, 'Connect a valid wallet.')
    if (sponsorBusy) throw new PaymentError(429, 'The SatsRelay sponsor is busy. Try again shortly.')
    sponsorBusy = true
    try {
      const now = Date.now()
      while (recent.length && now - recent[0].time >= 600_000) recent.shift()
      if (recent.length >= 30 || recent.filter((item) => item.payer === payer).length >= 5) {
        throw new PaymentError(429, 'SatsRelay sponsorship limit reached. Try again later.')
      }
      const action = defi ? await signedDefiAction(key, sponsor.address, input, funded, testnet) : undefined
      if (funded && project) {
        const hash = await existingProjectTransaction(project, input.order, chain.id)
        if (hash) return Response.json({ hash }, { status: 202 })
        if (!projectAllowsAction(project, (input.order as Record<string, unknown>).kind)) {
          throw new PaymentError(409, 'Project sponsorship is unavailable. Request a new quote.')
        }
      }
      const tx = action ? await (async () => {
        const gas = await client.estimateGas({ account: sponsor.address, to: action.gateway, data: action.data })
        if (gas > 900_000n) throw new PaymentError(422, 'Estimated gas exceeds the DeFi sponsorship limit.')
        return { to: action.gateway, data: action.data, gas: (gas * 12n + 9n) / 10n, authorizationList: undefined }
      })()
        : await buildSponsoredTransaction({ ...input, payment })
      const envelope = 'authorizationList' in tx ? { authorizationList: tx.authorizationList } : {}
      const [networkFees, balance, quotedGasPrice, simulation] = await Promise.all([
        client.estimateFeesPerGas(),
        client.getBalance({ address: sponsor.address }),
        action ? client.getGasPrice() : undefined,
        action ? client.simulateBlocks({ validation: false, blocks: [{ calls: [
          { account: sponsor.address, to: tx.to, data: tx.data, gas: tx.gas, ...envelope },
        ] }] }) : undefined,
      ])
      const simulated = simulation?.[0]?.calls[0]
      if (action && simulated?.status !== 'success') throw new PaymentError(422, 'The action could not be simulated. Get a fresh quote.')
      const fees = quotedGasPrice === undefined ? networkFees : {
        maxFeePerGas: quotedGasPrice,
        maxPriorityFeePerGas: networkFees.maxPriorityFeePerGas < quotedGasPrice ? networkFees.maxPriorityFeePerGas : quotedGasPrice,
      }
      const gasCost = tx.gas * fees.maxFeePerGas
      const billableCost = simulated ? simulated.gasUsed * fees.maxFeePerGas : gasCost
      const actionBudget = process.env.DEFI_MAX_GAS_COST_WEI ?? '1500000000000'
      const limit = defi && /^[1-9]\d{0,17}$/.test(actionBudget) ? BigInt(actionBudget) : maxCost
      if (gasCost > limit) throw new PaymentError(503, 'Network gas is above the SatsRelay sponsorship limit.')
      if (balance < gasCost) throw new PaymentError(503, 'The SatsRelay sponsor needs more BTC funding.')
      if (feeQuote) await checkFeeCoverage(feeQuote.symbol, BigInt(feeQuote.feeAmount), billableCost)
      const wallet = createWalletClient({ account: sponsor, chain, transport: http(testnet ? undefined : process.env.SATSPAY_MEZO_RPC_URL, { timeout: 8_000, retryCount: 0 }) })
      const transaction = { chain, to: tx.to, data: tx.data, gas: tx.gas, ...fees, ...envelope }
      return await withSponsorBroadcastLock(sponsor.address, async (holdLock) => {
        if (Number(funded?.expires ?? feeQuote?.deadline) <= Date.now() / 1000) {
          throw new PaymentError(409, 'The service fee quote expired. Review a fresh quote.')
        }
        if (funded && project) {
          const previous = await existingProjectTransaction(project, input.order, chain.id)
          if (previous) return Response.json({ hash: previous }, { status: 202 })
          const prepared = await wallet.prepareTransactionRequest(transaction)
          const serializedTransaction = await wallet.signTransaction(prepared)
          const hash = keccak256(serializedTransaction)
          await debitProject(project, input.order, projectGasCharge(gasCost), hash, funded.expires, chain.id, serializedTransaction)
          recent.push({ payer, time: now })
          try {
            await wallet.sendRawTransaction({ serializedTransaction })
          } catch {
            // A timeout can occur after the node has accepted the transaction.
            holdLock()
            console.error('[SatsRelay] Project broadcast requires reconciliation', project.id, hash)
          }
          return Response.json({ hash }, { status: 202 })
        }
        recent.push({ payer, time: now })
        try {
          const hash = await wallet.sendTransaction(transaction)
          if (project && defi && !funded) await recordProjectActivity(project, input.order, billableCost, hash, chain.id)
            .catch(() => console.error('[SatsRelay] Could not record project activity', project.id, hash))
          return Response.json({ hash }, { status: 202 })
        } catch (error) {
          holdLock()
          throw error
        }
      }, chain.id)
    } finally {
      sponsorBusy = false
    }
  } catch (error) {
    if (!(error instanceof PaymentError)) console.error('[SatsRelay] Sponsor could not complete the request', error instanceof Error ? { name: error.name, message: 'shortMessage' in error ? error.shortMessage : undefined, cause: error.cause instanceof Error && 'shortMessage' in error.cause ? error.cause.shortMessage : undefined } : 'UnknownError')
    return paymentError(error)
  }
}
