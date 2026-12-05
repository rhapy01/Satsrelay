import { buildSponsoredTransaction } from '@/lib/build-sponsored-transaction'
import { paymentError, readPaymentBody } from '@/lib/payments'

export async function POST(request: Request) {
  try {
    const tx = await buildSponsoredTransaction(await readPaymentBody(request) as Record<string, unknown> | null)
    return Response.json({ ...tx, value: tx.value.toString(), gas: tx.gas.toString() })
  } catch (error) {
    return paymentError(error)
  }
}
