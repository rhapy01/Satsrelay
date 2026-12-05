import Link from 'next/link'
import { MobileMenu } from '@/components/mobile-menu'
import { Wordmark } from '@/components/wordmark'
import { ArrowDownUp, ArrowRight, ArrowUpRight, BookOpen, Layers3 } from 'lucide-react'
import './platform.css'

const products = [
  { title: 'Gas sponsorship for apps', body: 'Connect your backend with an API key. SatsRelay covers BTC network fees for eligible actions under its sponsorship limits.' },
  { title: 'Token fees in the transfer app', body: 'Send supported tokens on Mezo. The transfer app shows the service fee in an eligible token before you approve the transaction.' },
  { title: 'Project activity', body: 'Create and revoke API keys and review recent sponsored transactions, their status, and their gas cost in the Project Console.' },
]

const steps = [
  { title: 'Request a quote', body: 'Send the action, wallet address, and amount from your backend. Show the expected output and fee before asking the user to approve.' },
  { title: 'Get a wallet signature', body: 'The user signs the quoted action and any required token permissions in their wallet.' },
  { title: 'Submit and track', body: 'Submit the signed request through the API. Use the returned transaction hash to check settlement.' },
]

const questions = [
  { question: 'Do users need BTC in their wallet?', answer: 'For eligible API actions, SatsRelay pays the BTC gas and the user signs the action in their own wallet.' },
  { question: 'What happens when sponsorship is unavailable?', answer: 'The project API returns an error when SatsRelay cannot sponsor an action. Your app can display that response before asking the user to sign.' },
  { question: 'Does my project need to deposit funds?', answer: 'Projects can create an API key and start integrating without a BTC deposit. SatsRelay funds eligible API actions under its own limits.' },
  { question: 'Which network does the project API support?', answer: 'The project API supports basic pool swaps on Mezo Testnet. Mezo Mainnet supports swaps, MUSD savings, and mUSDC lending.' },
]

const footerGroups = [
  { title: 'Product', links: [['Gas sponsorship', '/#platform'], ['Swap, save, and lend', '/swap'], ['Send tokens', '/transfer']] },
  { title: 'Developers', links: [['Quickstart', '/docs'], ['How it works', '/#integration'], ['Download the SDK', '/downloads/satsrelay-sdk-0.19.0.tgz']] },
  { title: 'Projects', links: [['Create a project', '/projects/request'], ['Project Console', '/projects'], ['Frequently asked questions', '/#faq']] },
]

export default function HomePage() {
  return <main className="platform">
    <div className="platform-frame">
      <header className="platform-header">
        <Wordmark />
        <nav className="platform-desktop-nav" aria-label="Main navigation">
          <a href="#platform">Platform</a><Link href="/docs">Docs</Link><Link href="/swap">Swap</Link>
        </nav>
        <Link className="platform-outline platform-desktop-action" href="/transfer">Send tokens <ArrowUpRight size={15} aria-hidden="true" /></Link>
        <MobileMenu />
      </header>
      <section className="platform-hero">
        <div className="platform-copy">
          <p className="platform-context"><span /> Gas sponsorship for Mezo apps</p>
          <h1>Your users should<br /> <em>never think about gas.</em></h1>
          <p className="platform-lead">SatsRelay is the gas sponsorship engine for apps on Mezo. Sponsor transactions and let users pay service fees in supported tokens. Users transact without buying BTC for gas or stopping at a fee prompt.</p>
          <div className="platform-actions">
            <Link className="platform-primary" href="/docs">Integrate</Link>
            <Link className="platform-primary" href="/swap">Swap</Link>
            <Link className="platform-primary" href="/transfer">Send</Link>
          </div>
        </div>
        <div className="platform-terminal">
          <div className="terminal-title"><span><Layers3 size={16} aria-hidden="true" /> quote.ts</span><span>Mezo Mainnet</span></div>
          <pre><code><span className="code-keyword">import</span> {'{ createSatsRelayClient }'}<br /><span className="code-keyword">from</span> <span className="code-string">'@satsrelay/sdk'</span><br /><br /><span className="code-keyword">const</span> relay = createSatsRelayClient({'{'}<br />{'  '}apiKey: process.env.SATSRELAY_PROJECT_KEY,<br />{'}'})<br /><br /><span className="code-keyword">const</span> quote = <span className="code-keyword">await</span> relay.quote(order)</code></pre>
          <div className="terminal-flow"><span>Quote</span><ArrowRight size={14} aria-hidden="true" /><span>Wallet signature</span><ArrowRight size={14} aria-hidden="true" /><span>Relay</span></div>
        </div>
      </section>
    </div>
    <section className="platform-capabilities" id="platform">
      <div className="platform-frame">
        <div className="platform-section-heading"><h2>What you can do with SatsRelay</h2><p>Build sponsored actions into your own app, use SatsRelay’s tools directly, or check how your integration is running.</p></div>
        <div className="platform-products">{products.map(({ title, body }) => <article key={title}><h3>{title}</h3><p>{body}</p></article>)}</div>
        <div className="platform-resources">
          <Link href="/docs"><BookOpen size={21} aria-hidden="true" /><span><strong>Developer documentation</strong><span>API requests, wallet signing, and project access</span></span><ArrowUpRight size={18} aria-hidden="true" /></Link>
          <Link href="/transfer"><ArrowDownUp size={21} aria-hidden="true" /><span><strong>Send tokens</strong><span>Open the SatsRelay transfer app</span></span><ArrowUpRight size={18} aria-hidden="true" /></Link>
        </div>
      </div>
    </section>
    <section className="platform-integration" id="integration">
      <div className="platform-frame">
        <div className="platform-section-heading"><h2>From quote to confirmation</h2><p>Create a project, generate an API key in the console, and keep it on your backend.</p></div>
        <ol className="platform-steps">{steps.map(({ title, body }) => <li key={title}><h3>{title}</h3><p>{body}</p></li>)}</ol>
        <Link className="platform-text-link" href="/docs">Read the developer quickstart <ArrowRight size={16} aria-hidden="true" /></Link>
      </div>
    </section>
    <section className="platform-capabilities" id="faq">
      <div className="platform-frame platform-faq">
        <div className="platform-section-heading"><h2>Frequently asked questions</h2></div>
        <div>{questions.map(({ question, answer }) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}</div>
      </div>
    </section>
    <footer className="platform-footer">
      <div className="platform-frame">
        <div className="platform-footer-cta">
          <div><h2>Build on Mezo with SatsRelay</h2><p>Set up a project and get your API key from the console.</p></div>
          <Link className="platform-primary" href="/projects/request">Create a project <ArrowRight size={18} aria-hidden="true" /></Link>
        </div>
        <div className="platform-footer-grid">
          <div><Wordmark /><p>BTC gas sponsorship for apps on Mezo.</p></div>
          {footerGroups.map(({ title, links }) => <nav key={title} aria-label={title}><h3>{title}</h3><ul>
            {links.map(([label, href]) => <li key={href}>{href.endsWith('.tgz') ? <a href={href} download>{label}</a> : <Link href={href}>{label}</Link>}</li>)}
          </ul></nav>)}
        </div>
        <div className="platform-footer-base"><span>© {new Date().getFullYear()} SatsRelay</span><span>Mezo Mainnet</span></div>
      </div>
    </footer>
  </main>
}
