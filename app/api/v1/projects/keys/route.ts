import { authenticateConsole, checkConsoleOrigin, consoleKeys, generateConsoleKey, revokeConsoleKey } from '@/lib/project-console-auth'
import { paymentError, readPaymentBody } from '@/lib/payments'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  try { return Response.json(await consoleKeys(await authenticateConsole(request)), { headers }) }
  catch (error) { return paymentError(error) }
}

export async function POST(request: Request) {
  try {
    checkConsoleOrigin(request)
    return Response.json(await generateConsoleKey(await authenticateConsole(request, { recent: true })), { status: 201, headers })
  } catch (error) { return paymentError(error) }
}

export async function DELETE(request: Request) {
  try {
    checkConsoleOrigin(request)
    const account = await authenticateConsole(request)
    const body = await readPaymentBody(request) as { id?: unknown } | null
    await revokeConsoleKey(account, body?.id)
    return Response.json({ revoked: true }, { headers })
  } catch (error) { return paymentError(error) }
}
