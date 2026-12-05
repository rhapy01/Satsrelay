export function relayPrivateKey(chainId: 31611 | 31612) {
  const network = chainId === 31611 ? 'TESTNET' : 'MAINNET'
  const key = (process.env[`SATSRELAY_${network}_RELAY_PRIVATE_KEY`] || process.env.ALL_PRIVATE_KEYS)
    ?.trim().replace(/^0x/i, '')
  return key && /^[\da-f]{64}$/i.test(key) ? key.toLowerCase() : undefined
}

export function relayQuoteSecret(fallback: string) {
  return process.env.SATSRELAY_RELAY_QUOTE_SECRET?.trim() || fallback
}
