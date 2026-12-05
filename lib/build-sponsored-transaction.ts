import { encodeFunctionData, recoverTypedDataAddress, zeroAddress, type Address, type Hex, type SignedAuthorization } from 'viem'
import { recoverAuthorizationAddress } from 'viem/utils'
import { hexOfSize, parseAddress, parsePayment, paymentAbi, paymentChain, paymentClient, paymentDelegation, PaymentError, paymentGateway, paymentTypedData } from '@/lib/payments'

export async function buildSponsoredTransaction(input: Record<string, unknown> | null) {
  const payment = parsePayment(input?.payment)
  const now = Math.floor(Date.now() / 1000)
  if (Number(payment.deadline) <= now || Number(payment.deadline) > now + 300) throw new PaymentError(400, 'The payment deadline must be within five minutes.')
  if (!hexOfSize(input?.signature, 65)) throw new PaymentError(400, 'Provide a 65-byte payment signature.')
  const gateway = await paymentGateway()
  const typedData = paymentTypedData(gateway, payment)
  const signature = input.signature
  const signer = await recoverTypedDataAddress({ ...typedData, signature }).catch(() => zeroAddress)
  if (signer !== payment.payer) throw new PaymentError(400, 'The payment signature does not match the payer.')

  const data = encodeFunctionData({ abi: paymentAbi, functionName: 'pay', args: [typedData.message, signature] })
  return estimateSponsoredTransaction(payment.payer, payment.sponsor, gateway, data, input.authorization)
}

export async function estimateSponsoredTransaction(payer: Address, sponsor: Address, gateway: Address, data: Hex, submittedAuthorization: unknown, gasLimit = 250_000n) {
  const required = await paymentDelegation(payer, gateway)
  let authorization: SignedAuthorization | undefined
  if (required) {
    const submitted = submittedAuthorization as Record<string, unknown> | undefined
    const address = parseAddress(submitted?.address)
    if (!submitted || address !== required.address || submitted.chainId !== required.chainId || submitted.nonce !== required.nonce ||
        (submitted.yParity !== 0 && submitted.yParity !== 1) || !hexOfSize(submitted.r, 32) || !hexOfSize(submitted.s, 32)) {
      throw new PaymentError(409, 'The payer must sign the current chain-specific delegation authorization.')
    }
    authorization = { ...required, yParity: submitted.yParity, r: submitted.r, s: submitted.s }
    const authority = await recoverAuthorizationAddress({ authorization }).catch(() => zeroAddress)
    if (authority !== payer) throw new PaymentError(400, 'The delegation signature does not match the payer.')
  }

  const envelope = authorization ? { authorizationList: [authorization] } : {}
  const gas = await paymentClient.estimateGas({
    account: sponsor,
    to: gateway,
    data,
    ...envelope,
  }).catch((error: unknown) => {
    if (error instanceof Error && /revert|insufficient funds/i.test(error.message)) {
      throw new PaymentError(422, 'Payment simulation failed. Check the token balance, sponsor BTC balance, delegation and payment ID.')
    }
    throw error
  })
  if (gas > gasLimit) throw new PaymentError(422, 'Estimated gas exceeds the sponsored payment limit.')
  return {
    chainId: paymentChain.id,
    from: sponsor,
    to: gateway,
    data,
    value: 0n,
    gas: (gas * 12n + 9n) / 10n,
    ...envelope,
  }
}

