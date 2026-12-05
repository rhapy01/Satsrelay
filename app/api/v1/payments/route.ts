import { zeroAddress } from 'viem'
import { auroveTokens, parseOrder, paymentChain, paymentDelegation, paymentError, paymentGateway, paymentTypedData, readPaymentBody } from '@/lib/payments'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const gateway = await paymentGateway()
    return Response.json({ ready: true, chainId: paymentChain.id, gateway, tokens: auroveTokens, fee: '0' })
  } catch (error) {
    return paymentError(error)
  }
}

export async function POST(request: Request) {
  try {
    const order = parseOrder(await readPaymentBody(request))
    const gateway = await paymentGateway()
    const payment = { ...order, feeToken: zeroAddress, feeAmount: '0', deadline: String(Math.floor(Date.now() / 1000) + 300) }
    const { message, ...typedData } = paymentTypedData(gateway, payment)
    const authorization = await paymentDelegation(payment.payer, gateway)
    return Response.json({ typedData: { ...typedData, message: payment }, authorization })
  } catch (error) {
    return paymentError(error)
  }
}
