'use client'

import { GasPanel, ProductHeader } from '@/components/product-shell'

import useSWR from 'swr'
import { useRef, useState } from 'react'
import { formatUnits, getAddress, isAddress, parseAbi, parseEventLogs, parseUnits, toHex, type Address, type Hex } from 'viem'
import { useAccount, useConnect, useDisconnect, usePublicClient, useSwitchChain, useWalletClient } from 'wagmi'
import { isMezoChainId, mezoNetworks, transferTypes, type MezoChainId } from '@/lib/mezo'

import { signAuroveAuthorization } from '@/lib/sign-aurove-authorization'

const auroveSymbols = ['avBTCm', 'avMEZOm'] as const
const auroveReceiptAbi = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event PaymentSettled(bytes32 indexed id, address indexed payer, address indexed sponsor, address token, address recipient, uint256 amount)',
])

type FeeQuote = { symbol: string; amount: string; expires: number; proof: string }
type AuroveConfig = {
  ready: boolean
  gateway: Address
  feeTokens: Record<string, { address: Address; decimals: number }>
  quotes: Record<string, FeeQuote | undefined>
}

type AurovePreparation = {
  typedData: {
    domain: { name: string; version: string; chainId: number; verifyingContract: Address }
    types: Record<string, readonly { name: string; type: string }[]>
    primaryType: 'Payment'
    message: Record<string, string>
  }
  authorization: { address: Address; chainId: number; nonce: number } | null
}

async function auroveRequest<T>(body?: object): Promise<T> {
  const response = await fetch('/api/relay/aurove', body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'The SatsRelay sponsor is unavailable.')
  return result
}

type RelayConfig = {
  ready: boolean
  chainId?: number
  delegate?: `0x${string}`
  tokens?: Record<string, { address: `0x${string}`; decimals: number }>
  serviceFees?: Record<string, FeeQuote & { decimals: number }>
}
const fetcher = (url: string) => fetch(url).then(async (response) => {
  if (!response.ok) throw new Error('Could not load relay settings.')
  return response.json() as Promise<RelayConfig>
})
const balanceAbi = parseAbi(['function balanceOf(address owner) view returns (uint256)'])
const delegateNonceAbi = parseAbi(['function nonce(address owner) view returns (uint256)'])
const permitTokenAbi = parseAbi(['function name() view returns (string)', 'function nonces(address owner) view returns (uint256)'])
const permitTypes = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

function shortAddress(address?: string) {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : ''
}

export function TransferApp() {
  const { address, chainId, connector, isConnected } = useAccount()
  const { connect, connectAsync, connectors, isPending: isConnecting } = useConnect()
  const { disconnect, disconnectAsync } = useDisconnect()
  const { switchChainAsync } = useSwitchChain()
  const { data: walletClient } = useWalletClient()
  const [selectedChainId, setSelectedChainId] = useState<MezoChainId>(31611)
  const [mainnetAcknowledged, setMainnetAcknowledged] = useState(false)
  const selectedNetwork = mezoNetworks[selectedChainId]
  const publicClient = usePublicClient({ chainId: selectedChainId })
  const { data: config, error: configError, isLoading: configLoading, mutate: refreshLegacy } = useSWR<RelayConfig>(`/api/relay?chainId=${selectedChainId}`, fetcher, { refreshInterval: 15_000 })
  const [tokenName, setTokenName] = useState('MEZO')
  const pendingAurove = useRef<{ key: string; id: Hex } | null>(null)
  const [amount, setAmount] = useState('')
  const [recipient, setRecipient] = useState('')
  const [status, setStatus] = useState('')
  const [transaction, setTransaction] = useState('')
  const [transferState, setTransferState] = useState<'idle' | 'pending' | 'success' | 'error'>('idle')
  const [isSending, setIsSending] = useState(false)
  const [needsWalletReconnect, setNeedsWalletReconnect] = useState(false)

  const mainnet = selectedChainId === 31612
  const sendsAurove = auroveSymbols.some((symbol) => symbol === tokenName)
  const { data: auroveConfig, error: auroveError, isLoading: auroveLoading, mutate: refreshGateway } = useSWR<AuroveConfig>(
    mainnet && address ? '/api/relay/aurove' : null, () => auroveRequest<AuroveConfig>(), { refreshInterval: 15_000 },
  )
  const selectedFee = config?.serviceFees?.[tokenName]
  const legacyToken = config?.tokens?.[tokenName]
  const gatewayToken = auroveConfig?.feeTokens[tokenName]
  const transferToken = legacyToken ?? gatewayToken
  const decimals = transferToken?.decimals ?? 18
  const inputAmount = amount.trim()
  const validAmount = inputAmount.length <= 80 && /^\d+(\.\d+)?$/.test(inputAmount) && (inputAmount.split('.')[1]?.length ?? 0) <= decimals
  const amountUnits = validAmount ? parseUnits(inputAmount, decimals) : 0n

  // Keep the existing permit flow when its fee is affordable. Gateway fees are
  // considered when sending Aurove tokens or when the original fee cannot be paid.
  const feeCandidates = [
    ...(config?.ready && selectedFee && selectedFee.expires > Date.now() / 1000 && legacyToken
      ? [{ symbol: tokenName, amount: selectedFee.amount, source: legacyToken.address, asset: legacyToken, quote: undefined }]
      : []),
    ...([...new Set(['MEZO', 'MUSD', tokenName])].flatMap((symbol) => {
      const quote = auroveConfig?.quotes[symbol]
      const asset = auroveConfig?.feeTokens[symbol]
      return auroveConfig?.ready && quote && asset && gatewayToken
        ? [{ symbol, amount: quote.amount, source: gatewayToken.address, asset, quote }]
        : []
    })),
  ]
  const balanceAddresses = [...new Set(feeCandidates.flatMap(({ source, asset }) => [source, asset.address]).map((token) => getAddress(token)))].sort()
  const { data: balances, isLoading: balancesLoading, mutate: refreshBalances } = useSWR(
    mainnet && address && publicClient && balanceAddresses.length ? [selectedChainId, address, ...balanceAddresses] : null,
    async () => {
      if (!publicClient || !address) return {}
      const results = await Promise.allSettled(balanceAddresses.map(async (token) => [
        token, await publicClient.readContract({ address: token, abi: balanceAbi, functionName: 'balanceOf', args: [address] }),
      ] as const))
      return Object.fromEntries(results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []))
    },
    { refreshInterval: 15_000 },
  )
  const chosenFee = mainnet ? feeCandidates.find((candidate) => {
    const source = getAddress(candidate.source)
    const feeAsset = getAddress(candidate.asset.address)
    const feeUnits = BigInt(candidate.amount)
    return (!candidate.quote || candidate.quote.expires > Date.now() / 1000) &&
      (balances?.[source] ?? -1n) >= amountUnits + (source === feeAsset ? feeUnits : 0n) &&
      (balances?.[feeAsset] ?? -1n) >= feeUnits
  }) : undefined
  const feeSymbol = chosenFee?.symbol ?? tokenName
  const feeQuote = chosenFee?.quote
  const usesGateway = !!feeQuote
  const ready = mainnet ? !!chosenFee : config?.ready && selectedFee && selectedFee.expires > Date.now() / 1000
  const token = usesGateway ? gatewayToken : legacyToken
  const fee = BigInt((mainnet ? chosenFee?.amount : selectedFee?.amount) ?? '0')
  const feeDecimals = mainnet ? chosenFee?.asset.decimals : selectedFee?.decimals
  const checkingFee = mainnet && (balancesLoading || (!chosenFee && auroveLoading) || (!sendsAurove && configLoading))
  const missingBalance = balanceAddresses.some((token) => balances?.[token] == null)

  async function reconnectWallet() {
    const connector = connectors[0]
    if (!connector) {
      setStatus('No wallet connector is available. Reload the page and try again.')
      return
    }
    setIsSending(true)
    try {
      await disconnectAsync()
      await connectAsync({ connector, chainId: selectedChainId })
      setNeedsWalletReconnect(false)
      setTransferState('idle')
      setStatus('Wallet reconnected. Review and send again to retry the transfer.')
    } catch (error) {
      setStatus(error instanceof Error ? `Wallet reconnect failed: ${error.message}` : 'Wallet reconnect failed. Try connecting again.')
    } finally {
      setIsSending(false)
    }
  }

  async function submitTransfer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSending) return
    setStatus('')
    setTransaction('')
    setNeedsWalletReconnect(false)
    setTransferState('idle')
    if (!address) {
      setStatus('Connect a wallet to continue.')
      return
    }
    if (!ready || !token) {
      setStatus(configError ? 'Could not load relay settings. Refresh and try again.' : `The Mezo ${selectedNetwork.label} relay is still loading or unavailable.`)
      return
    }
    if (!publicClient) {
      setStatus(`The Mezo ${selectedNetwork.label} network client is unavailable. Refresh and try again.`)
      return
    }
    if (selectedChainId === 31612 && !mainnetAcknowledged) {
      setStatus('Confirm the Mainnet real-value notice before sending.')
      return
    }
    if (chainId !== selectedChainId) {
      try {
        await switchChainAsync({ chainId: selectedChainId })
        setStatus(`Wallet switched to Mezo ${selectedNetwork.label}. Review the details and send again.`)
      } catch { setStatus(`Switch your wallet to Mezo ${selectedNetwork.label} to continue.`) }
      setTransferState('error')
      return
    }
    if (!walletClient) {
      setStatus('Wallet connection is still loading. Wait a moment, then try again.')
      setTransferState('error')
      return
    }
    if (!isAddress(recipient)) { setStatus('Enter a valid recipient address.'); return }
    if (getAddress(recipient) === getAddress(address)) { setStatus('Recipient must be different from the connected wallet.'); return }
    if (!validAmount || amountUnits <= 0n) { setStatus('Enter a valid amount greater than zero.'); return }
    const parsedAmount = amountUnits

    setIsSending(true)
    try {
      const transferBalance = await publicClient.readContract({ address: token.address, abi: balanceAbi, functionName: 'balanceOf', args: [address] })
      const sameFeeAsset = !usesGateway || chosenFee?.asset.address.toLowerCase() === token.address.toLowerCase()
      if (transferBalance < parsedAmount + (sameFeeAsset ? fee : 0n)) throw new Error(`Insufficient ${tokenName} balance for this transfer.`)
      if (usesGateway && auroveConfig) {
        const feeAsset = auroveConfig.feeTokens[feeSymbol]
        if (!feeAsset || !feeQuote || feeQuote.expires <= Date.now() / 1000) {
          throw new Error('The service fee quote expired. Review the refreshed fee and try again.')
        }
        if (!sameFeeAsset) {
          const feeBalance = await publicClient.readContract({ address: feeAsset.address, abi: balanceAbi, functionName: 'balanceOf', args: [address] })
          if (feeBalance < fee) throw new Error(`Your ${feeSymbol} balance changed. Review the refreshed fee and try again.`)
        }
        const details = { payer: address, recipient: getAddress(recipient), token: tokenName, amount: parsedAmount.toString() }
        const key = JSON.stringify(details)
        if (pendingAurove.current?.key !== key) {
          pendingAurove.current = { key, id: toHex(crypto.getRandomValues(new Uint8Array(32))) }
        }
        const order = { ...details, id: pendingAurove.current.id }
        const { typedData, authorization } = await auroveRequest<AurovePreparation>({ action: 'prepare', order, quote: feeQuote })
        if (typedData.domain.chainId !== selectedChainId || typedData.domain.verifyingContract !== auroveConfig.gateway ||
            typedData.message.payer.toLowerCase() !== address.toLowerCase() ||
            typedData.message.recipient !== order.recipient || typedData.message.token.toLowerCase() !== token.address.toLowerCase() ||
            typedData.message.id !== order.id || typedData.message.amount !== order.amount ||
            typedData.message.feeToken.toLowerCase() !== feeAsset.address.toLowerCase() ||
            typedData.message.feeAmount !== feeQuote.amount || typedData.message.deadline !== String(feeQuote.expires) ||
            (authorization && (authorization.address !== auroveConfig.gateway || authorization.chainId !== selectedChainId))) {
          throw new Error('The sponsor returned payment details that did not match the transfer.')
        }
        const provider = authorization ? await connector?.getProvider() as { request: Parameters<typeof signAuroveAuthorization>[0] } | undefined : undefined
        if (authorization && !provider) throw new Error('Reconnect a wallet that supports EIP-7702 authorization signing.')
        const signedAuthorization = authorization && provider
          ? await signAuroveAuthorization((args) => provider.request(args), authorization)
          : undefined
        const signature = await walletClient.signTypedData({ ...typedData, account: address })
        const { hash } = await auroveRequest<{ hash: Hex }>({
          action: 'send', payment: order, quote: feeQuote, signature, authorization: signedAuthorization,
        })
        if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('The sponsor returned an invalid transaction hash.')
        setTransaction(`${selectedNetwork.chain.blockExplorers.default.url}/tx/${hash}`)
        setTransferState('pending')
        setStatus('SatsRelay submitted the transfer. Waiting for confirmation…')
        const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 })
        const settled = parseEventLogs({ abi: auroveReceiptAbi, eventName: 'PaymentSettled', logs: receipt.logs }).some(({ address: contract, args }) =>
          contract.toLowerCase() === auroveConfig.gateway.toLowerCase() && args.id === order.id,
        )
        const delivered = receipt.status === 'success' && settled && parseEventLogs({ abi: auroveReceiptAbi, eventName: 'Transfer', logs: receipt.logs }).some(({ address: contract, args }) =>
          contract.toLowerCase() === token.address.toLowerCase() && args.from.toLowerCase() === address.toLowerCase() &&
          args.to === order.recipient && args.value === parsedAmount,
        )
        if (!delivered) throw new Error('The transaction receipt did not confirm delivery. Check Mezo Explorer before trying again.')
        setTransferState('success')
        pendingAurove.current = null
        setStatus(`${tokenName} transfer confirmed. SatsRelay paid the BTC gas.`)
        return
      }
      if (!config?.delegate || !selectedFee) throw new Error('The relay is unavailable.')
      const accountNonce = await publicClient.readContract({ address: config.delegate, abi: delegateNonceAbi, functionName: 'nonce', args: [address] })
      if (selectedFee.expires <= Date.now() / 1000) throw new Error('The service fee quote expired. Review a fresh quote.')
      const deadline = BigInt(selectedFee.expires)
      const transferSignature = await walletClient.signTypedData({
        account: address,
        domain: { name: 'Mezo Gasless Transfer', version: '1', chainId: selectedChainId, verifyingContract: config.delegate },
        types: transferTypes,
        primaryType: 'Transfer',
        message: { token: token.address, recipient: getAddress(recipient), amount: parsedAmount, fee, nonce: accountNonce, deadline },
      })
      const [permitNonce, permitTokenName] = await Promise.all([
        publicClient.readContract({ address: token.address, abi: permitTokenAbi, functionName: 'nonces', args: [address] }),
        publicClient.readContract({ address: token.address, abi: permitTokenAbi, functionName: 'name' }),
      ])
      const permitSignature = await walletClient.signTypedData({
        account: address,
        domain: { name: permitTokenName, version: '1', chainId: selectedChainId, verifyingContract: token.address },
        types: permitTypes,
        primaryType: 'Permit',
        message: { owner: address, spender: config.delegate, value: parsedAmount + fee, nonce: permitNonce, deadline },
      })
      const permit = {
        v: Number.parseInt(permitSignature.slice(-2), 16),
        r: permitSignature.slice(0, 66) as `0x${string}`,
        s: `0x${permitSignature.slice(66, 130)}` as `0x${string}`,
      }
      const response = await fetch('/api/relay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: selectedChainId, sender: address, token: token.address, recipient: getAddress(recipient), amount: parsedAmount.toString(),
          fee: fee.toString(), quote: selectedFee, nonce: accountNonce.toString(), deadline: deadline.toString(), signature: transferSignature,
          permitDeadline: deadline.toString(), permit,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Relay request was rejected.')
      if (typeof result.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result.hash)) throw new Error('The relayer returned an invalid transaction hash.')
      const explorerUrl = `${selectedNetwork.chain.blockExplorers.default.url}/tx/${result.hash}`
      setTransaction(explorerUrl)
      setTransferState('pending')
      setStatus(`Submitted to Mezo ${selectedNetwork.label}. Waiting for the network to confirm the transfer…`)
      const receipt = await publicClient.waitForTransactionReceipt({ hash: result.hash })
      if (receipt.status !== 'success') throw new Error('The transaction was included but reverted. The token transfer and service fee were not completed.')
      setTransferState('success')
      setStatus(`Transfer confirmed on Mezo ${selectedNetwork.label}.`)
    } catch (error) {
      setTransferState('error')
      const errorMessage = error instanceof Error ? error.message : 'The wallet or relayer rejected this request.'
      if (/4100|not been authorized by the user|not authorized by the user/i.test(errorMessage)) {
        setNeedsWalletReconnect(true)
        setStatus('Your wallet needs to reauthorize this account for signing. Reconnect it below, then retry the transfer.')
      } else {
        setStatus(errorMessage)
      }
    } finally {
      setIsSending(false)
      void refreshLegacy()
      if (mainnet) { void refreshBalances(); void refreshGateway() }
    }
  }

  return (
    <main className="app-shell finance-shell">
      <ProductHeader>
<label className={`network-select-wrap ${selectedChainId === 31612 ? 'network-mainnet' : ''}`}><span className="status-dot" /><select className="network-select" aria-label="Mezo network" disabled={isSending} value={selectedChainId} onChange={(event) => { const nextId = Number(event.target.value); if (isMezoChainId(nextId)) { setSelectedChainId(nextId); if (nextId !== 31612 && sendsAurove) setTokenName('MEZO'); setMainnetAcknowledged(false); setStatus(''); setTransaction(''); setTransferState('idle') } }}><option value={31611}>Mezo Testnet</option><option value={31612}>Mezo Mainnet · Live</option></select></label>
          {isConnected ? <button className="wallet-button connected" onClick={() => disconnect()}>{shortAddress(address)}<span className="wallet-dot" /></button> : <button className="wallet-button" onClick={() => connectors[0] && connect({ connector: connectors[0] })} disabled={isConnecting}>{isConnecting ? 'Connecting…' : 'Connect wallet'}</button>}
      </ProductHeader>
      <section className="product-heading">
        <h1>Send crypto</h1>
        <p>Move tokens on Mezo without holding BTC for gas.</p>
      </section>
      <section className="transfer-layout" aria-label="Gasless transfer">
        <form className={`transfer-card ${selectedChainId === 31612 ? 'transfer-card-mainnet' : ''}`} onSubmit={submitTransfer}>
          {selectedChainId === 31612 && <div className="mainnet-notice"><strong>Mezo Mainnet · Real assets</strong><span>This sends real tokens. Review the displayed service fee before sending. Mainnet transfers cannot be undone.</span><label><input type="checkbox" checked={mainnetAcknowledged} onChange={(event) => setMainnetAcknowledged(event.target.checked)} />I understand this is a real-value transaction.</label></div>}
          <div className="card-heading"><h2>New transfer</h2><span className="testnet-tag">{selectedNetwork.label}</span></div>
          <label className="field-label" htmlFor="recipient">Recipient address</label>
          <input id="recipient" className="text-input" type="text" inputMode="text" autoComplete="off" placeholder="0x…" value={recipient} readOnly={isSending} onChange={(event) => setRecipient(event.target.value)} required aria-describedby="recipient-hint" />
          <span id="recipient-hint" className="field-hint">The destination wallet on Mezo {selectedNetwork.label}</span>

          <div className="field-label amount-label"><label htmlFor="amount">You send</label><span>Asset</span></div>
          <div className="amount-row"><input id="amount" className="amount-input" type="number" inputMode="decimal" min="0" step="any" placeholder="0.00" value={amount} readOnly={isSending} onChange={(event) => setAmount(event.target.value)} required /><select className="token-select" aria-label="Token to send" disabled={isSending} value={tokenName} onChange={(event) => setTokenName(event.target.value)}><option value="MEZO">MEZO</option><option value="MUSD">MUSD</option>{selectedChainId === 31612 && auroveSymbols.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}</select></div>
          <div className="fee-row"><span>Service fee</span><span>{ready && (mainnet || selectedFee) ? `${formatUnits(fee, feeDecimals ?? decimals)} ${feeSymbol}` : checkingFee ? 'Checking balance…' : '—'} <span className="sponsored-label">· BTC gas sponsored</span></span></div>
          {mainnet && address && amountUnits > 0n && !checkingFee && !chosenFee && feeCandidates.length > 0 && (
            <p className="field-hint">{missingBalance ? 'Some wallet balances could not be checked. Try again shortly.' : 'Your wallet needs enough to cover the transfer and service fee.'}</p>
          )}
          {usesGateway && feeQuote && feeSymbol === tokenName && <p className="field-hint">The fee is added to the amount debited from your wallet. The recipient gets the full amount you enter.</p>}
          <button className="submit-button" type={isConnected ? "submit" : "button"} onClick={isConnected ? undefined : () => connectors[0] && connect({ connector: connectors[0] })} disabled={isConnected ? isSending || !ready || (selectedChainId === 31612 && !mainnetAcknowledged) : isConnecting}>{isSending ? <><span className="button-spinner" />Preparing transaction…</> : !isConnected ? (isConnecting ? 'Connecting…' : 'Connect wallet') : checkingFee ? 'Checking balance…' : !ready ? (mainnet && feeCandidates.length > 0 ? 'Fee unavailable' : 'Relay unavailable') : selectedChainId === 31612 && !mainnetAcknowledged ? 'Review Mainnet notice' : 'Review & send'}<span aria-hidden="true">↗</span></button>
          {usesGateway && <p className="signing-note">Your first transfer using this fee flow may ask you to authorize the SatsRelay contract on Mezo. This authorization stays active until you revoke it in a compatible wallet. Every transfer still requires a separate signature.</p>}
          <p className="signing-note"><span className="lock-mark">◆</span> You confirm the transfer and service fee in your wallet. SatsRelay covers the BTC gas. We never ask for your recovery phrase.</p>
          {status && <div className={`status-message ${transferState === 'success' ? 'status-success' : transferState === 'pending' ? 'status-pending' : 'status-error'}`} role="status" aria-live="polite">{status}{needsWalletReconnect && <button className="wallet-retry-button" type="button" onClick={reconnectWallet} disabled={isSending}>{isSending ? 'Reconnecting…' : 'Reconnect wallet'}</button>}{transaction && <a href={transaction} target="_blank" rel="noreferrer">View on Mezo Explorer ↗</a>}</div>}
          {!ready && mainnet && auroveError && <div className="status-message status-error" role="status">{auroveError.message}</div>}
          {!ready && !sendsAurove && configError && <div className="status-message status-error" role="status">Could not load relay status. Refresh and try again.</div>}
        </form>

        <GasPanel network={selectedNetwork.label === 'Mainnet' ? 'Mezo Mainnet' : 'Mezo Testnet'} />
      </section>
      <footer className="site-footer"><span>SatsRelay</span><span>{selectedChainId === 31612 ? 'Mezo Mainnet' : 'Mezo Testnet'}</span></footer>
    </main>
  )
}




