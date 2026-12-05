import { closeConsoleSession, openConsoleSession } from '@/lib/project-console-auth'
import { paymentError, readPaymentBody } from '@/lib/payments'

export async function POST(request: Request) {
  try { return await openConsoleSession(request, await readPaymentBody(request)) }
  catch (error) { return paymentError(error) }
}

export async function DELETE(request: Request) {
  try { return await closeConsoleSession(request) }
  catch (error) { return paymentError(error) }
}
