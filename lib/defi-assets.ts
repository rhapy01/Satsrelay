import { MAINNET_TOKENS } from '@/lib/mezo'

export const defiAssets = {
  BTC: { address: '0x7b7c000000000000000000000000000000000000', decimals: 18 },
  MEZO: { address: MAINNET_TOKENS.MEZO, decimals: 18 },
  MUSD: { address: MAINNET_TOKENS.MUSD, decimals: 18 },
  mUSDC: { address: '0x04671C72Aab5AC02A03c1098314b1BB6B560c197', decimals: 6 },
  mUSDT: { address: '0xeB5a5d39dE4Ea42C2Aa6A57EcA2894376683bB8E', decimals: 6 },
  lendingShares: { address: '0x06291b67e3d7660240ab44Afc9a708d82b976a8B', decimals: 18 },
  sMUSD: { address: '0xb4d498029af77680cd1ef828b967f010d06c51cc', decimals: 18 },
} as const

export const swapSymbols = ['BTC', 'MEZO', 'MUSD', 'mUSDC', 'mUSDT'] as const
export function swapOutputs(source: string) {
  return swapSymbols.filter((output) => output !== source &&
    (source === 'MEZO' ? output === 'MUSD' : output !== 'MEZO' || source === 'MUSD'))
}

export const defiKinds = ['swap', 'deposit', 'withdraw', 'lend', 'redeem-lending'] as const
export type DefiKind = typeof defiKinds[number]
export type DefiSymbol = keyof typeof defiAssets
export const vaultAssets = {
  deposit: { source: 'MUSD', output: 'sMUSD' },
  withdraw: { source: 'sMUSD', output: 'MUSD' },
  lend: { source: 'mUSDC', output: 'lendingShares' },
  'redeem-lending': { source: 'lendingShares', output: 'mUSDC' },
} as const

export function defiLabel(symbol: DefiSymbol) {
  return symbol === 'lendingShares' ? 'USDC vault shares' : symbol
}


export const testnetSwapAssets = {
  ...defiAssets,
  sMUSD: { address: '0x6f461c68B2c5492C0F5CCEc5a264d692aA7A8e16', decimals: 18 },
  MUSD: { address: '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503', decimals: 18 },
  mUSDC: { address: '0xe1a26db653708A2AD8F824E92Db9852410e33A59', decimals: 6 },
  mUSDT: { address: '0x629320719a6190bd145C277226fd45e7648F950A', decimals: 6 },
} as const
