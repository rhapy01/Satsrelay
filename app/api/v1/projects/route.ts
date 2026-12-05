import { authenticateConsole, checkConsoleOrigin } from '@/lib/project-console-auth'
import { creditProjectDeposit, projectOverview, projectPolicy, reconcileProjectCharge, saveProjectPolicy } from '@/lib/project-sponsorship'
import { hexOfSize, PaymentError, paymentError, readPaymentBody } from '@/lib/payments'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    return Response.json(await projectOverview(await authenticateConsole(request)), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return paymentError(error)
  }
}

export async function PATCH(request: Request) {
  try {
    checkConsoleOrigin(request)
    const digest = await authenticateConsole(request)
    await saveProjectPolicy(digest, await readPaymentBody(request))
    return Response.json(await projectOverview(digest), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return paymentError(error)
  }
}

export async function POST(request: Request) {
  try {
    checkConsoleOrigin(request)
    const digest = await authenticateConsole(request)
    const project = await projectPolicy(digest)
    if (!project) throw new PaymentError(403, 'This key has no sponsorship project.')
    const input = await readPaymentBody(request) as Record<string, unknown> | null
    if (!input || !hexOfSize(input.hash, 32)) throw new PaymentError(400, 'Enter a valid Mezo transaction hash.')
    if (input.action === 'credit') await creditProjectDeposit(project, input.hash)
    else if (input.action === 'reconcile') await reconcileProjectCharge(project, input.hash, input.chainId === 31611)
    else throw new PaymentError(400, 'Choose credit or reconcile.')
    return Response.json(await projectOverview(digest), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return paymentError(error)
  }
}
