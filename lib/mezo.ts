import { defineChain } from 'viem'

export const TESTNET_TOKENS = {
  MEZO: '0x7B7c000000000000000000000000000000000001' as const,
  MUSD: '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503' as const,
}

export const MAINNET_TOKENS = {
  MEZO: '0x7B7c000000000000000000000000000000000001' as const,
  MUSD: '0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186' as const,
}

export const mezoTestnet = defineChain({
  id: 31611,
  name: 'Mezo Testnet',
  nativeCurrency: { name: 'Bitcoin', symbol: 'BTC', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.test.mezo.org'] } },
  blockExplorers: { default: { name: 'Mezo Explorer', url: 'https://explorer.test.mezo.org' } },
  testnet: true,
})

export const mezoMainnet = defineChain({
  id: 31612,
  name: 'Mezo Mainnet',
  nativeCurrency: { name: 'Bitcoin', symbol: 'BTC', decimals: 18 },
  rpcUrls: { default: { http: ['https://mezo-mainnet.boar.network'] } },
  blockExplorers: { default: { name: 'Mezo Explorer', url: 'https://explorer.mezo.org' } },
})

export const mezoNetworks = {
  31611: { chain: mezoTestnet, tokens: TESTNET_TOKENS, label: 'Testnet' },
  31612: { chain: mezoMainnet, tokens: MAINNET_TOKENS, label: 'Mainnet' },
} as const

export type MezoChainId = keyof typeof mezoNetworks

export function isMezoChainId(chainId: number): chainId is MezoChainId {
  return chainId === 31611 || chainId === 31612
}

export const transferTypes = {
  Transfer: [
    { name: 'token', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'fee', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export const delegateAbi = [
  { type: 'function', name: 'nonce', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'execute', stateMutability: 'nonpayable', inputs: [
    { name: 'owner', type: 'address' }, { name: 'token', type: 'address' }, { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' }, { name: 'fee', type: 'uint256' },
    { name: 'deadline', type: 'uint256' }, { name: 'signature', type: 'bytes' }, { name: 'permitDeadline', type: 'uint256' },
    { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' },
  ], outputs: [] },
] as const
