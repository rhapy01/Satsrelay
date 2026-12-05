import { tokenPaymaster, verifyPaymasterProject } from '@/lib/erc4337-token-paymaster'
import { authenticateProject } from '@/lib/project-auth'
import { keccak256 } from 'viem'
import { paymentClient, testnetPaymentClient, paymentError, readPaymentBody } from '@/lib/payments'

export const dynamic = 'force-dynamic'

const entryPoint = '0x0000000071727de22e5e9d8baf0edac6f37da032'
const entryPointRuntime = '0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58'

const methods: Record<string, 'bundler' | 'paymaster'> = {
  eth_supportedEntryPoints: 'bundler',
  eth_estimateUserOperationGas: 'bundler',
  eth_sendUserOperation: 'bundler',
  eth_getUserOperationByHash: 'bundler',
  eth_getUserOperationReceipt: 'bundler',
  pm_getPaymasterStubData: 'paymaster',
  pm_getPaymasterData: 'paymaster',
}

export async function POST(request: Request, { params }: { params: Promise<{ chainId: string }> }) {
  let project: string
  try {
    project = await authenticateProject(request)
  } catch (error) {
    return paymentError(error)
  }

  const { chainId } = await params
  let input: Record<string, unknown> | null
  try {
    input = await readPaymentBody(request) as Record<string, unknown> | null
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON request.' } })
  }
  const id = typeof input?.id === 'string' || typeof input?.id === 'number' ? input.id : null
  const fail = (code: number, message: string) => Response.json({ jsonrpc: '2.0', id, error: { code, message } })
  if (chainId !== '31611' && chainId !== '31612') return fail(-32602, 'Choose a Mezo network.')
  if (input?.jsonrpc !== '2.0' || typeof input.method !== 'string' || id === null ||
      (input.params !== undefined && !Array.isArray(input.params))) return fail(-32600, 'Invalid JSON-RPC request.')
  if (!Object.hasOwn(methods, input.method)) return fail(-32601, 'Method not found.')

  const kind = methods[input.method]
  const eligible = (process.env.SATSRELAY_ERC4337_PROJECT_HASHES ?? '').split(',').map(hash => hash.trim())
  if (!eligible.includes(project)) return fail(-32000, 'ERC-4337 is unavailable for this project.')
  const network = chainId === '31611' ? 'TESTNET' : 'MAINNET'
  const prefix = `SATSRELAY_${network}`
  // Each project uses its own funded upstream policy and credentials.
  const configured = process.env[`${prefix}_${kind.toUpperCase()}_RPC_URL_${project.toUpperCase()}`]
  const tokenPaymasterAddress = process.env[`${prefix}_TOKEN_PAYMASTER`]?.trim()
  const localPaymaster = kind === 'paymaster' && tokenPaymasterAddress
  if (!configured && !localPaymaster) return fail(-32000, 'This ERC-4337 service is unavailable on the selected network.')
  if (kind === 'paymaster' && input.params?.[2] !== `0x${Number(chainId).toString(16)}`) {
    return fail(-32602, 'The paymaster request chain must match the endpoint.')
  }

  const paramsList = input.params ?? []
  if (input.method === 'eth_estimateUserOperationGas' || input.method === 'eth_sendUserOperation' || kind === 'paymaster') {
    if (typeof paramsList[1] !== 'string' || paramsList[1].toLowerCase() !== entryPoint) {
      return fail(-32602, 'Use the configured EntryPoint for this network.')
    }
  }
  if (input.method === 'eth_sendUserOperation' && tokenPaymasterAddress &&
      !verifyPaymasterProject(paramsList[0], tokenPaymasterAddress, project)) {
    return fail(-32602, 'The operation must use a quote issued to this project.')
  }
  if (kind === 'paymaster' && paramsList.length > 4) return fail(-32602, 'Invalid paymaster parameters.')

  try {
    if (localPaymaster) {
      const result = await tokenPaymaster(Number(chainId) as 31611 | 31612, project, input.method === 'pm_getPaymasterStubData', paramsList[0])
      return Response.json({ jsonrpc: '2.0', id, result })
    }
    if (!configured) return fail(-32000, 'The ERC-4337 upstream is unavailable.')
    const url = new URL(configured)
    if (url.protocol !== 'https:') return fail(-32000, 'Invalid upstream configuration.')
    if (input.method === 'eth_supportedEntryPoints') {
      const client = chainId === '31611' ? testnetPaymentClient : paymentClient
      const [rpcChainId, runtime] = await Promise.all([client.getChainId(), client.getCode({ address: entryPoint })])
      if (rpcChainId !== Number(chainId) || !runtime || keccak256(runtime) !== entryPointRuntime) {
        return fail(-32000, 'The EntryPoint could not be verified on this network.')
      }
    }
    const upstream = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Upstream policy is selected by credentials. Caller context cannot override it.
      body: JSON.stringify({ jsonrpc: '2.0', id, method: input.method, params: kind === 'paymaster' ? [...paramsList.slice(0, 3), {}] : paramsList }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      cache: 'no-store',
    })
    const body = await readPaymentBody(upstream, 262_144) as Record<string, unknown>
    if (body?.jsonrpc !== '2.0' || body.id !== id || !(Object.hasOwn(body, 'result') || Object.hasOwn(body, 'error'))) {
      return fail(-32000, 'Invalid upstream response.')
    }
    if (input.method === 'eth_supportedEntryPoints' && Object.hasOwn(body, 'result')) {
      if (!Array.isArray(body.result) || !body.result.some((address: unknown) =>
        typeof address === 'string' && address.toLowerCase() === entryPoint)) {
        return fail(-32000, 'The bundler does not advertise the configured EntryPoint.')
      }
      return Response.json({ jsonrpc: '2.0', id, result: [entryPoint] })
    }
    if (Object.hasOwn(body, 'error')) {
      const error = body.error as { code?: unknown } | null
      const code = typeof error?.code === 'number' && Number.isInteger(error.code) &&
        (error.code === -32602 || (error.code >= -32510 && error.code <= -32500)) ? error.code : -32000
      return fail(code, 'The upstream rejected the ERC-4337 request.')
    }
    const result = body.result
    if (input.method === 'eth_sendUserOperation' && (typeof result !== 'string' || !/^0x[0-9a-f]{64}$/i.test(result))) {
      return fail(-32000, 'Invalid upstream operation hash.')
    }
    if (input.method === 'eth_estimateUserOperationGas' &&
        (!result || typeof result !== 'object' || Array.isArray(result))) {
      return fail(-32000, 'Invalid upstream gas estimate.')
    }
    return Response.json({ jsonrpc: '2.0', id, result })
  } catch (error) {
    if (localPaymaster && error instanceof TypeError) return fail(-32602, error.message)
    return fail(-32000, localPaymaster ? 'The token paymaster is unavailable.' : 'The ERC-4337 upstream is unavailable.')
  }
}
