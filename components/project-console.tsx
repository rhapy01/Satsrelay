'use client'

import Link from 'next/link'

import { ProjectKeys } from '@/components/project-keys'
import { ProductHeader } from '@/components/product-shell'
import { useEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, CircleDollarSign, Clock3, KeyRound, RefreshCw, Settings2, Wallet } from 'lucide-react'
import { formatUnits, parseUnits, type Address, type Hex } from 'viem'
import { useAccount, useConnect, useSwitchChain, useWalletClient } from 'wagmi'
import { mezoMainnet } from '@/lib/mezo'

const labels: Record<string, string> = {
  swap: 'Swaps', deposit: 'MUSD savings deposits', withdraw: 'MUSD savings withdrawals',
  lend: 'mUSDC lending deposits', 'redeem-lending': 'mUSDC lending withdrawals',
}
type Policy = { enabled: boolean; actions: string[]; maxGasCostWei: number }
type Overview = {
  project: Policy & { id: string; name?: string }
  limits: Omit<Policy, 'enabled'>
  funding: { address: Address; data: Hex; confirmations: number } | null
  balanceWei: string
  projectPoliciesActive: boolean
  activity: Array<{ hash: string; kind: string; createdAt: number; status: 'settled' | 'reserved'; amountWei: string; sponsor?: string; chainId?: number }>
}

const btc = (wei: string | number) => formatUnits(BigInt(wei), 18)
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

async function request<T>(path = '/api/v1/projects', method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, {
    method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'The project console is temporarily unavailable.')
  return result
}

export function ProjectConsole() {
  const { address, chainId } = useAccount()
  const { connectors, connectAsync } = useConnect()
  const { switchChainAsync } = useSwitchChain()
  const { data: wallet } = useWalletClient()
  const [depositAmount, setDepositAmount] = useState('')
  const [depositHash, setDepositHash] = useState('')
  const [checkingSession, setCheckingSession] = useState(true)
  const [overview, setOverview] = useState<Overview>()
  const [enabled, setEnabled] = useState(false)
  const [actions, setActions] = useState<string[]>([])
  const [cap, setCap] = useState('')
  const [pending, setPending] = useState('')
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const project = overview?.project
  const savedCap = project ? btc(project.maxGasCostWei) : ''
  const dirty = !!project && (project.enabled !== enabled || cap !== savedCap ||
    project.actions.length !== actions.length || actions.some((action) => !project.actions.includes(action)))

  function apply(data: Overview) {
    setOverview(data)
    setEnabled(data.project.enabled)
    setActions(data.project.actions)
    setCap(btc(data.project.maxGasCostWei))
  }

  async function perform(label: string, task: () => Promise<void>) {
    if (pending) return
    setPending(label)
    setFeedback(undefined)
    try { await task() }
    catch (cause) { setFeedback({ text: cause instanceof Error ? cause.message : 'Try again shortly.', error: true }) }
    finally { setPending('') }
  }

  useEffect(() => {
    let active = true
    request<Overview>().then((data) => { if (active) apply(data) }).catch(() => undefined)
      .finally(() => { if (active) setCheckingSession(false) })
    return () => { active = false }
  }, [])

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void perform('Opening', async () => {
      await request('/api/v1/projects/session', 'POST', { ...data, action: 'login' })
      apply(await request<Overview>())
    })
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!overview) return
    void perform('Saving', async () => {
      if (!/^\d+(\.\d{1,18})?$/.test(cap)) throw new Error('Enter a BTC amount with up to 18 decimal places.')
      const amount = parseUnits(cap, 18)
      if (amount <= 0n || amount > BigInt(overview.limits.maxGasCostWei)) {
        throw new Error('Enter a cap within the project limit.')
      }
      apply(await request<Overview>('/api/v1/projects', 'PATCH', { enabled, actions, maxGasCostWei: Number(amount) }))
      setFeedback({ text: 'Sponsorship policy saved.' })
    })
  }

  function refresh() {
    void perform('Refreshing', async () => setOverview(await request<Overview>()))
  }

  function check(hash: string, chainId?: number) {
    void perform(hash, async () => {
      const updated = await request<Overview>('/api/v1/projects', 'POST', { action: 'reconcile', hash, chainId })
      setOverview(updated)
      setFeedback({ text: updated.activity.find((item) => item.hash === hash)?.status === 'settled'
        ? 'Charge settled.' : 'The charge is still awaiting settlement.' })
    })
  }

  function sendDeposit(event: FormEvent) {
    event.preventDefault()
    if (!overview?.funding) return
    const { address: recipient, data } = overview.funding
    void perform('Sending deposit', async () => {
      if (!address || !wallet) throw new Error('Connect a wallet to send a deposit.')
      if (!/^\d+(\.\d{1,18})?$/.test(depositAmount)) throw new Error('Enter a valid BTC amount.')
      const value = parseUnits(depositAmount, 18)
      if (value <= 0n || value + BigInt(overview.balanceWei) > 9n * 10n ** 18n) {
        throw new Error('Enter a positive amount within the 9 BTC budget limit.')
      }
      if (chainId !== mezoMainnet.id) await switchChainAsync({ chainId: mezoMainnet.id })
      const hash = await wallet.sendTransaction({ account: address, chain: mezoMainnet, to: recipient, data, value })
      setDepositHash(hash)
      setFeedback({ text: 'Deposit sent. Verify it after the required Mezo confirmations.' })
    })
  }

  function creditDeposit(event: FormEvent) {
    event.preventDefault()
    void perform('Verifying deposit', async () => {
      setOverview(await request<Overview>('/api/v1/projects', 'POST', { action: 'credit', hash: depositHash.trim() }))
      setDepositHash('')
      setDepositAmount('')
      setFeedback({ text: 'Deposit verified. The balance is up to date.' })
    })
  }


  function close() {
    void perform('Signing out', async () => {
      await request('/api/v1/projects/session', 'DELETE')
      setOverview(undefined)
      setDepositHash('')
      setDepositAmount('')
    })
  }

  return (
    <main className="app-shell finance-shell project-console">
      <ProductHeader>
        {project && <button className="wallet-button" onClick={close} disabled={!!pending}>Sign out</button>}
      </ProductHeader>
      {checkingSession ? <p className="status-message status-pending" role="status">Opening Project Console…</p> : !overview || !project ? (
        <section className="project-access" aria-labelledby="console-title">
          <div className="project-access-intro">
            <span><Wallet size={16} aria-hidden="true" /> Mezo Mainnet</span>
            <h1 id="console-title">Project console</h1>
                <p>Manage your API keys and see transactions submitted by your app through SatsRelay.</p>
          </div>
          <form className="project-panel" onSubmit={open}>
            <div className="project-access-key"><KeyRound size={18} aria-hidden="true" /></div>
            <h2>Open your project</h2>
            <label className="field-label" htmlFor="project-login">Project handle</label>
            <input id="project-login" name="login" className="text-input" autoComplete="username" required />
            <label className="field-label" htmlFor="project-password">Password</label>
            <input id="project-password" name="password" className="text-input" type="password"
              minLength={12} maxLength={128} autoComplete="current-password" required />
            <button className="submit-button" disabled={!!pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
            {feedback && <p className="status-message" role="alert">{feedback.text}</p>}
            <Link className="project-access-link" href="/projects/request">Create a project</Link>
          </form>
        </section>
      ) : (
        <>
          <div className="console-dashboard">
            <aside className="console-sidebar">
              <nav aria-label="Console navigation">
                <a href="#console-overview">Overview</a>
                <a href="#console-keys">API keys</a>
                <a href="#console-activity">Activity</a>
                <a href="#console-settings">Project settings</a>
              </nav>
              <Link href="/docs">Developer documentation ↗</Link>
            </aside>
            <div className="console-main">
              <section className="project-heading" id="console-overview">
                <div><p className="project-network">SatsRelay project</p><h1>{project.name ?? project.id}</h1></div>
                <button className="project-button" disabled={!!pending} onClick={refresh}><RefreshCw size={15} /> Refresh</button>
              </section>
              <div className="project-metrics">
                <section className="project-panel"><h2><Wallet size={17} /> Recent transactions</h2><strong>{overview.activity.length}</strong></section>
                <section className="project-panel"><h2><CircleDollarSign size={17} /> Settled</h2><strong>{overview.activity.filter((entry) => entry.status === 'settled').length}</strong></section>
                <section className="project-panel"><h2><Settings2 size={17} /> Pending</h2><strong>{overview.activity.filter((entry) => entry.status === 'reserved').length}</strong></section>
              </div>
              {feedback && <p className={`status-message ${feedback.error ? '' : 'status-success'}`} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
              <div id="console-keys"><ProjectKeys key={project.id} /></div>
              <section className="project-panel project-activity" id="console-activity">
                <h2>Recent app activity</h2>
                {overview.activity.length === 0 ? <p>Transactions submitted by your app through SatsRelay will appear here.</p> : (
                  <div className="project-table-wrap"><table role="table" aria-label="Recent gas charges">
                    <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Action</th><th scope="col" role="columnheader">Submitted</th><th scope="col" role="columnheader">Status</th><th scope="col" role="columnheader">Gas cost</th><th scope="col" role="columnheader">Transaction</th></tr></thead>
                    <tbody role="rowgroup">{overview.activity.map((entry) => <tr role="row" key={entry.hash}>
                      <td role="cell" data-label="Action">{labels[entry.kind] ?? entry.kind}{entry.chainId === 31611 ? ' · Testnet' : ''}</td><td role="cell" data-label="Submitted">{date.format(entry.createdAt)}</td>
                      <td role="cell" data-label="Status">{entry.status === 'settled' ? 'Settled' : <button className="project-check" onClick={() => check(entry.hash, entry.chainId)} disabled={!!pending}>
                        <Clock3 size={13} /> {pending === entry.hash ? 'Checking…' : 'Check pending'}
                      </button>}</td>
                      <td role="cell" data-label="Gas cost">{btc(entry.amountWei)} BTC{entry.sponsor === 'SatsRelay' ? ' · SatsRelay' : ''}</td>
                      <td role="cell" data-label="Transaction"><a href={`https://explorer.${entry.chainId === 31611 ? 'test.' : ''}mezo.org/tx/${entry.hash}`} target="_blank" rel="noreferrer">{entry.hash.slice(0, 10)}… <ArrowUpRight size={13} /></a></td>
                    </tr>)}</tbody>
                  </table></div>
                )}
              </section>
              <div className="project-settings" id="console-settings">
                <form className="project-panel" onSubmit={save}>
                  <h2>Project sponsorship controls</h2>
                  {!overview.projectPoliciesActive && <p>Project-level sponsorship controls are paused. These saved settings do not affect your SDK integration. SatsRelay pays the BTC network gas.</p>}
                  <fieldset disabled={!overview.projectPoliciesActive}>
                  <label className="project-toggle"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Sponsor eligible actions</label>
                  <fieldset>
                    <legend>Eligible actions</legend>
                    {overview.limits.actions.map((action) => (
                      <label key={action} className="project-option"><input type="checkbox" checked={actions.includes(action)}
                        onChange={(event) => setActions(event.target.checked ? [...actions, action] : actions.filter((item) => item !== action))} /> {labels[action] ?? action}</label>
                    ))}
                  </fieldset>
                  <label className="field-label" htmlFor="project-cap">Maximum cost per action (BTC)</label>
                  <input id="project-cap" className="text-input" inputMode="decimal" value={cap} onChange={(event) => setCap(event.target.value)} required />
                  <p className="project-help">Project limit {btc(overview.limits.maxGasCostWei)} BTC per action.{!overview.projectPoliciesActive && ' This limit is saved for later while project controls are paused.'}</p>
                  <button className="submit-button" disabled={!!pending || !dirty}>{pending === 'Saving' ? 'Saving…' : 'Save policy'}</button>
                  </fieldset>
                </form>
                <section className="project-panel project-funding">
                  <h2>Project funding is paused</h2>
                  <p>You do not need to deposit BTC to use the SDK. SatsRelay pays Mezo network gas. On Mainnet, users pay the quoted service fee in a supported token.</p>
                  <details className="project-legacy-funding">
                    <summary>Previous project balance and deposits</summary>
                    <dl><dt>Project ID</dt><dd><code>{project.id}</code></dd><dt>Previous balance</dt><dd>{btc(overview.balanceWei)} BTC</dd></dl>
                    <p>New deposits are off. You can verify a deposit sent before funding was paused.</p>
                  {overview.funding ? (
                    <>
                      <fieldset disabled>
                      {address ? (
                        <form onSubmit={sendDeposit}>
                          <label className="field-label" htmlFor="deposit-amount">Deposit amount (BTC)</label>
                          <input id="deposit-amount" className="text-input" inputMode="decimal" value={depositAmount} onChange={(event) => setDepositAmount(event.target.value)} required />
                          <button className="project-button" disabled={!!pending}>{pending === 'Sending deposit' ? 'Waiting for wallet…' : 'Send deposit'}</button>
                        </form>
                      ) : (
                        <div className="project-wallets">{connectors.filter((connector) => connector.type === 'injected').map((connector) => (
                          <button key={connector.uid} className="project-button" disabled={!!pending}
                            onClick={() => void perform('Connecting', async () => { await connectAsync({ connector }) })}>
                            Connect {connector.name === 'Injected' ? 'wallet' : connector.name}
                          </button>
                        ))}</div>
                      )}
                      </fieldset>
                      <form className="project-deposit-check" onSubmit={creditDeposit}>
                        <label className="field-label" htmlFor="deposit-hash">Deposit transaction hash</label>
                        <input id="deposit-hash" className="text-input" value={depositHash} onChange={(event) => setDepositHash(event.target.value)} placeholder="0x…" required />
                        <button className="project-button" disabled={!!pending}>{pending === 'Verifying deposit' ? 'Verifying…' : 'Verify deposit'}</button>
                      </form>
                    </>
                  ) : null}
                  </details>
                </section>
              </div>
            </div>
          </div>
        </>
      )}
    </main>
  )
}
