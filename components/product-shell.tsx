import Link from 'next/link'
import { Wordmark } from '@/components/wordmark'
import { Activity, ArrowUpRight, ShieldCheck, Zap } from 'lucide-react'
import type { ReactNode } from 'react'

export function ProductHeader({ children }: { children?: ReactNode }) {
  return <header className="topbar product-topbar">
    <Wordmark />
    <div className="topbar-right">{children}</div>
  </header>
}

export function GasPanel({ network, defi = false }: { network: string; defi?: boolean }) {
  return <aside className="gas-panel" aria-labelledby="gas-panel-title">
    <div className="gas-panel-top"><span><ShieldCheck size={16} aria-hidden="true" /> Gas sponsorship</span><span>{network}</span></div>
    <h2 id="gas-panel-title">BTC gas is covered.</h2>
    <p>Review the service fee in your token and approve {defi ? 'the action' : 'the transfer'} in your wallet.</p>
    <div className="gas-flow">
      <div><span className="gas-flow-icon"><Activity size={18} aria-hidden="true" /></span><span><strong>Your wallet</strong><small>Signs the request</small></span></div>
      <div><span className="gas-flow-icon"><Zap size={18} aria-hidden="true" /></span><span><strong>SatsRelay</strong><small>Submits and pays network gas</small></span></div>
    </div>
    {defi ? <Link href="/transfer" className="gas-link">Send tokens <ArrowUpRight size={15} aria-hidden="true" /></Link> :
      <Link href="/swap" className="gas-link">Open Swap <ArrowUpRight size={15} aria-hidden="true" /></Link>}
  </aside>
}
