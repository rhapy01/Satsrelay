'use client'

import { useCallback, useEffect, useRef, useState, type TouchEvent } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowRight, Maximize2 } from 'lucide-react'

type Slide = {
  kicker: string
  title: string
  lead?: string
  points?: { title: string; body: string }[]
  footer?: string
  layout?: 'cover' | 'steps' | 'table' | 'team'
}

const slides: Slide[] = [
  {
    kicker: 'GAS SPONSORSHIP FOR MEZO',
    title: 'Mezo transactions without BTC fee management',
    lead: 'SatsRelay pays the BTC network fee. Users pay the service fee in a supported token.',
    footer: 'satsrelay.vercel.app  ·  Isaac Akintoye, Founder',
    layout: 'cover',
  },
  {
    kicker: 'THE PROBLEM',
    title: 'Users hold assets but cannot transact without BTC for gas',
    points: [
      { title: 'Every fee is paid in BTC', body: 'On Mezo, users need BTC even to move other tokens.' },
      { title: 'An extra step', body: 'Get BTC, keep enough for gas, and manage it apart from the assets they want to use.' },
      { title: 'A stalled moment', body: 'For apps, the transaction is interrupted just when a user is ready to act.' },
    ],
    lead: 'Gas becomes onboarding friction that every Mezo app has to absorb.',
  },
  {
    kicker: 'THE SOLUTION',
    title: 'SatsRelay pays the BTC fee. Users pay in a supported token.',
    points: [
      { title: 'User signs', body: 'The user authorizes the action with their own wallet.' },
      { title: 'SatsRelay submits', body: 'SatsRelay submits the transaction and pays the BTC network fee.' },
      { title: 'Fee shown first', body: 'The service fee is quoted in a supported token and shown before signing.' },
    ],
    lead: 'Users can transact without first acquiring BTC for gas.',
  },
  {
    kicker: 'HOW IT WORKS',
    title: 'One transaction flow',
    points: [
      { title: '01  ·  Quote', body: 'The app requests a quote from SatsRelay.' },
      { title: '02  ·  Review', body: 'SatsRelay returns the action details and service fee.' },
      { title: '03  ·  Sign', body: 'The user reviews and signs with their wallet.' },
      { title: '04  ·  Relay', body: 'SatsRelay submits the action and pays BTC gas.' },
      { title: '05  ·  Confirm', body: 'The app checks the transaction status.' },
    ],
    lead: 'The user keeps control of their wallet and authorizes every action. If SatsRelay cannot sponsor an action, the API returns an error the app can show before the user signs.',
    layout: 'steps',
  },
  {
    kicker: 'THE PRODUCT',
    title: 'Live on Mezo Mainnet, with an SDK for developers',
    points: [
      { title: 'Apps', body: 'Token transfers on Mainnet and Testnet, including MEZO and MUSD on both, plus avBTCm and avMEZOm on Mainnet. Mainnet also supports swaps, MUSD savings, and mUSDC lending.' },
      { title: 'SDK and API', body: 'Built-in actions and calls to app contracts. Developers create a project, generate an API key, and keep it on their backend.' },
      { title: 'Project Console', body: 'Create and revoke API keys and review transaction activity, status, and gas cost.' },
    ],
    lead: 'Projects can start integrating without a BTC deposit.',
  },
  {
    kicker: 'WHY MEZO',
    title: 'Mezo makes BTC the gas for every transaction',
    points: [
      { title: 'Native BTC gas', body: 'Mezo is an EVM-compatible Layer 2 where BTC is the gas token.' },
      { title: 'Live network', body: 'Mainnet launched in May 2025, after a testnet that began in November 2024 and passed 2,000,000 transactions.' },
      { title: 'Apps to serve', body: 'MUSD, a Bitcoin-backed stablecoin, with borrowing, vaults, swaps, and DeFi apps built around it.' },
    ],
    footer: 'Sources: Mezo documentation, Mezo Mainnet announcement, Chainwire press release, May 2025.',
  },
  {
    kicker: 'WHY NOW',
    title: 'Gas abstraction is an established pattern on EVM chains',
    points: [
      { title: 'Sponsored fees', body: 'Apps can pay network fees so users can complete onboarding without first holding the gas token.' },
      { title: 'Token-paid fees', body: 'Users can pay in a token they already hold while the network fee is settled in its native token.' },
      { title: 'Existing providers', body: 'Pimlico, Alchemy, and Biconomy offer paymaster services. Visa has tested paymaster contracts.' },
    ],
    lead: 'SatsRelay brings this model to Mezo, where the gas token is BTC.',
    footer: 'Sources: ERC-4337, Alchemy, Biconomy, and Visa documentation.',
  },
  {
    kicker: 'BUSINESS MODEL',
    title: 'Service fees fund the relay service',
    points: [
      { title: 'Fee', body: 'SatsRelay quotes a service fee in a supported token and shows it before the user signs.' },
      { title: 'Gas', body: 'SatsRelay pays the underlying Mezo network fee in BTC.' },
      { title: 'Margin', body: 'The fee is designed to cover relay costs and generate revenue.' },
    ],
    lead: 'The fee token and amount are visible to the user before signing.',
  },
  {
    kicker: 'COMPETITION',
    title: 'Teams today use general paymasters or build their own relayer',
    points: [
      { title: 'General paymaster platforms', body: 'Multi-chain focus. Mezo BTC gas support depends on the provider.' },
      { title: 'Build it yourself', body: 'The app team runs the relayer, manages BTC funds, and builds token fee collection.' },
      { title: 'SatsRelay', body: 'Built for Mezo BTC gas. Users pay a fee in supported tokens. Projects can start without a BTC deposit.' },
    ],
    layout: 'table',
  },
  {
    kicker: 'TRACTION',
    title: 'Shipped and live',
    points: [
      { title: 'Mainnet', body: 'Transfer, swap, MUSD savings, and mUSDC lending flows.' },
      { title: 'Testnet', body: 'Transfers and basic pool swaps for integration.' },
      { title: 'SDK v0.19.0', body: 'Published SDK, developer docs, and quickstart.' },
      { title: 'Project Console', body: 'API keys and transaction activity per project.' },
    ],
    lead: 'Try it at satsrelay.vercel.app',
  },
  {
    kicker: 'GO TO MARKET',
    title: 'Developer-led distribution across the Mezo ecosystem',
    points: [
      { title: 'Make it easy', body: 'Publish clear docs and a quickstart. Developers create a project and get an API key from the console, without a BTC deposit.' },
      { title: 'Serve Mezo apps', body: 'Start with exchanges, lending products, marketplaces, and other onchain services.' },
      { title: 'Grow usage', body: 'Expand action support through integrations, using the transfer and swap apps as live demos.' },
    ],
  },
  {
    kicker: 'TEAM',
    title: 'Built by a founder who ships',
    points: [
      { title: 'Isaac Akintoye', body: 'Founder and developer. Built the SatsRelay app, SDK, API, and Project Console.' },
      { title: 'github.com/rhay01', body: 'SatsRelay is an early-stage startup.' },
    ],
    layout: 'team',
  },
  {
    kicker: 'PROGRESS AND NEXT STEPS',
    title: 'From a working Mezo app to developer adoption',
    points: [
      { title: 'Built', body: 'Mainnet and Testnet app flows, an SDK, a developer API, and a Project Console.' },
      { title: 'Next', body: 'Improve developer onboarding, support more app actions through integrations, grow usage across Mezo apps, and give developers their own sponsorship rail.' },
    ],
    lead: 'satsrelay.vercel.app  ·  github.com/rhay01',
  },
]

export function PitchDeck() {
  const [active, setActive] = useState(0)
  const touchStart = useRef<number | null>(null)
  const go = useCallback((index: number) => setActive(Math.max(0, Math.min(slides.length - 1, index))), [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (['ArrowRight', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); go(active + 1) }
      if (['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); go(active - 1) }
      if (event.key === 'Home') go(0)
      if (event.key === 'End') go(slides.length - 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, go])

  function onTouchStart(event: TouchEvent<HTMLElement>) { touchStart.current = event.changedTouches[0]?.clientX ?? null }
  function onTouchEnd(event: TouchEvent<HTMLElement>) {
    if (touchStart.current === null) return
    const delta = event.changedTouches[0].clientX - touchStart.current
    if (Math.abs(delta) > 45) go(active + (delta < 0 ? 1 : -1))
    touchStart.current = null
  }

  async function fullscreen() {
    const root = document.querySelector('.pitch-page')
    if (!document.fullscreenElement) await root?.requestFullscreen?.()
    else await document.exitFullscreen?.()
  }

  const slide = slides[active]
  return (
    <main className="pitch-page" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="pitch-ambient pitch-ambient-one" aria-hidden="true" />
      <div className="pitch-ambient pitch-ambient-two" aria-hidden="true" />
      <header className="pitch-topline">
        <div className="pitch-mark" aria-label="SatsRelay"><span className="pitch-symbol">››</span><span>Sats<span>Relay</span></span></div>
        <span className="pitch-caption">MEZO GAS SPONSORSHIP</span>
        <a className="pitch-download" href="/satsrelay-pitch-deck.pptx" download><ArrowDownToLine size={15} /> <span>Download deck</span></a>
      </header>

      <section className={`pitch-slide pitch-${slide.layout ?? 'content'}`} aria-labelledby="pitch-title" aria-live="polite">
        <div className="pitch-slide-copy" key={active}>
          <p className="pitch-kicker"><span />{slide.kicker}</p>
          <h1 id="pitch-title">{slide.title}</h1>
          {slide.lead && <p className="pitch-lead">{slide.lead}</p>}
          {slide.points && (
            <div className={`pitch-points ${slide.points.length === 3 ? 'pitch-points-three' : ''} ${slide.points.length > 3 ? 'pitch-points-many' : ''}`}>
              {slide.points.map((point, index) => (
                <article className="pitch-point" key={point.title}>
                  <span className="pitch-point-index">{slide.layout === 'steps' ? String(index + 1).padStart(2, '0') : String.fromCharCode(65 + index)}</span>
                  <div><h2>{point.title}</h2><p>{point.body}</p></div>
                </article>
              ))}
            </div>
          )}
          {slide.footer && <p className="pitch-footnote">{slide.footer}</p>}
        </div>
        <div className="pitch-orbit" aria-hidden="true">
          <div className="pitch-orbit-ring pitch-ring-a" />
          <div className="pitch-orbit-ring pitch-ring-b" />
          <div className="pitch-orbit-ring pitch-ring-c" />
          <div className="pitch-orbit-core">BTC</div>
          <span className="pitch-orbit-label pitch-orbit-label-a">MEZO</span>
          <span className="pitch-orbit-label pitch-orbit-label-b">GAS</span>
        </div>
      </section>

      <footer className="pitch-controls">
        <div className="pitch-progress" role="progressbar" aria-label="Deck progress" aria-valuemin={1} aria-valuemax={slides.length} aria-valuenow={active + 1}>
          <span style={{ width: `${((active + 1) / slides.length) * 100}%` }} />
        </div>
        <div className="pitch-controls-row">
          <span className="pitch-page-count"><b>{String(active + 1).padStart(2, '0')}</b><i>/</i>{String(slides.length).padStart(2, '0')}</span>
          <span className="pitch-key-hint">USE ← → TO MOVE THROUGH THE DECK</span>
          <div className="pitch-actions">
            <button type="button" className="pitch-icon-button" onClick={() => void fullscreen()} aria-label="Enter fullscreen"><Maximize2 size={17} /></button>
            <button type="button" className="pitch-icon-button" onClick={() => go(active - 1)} disabled={active === 0} aria-label="Previous slide"><ArrowLeft size={17} /></button>
            <button type="button" className="pitch-next" onClick={() => go(active + 1)} disabled={active === slides.length - 1} aria-label="Next slide"><span>{active === slides.length - 1 ? 'End' : 'Next'}</span><ArrowRight size={16} /></button>
          </div>
        </div>
      </footer>
    </main>
  )
}
