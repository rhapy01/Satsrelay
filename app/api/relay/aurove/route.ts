import { relayRequest } from '@/lib/aurove-relay'
export { GET } from '@/lib/aurove-relay'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  return relayRequest(request)
}
