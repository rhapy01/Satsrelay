'use client'

import { ProductHeader } from '@/components/product-shell'

import { useState } from 'react'
import { formatUnits, keccak256, parseAbi, parseEventLogs, parseUnits, toHex, type Address, type Hex } from 'viem'
import { useAccount, useConnect, useDisconnect, usePublicClient, useSwitchChain, useWalletClient } from 'wagmi'
import { defiAssets, defiLabel, swapOutputs, swapSymbols, vaultAssets, type DefiKind, type DefiSymbol } from '@/lib/defi-assets'
import { mezoMainnet } from '@/lib/mezo'

type Order = { payer: Address; kind: DefiKind; source: DefiSymbol; output: DefiSymbol; amount: string; id: Hex }
type Quote = {
  typedData: {
    domain: { name: string; version: string; chainId: number; verifyingContract: Address }
    types: Record<string, readonly { name: string; type: string }[]>
    primaryType: 'Action'
    message: Record<string, string>
  }
  permits: {
    domain: { name?: string; version?: string; chainId: number; verifyingContract: Address }
    types: Record<string, readonly { name: string; type: string }[]>
    primaryType: 'Permit'
    message: Record<string, string>
  }[]
  forward: (Omit<Quote["typedData"], "primaryType"> & { primaryType: "ForwardRequest" }) | null
  data: Hex
  quote: { symbol: string; amount: string; expires: number; proof: string }
  expected: string
  minimum: string
  output: DefiSymbol
}

const settlementAbi = parseAbi(['event ActionSettled(bytes32 indexed id,address indexed payer,address indexed target,uint256 outputAmount)'])

async function requestRelay<T>(body: object): Promise<T> {
  const response = await fetch('/api/relay/aurove', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'The SatsRelay sponsor is unavailable.')
  return result
}

export function DefiApp() {
  const { address, chainId } = useAccount()
  const { connectors, connect, isPending: connecting } = useConnect()
  const { disconnect } = useDisconnect()
  const { switchChainAsync } = useSwitchChain()
  const { data: wallet } = useWalletClient()
  const client = usePublicClient({ chainId: mezoMainnet.id })
  const [mode, setMode] = useState<DefiKind>('swap')
  const [source, setSource] = useState<DefiSymbol>('MUSD')
  const [output, setOutput] = useState<DefiSymbol>('mUSDC')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<{ order: Order; quote: Quote }>()
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState('')
  const [hash, setHash] = useState<Hex>()
  const [error, setError] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const inputSymbol = mode === 'swap' ? source : vaultAssets[mode].source
  const outputSymbol = mode === 'swap' ? output : vaultAssets[mode].output

  async function getQuote(event: React.FormEvent) {
    event.preventDefault()
    if (!address || pending) return
    setPending(true)
    setError(false)
    setStatus('')
    setReview(undefined)
    try {
      if (chainId !== mezoMainnet.id) await switchChainAsync({ chainId: mezoMainnet.id })
      const order = { payer: address, kind: mode, source: inputSymbol, output: outputSymbol, amount, id: toHex(crypto.getRandomValues(new Uint8Array(32))) }
      const quote = await requestRelay<Quote>({ action: 'prepare-defi', order })
      const { domain, message } = quote.typedData
      if (domain.chainId !== mezoMainnet.id || message.payer.toLowerCase() !== address.toLowerCase() ||
          message.id !== order.id || message.minimumOutput !== quote.minimum || message.feeAmount !== quote.quote.amount ||
          message.inputAmount !== parseUnits(order.amount, defiAssets[inputSymbol].decimals).toString() ||
          (quote.permits && (message.inputToken.toLowerCase() !== defiAssets[inputSymbol].address.toLowerCase() ||
            message.outputToken.toLowerCase() !== defiAssets[outputSymbol].address.toLowerCase())) ||
          quote.output !== outputSymbol || message.dataHash !== keccak256(quote.data)) {
        throw new Error('The quote did not match the requested action.')
      }
      setReview({ order, quote })
    } catch (cause) {
      setError(true)
      setStatus(cause instanceof Error ? cause.message : 'Could not prepare the action.')
    } finally { setPending(false) }
  }

  async function send() {
    if (!review || !wallet || !address || !client || pending || submitted) return
    const { order, quote } = review
    if (order.payer !== address || chainId !== mezoMainnet.id || quote.quote.expires <= Date.now() / 1000) {
      setError(true)
      setStatus('Get a fresh quote for this wallet on Mezo Mainnet.')
      return
    }
    setPending(true)
    setError(false)
    setStatus('')
    try {
      const signature = await wallet.signTypedData({ ...quote.typedData, account: address })
      const permits = []
      if (quote.permits) {
        const action = quote.typedData.message
        const same = action.inputToken.toLowerCase() === action.feeToken.toLowerCase()
        const gateway = quote.typedData.domain.verifyingContract
        const fee = [action.feeToken, BigInt(action.feeAmount), gateway] as const
        const input = [action.inputToken, BigInt(action.inputAmount), order.kind === 'deposit' ? action.target : gateway] as const
        const requests = order.kind === 'withdraw' ? [fee] : same && order.kind !== 'deposit'
          ? [[input[0], input[1] + fee[1], gateway] as const] : [input, fee]
        if (quote.permits.length !== requests.length) throw new Error('The token permissions do not match the action.')
        for (const [index, permit] of quote.permits.entries()) {
          const [token, value, spender] = requests[index]
          if (permit.domain.chainId !== mezoMainnet.id || permit.domain.verifyingContract.toLowerCase() !== token.toLowerCase() ||
              permit.message.owner.toLowerCase() !== address.toLowerCase() ||
              permit.message.spender.toLowerCase() !== spender.toLowerCase() ||
              permit.message.value !== value.toString() || permit.message.deadline !== action.deadline) {
            throw new Error('The token permission does not match the action.')
          }
          permits.push(await wallet.signTypedData({ ...permit, account: address }))
        }
      }
      const forward = quote.forward
      const savings = order.kind === 'deposit' || order.kind === 'withdraw'
      if (savings !== Boolean(forward)) throw new Error('The savings request did not match the action.')
      if (forward && (forward.domain.chainId !== mezoMainnet.id ||
          forward.domain.verifyingContract.toLowerCase() !== '0xe6f919e62c370ef04edf4ca5e2a901ea1aa87085' ||
          forward.message.from.toLowerCase() !== address.toLowerCase() ||
          forward.message.to.toLowerCase() !== quote.typedData.message.target.toLowerCase() ||
          forward.message.data !== quote.data || forward.message.value !== '0' ||
          forward.message.gas !== '550000' || forward.message.validUntilTime !== quote.typedData.message.deadline)) {
        throw new Error('The savings request did not match the action.')
      }
      const forwardSignature = forward ? await wallet.signTypedData({ ...forward, account: address }) : undefined
      const result = await requestRelay<{ hash: Hex }>({
        action: 'send-defi', order, quote: quote.quote, minimum: quote.minimum, signature, permits, forwardSignature, forwardNonce: forward?.message.nonce,
      })
      if (!/^0x[0-9a-f]{64}$/i.test(result.hash)) throw new Error('The relay returned an invalid transaction hash.')
      setSubmitted(true)
      setHash(result.hash)
      setStatus('SatsRelay submitted the action. Waiting for confirmation…')
      const receipt = await client.waitForTransactionReceipt({ hash: result.hash, confirmations: 2 })
      const settled = parseEventLogs({ abi: settlementAbi, eventName: 'ActionSettled', logs: receipt.logs }).find(({ address: gateway, args }) =>
        gateway.toLowerCase() === quote.typedData.domain.verifyingContract.toLowerCase() && args.id === order.id,
      )
      if (receipt.status !== 'success') {
        setSubmitted(false)
        throw new Error('The action reverted. No service fee was charged.')
      }
      if (!settled) throw new Error('Check the transaction in Mezo Explorer before trying again.')
      setStatus(`Received ${formatUnits(settled.args.outputAmount, defiAssets[quote.output].decimals)} ${defiLabel(quote.output)}.`)
    } catch (cause) {
      setError(true)
      setStatus(cause instanceof Error ? cause.message : 'Could not complete the action.')
    } finally { setPending(false) }
  }

  function resetReview() {
    setReview(undefined)
    setSubmitted(false)
    setHash(undefined)
    setError(false)
    setStatus('')
  }

  return <main className="app-shell finance-shell swap-shell">
    <ProductHeader>
      <span className="network-chip"><span className="status-dot" /> Mezo Mainnet</span>
        {address ? <button className="wallet-button" disabled={pending} onClick={() => { disconnect(); resetReview() }}>{address.slice(0, 6)}…{address.slice(-4)}</button> :
          <button className="wallet-button" disabled={connecting} onClick={() => connectors[0] && connect({ connector: connectors[0] })}>Connect wallet</button>}
    </ProductHeader>
    <section className="swap-stage">
      <form className="transfer-card swap-card" onSubmit={getQuote}>
        <div className="card-heading"><h1>Swap</h1></div>
        <div className="field-label amount-label"><label htmlFor="defi-action">Action</label>
          <select id="defi-action" className="token-select action-select" disabled={pending} value={mode} onChange={(event) => { setMode(event.target.value as DefiKind); resetReview() }}>
            <option value="swap">Swap</option><option value="deposit">Deposit MUSD</option><option value="withdraw">Withdraw MUSD savings</option><option value="lend">Supply mUSDC</option><option value="redeem-lending">Withdraw from USDC lending</option>
          </select>
        </div>
        <div className="swap-token-panel">
        <label className="field-label" htmlFor="defi-amount">{mode === 'swap' ? 'You pay' : (mode === 'deposit' || mode === 'lend') ? 'You deposit' : 'Shares to withdraw'}</label>
        <div className="amount-row">
          <input id="defi-amount" placeholder="0.00" className="amount-input" inputMode="decimal" value={amount} disabled={pending} required onChange={(event) => { setAmount(event.target.value); resetReview() }} />
          {mode === 'swap' ? <select className="token-select" aria-label="Input asset" value={source} disabled={pending} onChange={(event) => {
            const next = event.target.value as DefiSymbol
            setSource(next)
            const targets = swapOutputs(next)
            if (!targets.some((symbol) => symbol === output)) setOutput(targets[0])
            resetReview()
          }}>{swapSymbols.map((symbol) => <option key={symbol}>{symbol}</option>)}</select> : <span className="asset-label">{defiLabel(inputSymbol)}</span>}
        </div>
        </div>
        {mode === 'swap' && <>
          <div className="swap-direction">
            <button type="button" aria-label="Reverse swap pair" disabled={pending} onClick={() => {
              setSource(output)
              setOutput(source)
              resetReview()
            }}>↓</button>
          </div>
          <div className="swap-token-panel">
            <label className="field-label" htmlFor="defi-output">You receive</label>
            <div className="amount-row">
              <output className="swap-estimate">{review ? formatUnits(BigInt(review.quote.expected), defiAssets[outputSymbol].decimals) : '—'}</output>
              <select id="defi-output" className="token-select" value={output} disabled={pending} onChange={(event) => { setOutput(event.target.value as DefiSymbol); resetReview() }}>
                {swapOutputs(source).map((symbol) => <option key={symbol}>{symbol}</option>)}
              </select>
            </div>
          </div>
        </>}
        {review && <div className="swap-quote">
          <div className="fee-row"><span>Expected output</span><span>{formatUnits(BigInt(review.quote.expected), defiAssets[outputSymbol].decimals)} {defiLabel(outputSymbol)}</span></div>
          <div className="fee-row"><span>Minimum output before fee</span><span>{formatUnits(BigInt(review.quote.minimum), defiAssets[outputSymbol].decimals)} {defiLabel(outputSymbol)}</span></div>
          <div className="fee-row"><span>Service fee</span><span>{formatUnits(BigInt(review.quote.quote.amount), defiAssets[review.quote.quote.symbol as DefiSymbol]?.decimals ?? 18)} {review.quote.quote.symbol}</span></div>
          {review.quote.permits && <p className="field-hint">Sign the action and requested permissions in your wallet. SatsRelay pays the BTC gas.</p>}
        </div>}
        {review && !submitted ? <button className="submit-button" type="button" disabled={pending || !wallet} onClick={send}>{pending ? 'Waiting…' : 'Sign & submit'}</button> :
          <button className="submit-button" type={address ? "submit" : "button"} onClick={address ? undefined : () => connectors[0] && connect({ connector: connectors[0] })} disabled={!address ? connecting : pending || submitted}>{!address ? (connecting ? 'Connecting…' : 'Connect wallet') : submitted ? 'Action submitted' : pending ? 'Getting quote…' : 'Review action'}</button>}
        {review && !submitted && !pending && <button className="wallet-retry-button" type="submit">Refresh quote</button>}
        {status && <div role="status" className={`status-message ${error ? 'status-error' : pending ? 'status-pending' : 'status-success'}`}>
          {status}{hash && <a href={`${mezoMainnet.blockExplorers.default.url}/tx/${hash}`} target="_blank" rel="noreferrer">View on Mezo Explorer ↗</a>}
        </div>}
      </form>

    </section>
  </main>
}
