import { parseSignature, toHex, type Address, type Hex } from 'viem'

type Authorization = { address: Address; chainId: number; nonce: number }

export async function signAuroveAuthorization(
  request: (args: { method: string; params: unknown[] }) => Promise<unknown>,
  authorization: Authorization,
) {
  let result: unknown
  try {
    result = await request({
      method: 'wallet_signAuthorization',
      params: [{ address: authorization.address, chainId: toHex(authorization.chainId), nonce: toHex(authorization.nonce) }],
    })
  } catch (error) {
    const code = Number((error as { code?: number | string })?.code)
    if (code === -32601 || code === 4200 || code === -32004) {
      throw new Error('This action requires a wallet that can authorize SatsRelay’s smart account contract. Your wallet did not provide that authorization.')
    }
    throw error
  }
  const signature = typeof result === 'string'
    ? parseSignature(result as Hex)
    : result as { r?: Hex; s?: Hex; yParity?: number | string; v?: number | string } | null
  const v = Number(signature?.v)
  const yParity = signature?.yParity == null ? (v >= 27 ? v - 27 : v) : Number(signature.yParity)
  if (!signature?.r || !signature.s || ![0, 1].includes(yParity)) {
    throw new Error('The wallet returned an invalid delegation signature.')
  }
  return { ...authorization, r: signature.r, s: signature.s, yParity }
}

