import './docs.css'
import Link from 'next/link'
import { ProductHeader } from '@/components/product-shell'

export const metadata = {
  title: 'Developer Documentation | SatsRelay',
  description: 'Integrate sponsored Mezo transactions with the SatsRelay API and SDK.',
}

const contents = [
  ['setup', 'Project setup'], ['execution', 'Execution paths'], ['wallets', 'Wallet compatibility'], ['wallet-builders', 'Build a wallet'], ['custom', 'Custom call tutorial'], ['sdk', 'Built-in action tutorial'], ['gateways', 'Trusted gateways'],
  ['actions', 'Supported actions'], ['api', 'HTTP API'], ['sponsorship', 'Sponsorship'], ['errors', 'Troubleshooting'],
]

const quoteRequest = `{
  "action": "quote",
  "order": {
    "payer": "<connected Mezo wallet address>",
    "kind": "swap",
    "source": "MEZO",
    "output": "MUSD",
    "amount": "5",
    "id": "<unique 0x-prefixed 32-byte hex ID>"
  }
}`

const serverExample = `import { createSatsRelayClient } from '@satsrelay/sdk'

const relay = createSatsRelayClient({
  apiKey: process.env.SATSRELAY_PROJECT_KEY,
})

// Expose these through authenticated routes in your app.
export const quote = (order) => relay.quote(order)
export const submit = (signed) => relay.submit(signed)
export const status = (hash) => relay.status(hash)`

const browserExample = `import { signQuote } from '@satsrelay/sdk'

const id = '0x' + Array.from(
  crypto.getRandomValues(new Uint8Array(32)),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('')

const order = {
  payer, id, kind: 'swap', source: 'MEZO',
  output: 'MUSD', amount: '5',
}
const prepared = await quoteThroughYourServer(order)

if (prepared.quote.mode !== 'project' || prepared.quote.amount !== '0') {
  throw new Error('SatsRelay sponsorship is unavailable.')
}

// Show the quote and wait for the user to confirm.
const signed = await signQuote(
  order,
  prepared,
  (data) => walletClient.signTypedData({ ...data, account: payer }),
  { trustedGateways },
)
const { hash } = await submitThroughYourServer(signed)`

const genericServer = `import { createSatsRelayClient } from '@satsrelay/sdk'

const relay = createSatsRelayClient({
  apiKey: process.env.SATSRELAY_PROJECT_KEY,
  chainId: 31611,
})

// Expose these through authenticated backend routes.
export const account = (owner) => relay.smartAccount(owner)
export const quoteCall = (order) => relay.quoteCall(order)
export const submitCall = (signed) => relay.submitCall(signed)
export const status = (hash) => relay.status(hash)`

const genericBrowser = `import { signSponsoredCall } from '@satsrelay/sdk'
import { encodeFunctionData, erc20Abi, toHex } from 'viem'

// Get this address from your backend and fund it before quoting.
const { address: smartAccount } = await accountThroughYourServer(owner)
const order = {
  execution: 'smart-account',
  payer: owner,
  target: tokenAddress,
  data: encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender, amountInBaseUnits],
  }),
  id: toHex(crypto.getRandomValues(new Uint8Array(32))),
}

const prepared = await quoteCallThroughYourServer(order)
if (prepared.smartAccount?.toLowerCase() !== smartAccount.toLowerCase()) {
  throw new Error('The quote returned a different smart account.')
}
// Display prepared.quote.amount (base units) and prepared.quote.symbol.
const signed = await signSponsoredCall(order, prepared,
  (data) => walletClient.signTypedData({ ...data, account: owner }),
  { chainId: 31611 },
)
const { hash } = await submitCallThroughYourServer(signed)`

export default function DocsPage() {
  return <main className="app-shell finance-shell docs-shell">
    <ProductHeader />
    <header className="product-heading">
      <h1>Developer documentation</h1>
      <p>Sponsor your app’s contract calls and use built-in actions on Mezo Mainnet and Testnet.</p>
    </header>
    <div className="docs-layout">
      <nav className="transfer-card docs-nav" aria-label="On this page">
        <h2>On this page</h2>
        <ul>{contents.map(([id, label]) => <li key={id}><a href={`#${id}`}>{label}</a></li>)}</ul>
      </nav>
      <article className="transfer-card docs-article">
        <section id="setup">
          <h2>Project setup</h2>
          <ol>
            <li><Link href="/projects/request">Create a project</Link> with a handle and password, then open the <Link href="/projects">Project Console</Link>.</li>
            <li>Under <strong>API keys</strong>, generate a key and save it as <code>SATSRELAY_PROJECT_KEY</code> on your backend. The full key is shown once. Revoke old keys from the same screen.</li>
            <li>Connect the user wallet to <strong>Mezo Mainnet</strong> (chain ID <code>31612</code>) or <strong>Mezo Testnet</strong> (chain ID <code>31611</code>). The wallet needs the input asset and must support EIP-712 typed-data signing.</li>
          </ol>
          <p><a href="/downloads/satsrelay-sdk-0.19.0.tgz" download>Download SDK v0.19.0</a> and install it in your project.</p>
          <pre><code>npm install ./satsrelay-sdk-0.19.0.tgz</code></pre>
        </section>

        <section id="execution">
          <h2>Choose how the app call executes</h2>
          <p>SatsRelay submits the sponsored transaction and pays Mezo’s BTC gas. The execution path determines the address your contract sees, where assets must be held, and what the wallet signs.</p>
          <div className="docs-table-wrap"><table>
            <thead><tr><th scope="col">Path</th><th scope="col">When to use it</th><th scope="col">Caller and signature</th></tr></thead>
            <tbody>
              <tr><td>Built-in swap or vault action</td><td>Your action is listed in Supported actions. Use <code>quote</code> and <code>signQuote</code>.</td><td>The supported adapter handles the action. For a swap, the gateway calls Mezo’s router and the connected wallet receives the output. The wallet signs typed data, including permits where required.</td></tr>
              <tr><td>Permit-based custom call</td><td>The target pulls a known ERC-20 input from its caller and sends a distinct ERC-20 output to the wallet. Use <code>execution: 'permit-call'</code> and <code>encodePermitCall</code>.</td><td>The gateway calls the target. The connected wallet receives the output and signs the call and input-token permit as typed data.</td></tr>
              <tr><td>Smart account</td><td>Your existing app contract accepts ordinary calls and can open its position under a separate user-owned account. Use <code>quoteCall</code> with <code>execution: 'smart-account'</code>.</td><td>The app sees the smart account as <code>msg.sender</code>. Regular MetaMask signs typed data as its owner. Assets, approvals, and positions belong to the smart account address.</td></tr>
              <tr><td>Trusted forwarder</td><td>Your existing contract already trusts the published SatsRelay ERC-2771 forwarder, and the call sends zero native BTC.</td><td>The app reads the original wallet through <code>_msgSender()</code>. The wallet signs the call and a token fee permit as typed data.</td></tr>
              <tr><td>Existing wallet address</td><td>Your action needs the connected wallet itself as caller and your wallet supports authorization for the SatsRelay EIP-7702 gateway.</td><td>The app sees the connected wallet. Supply a <code>signAuthorization</code> callback when the quote includes an authorization request. Wallet support varies.</td></tr>
            </tbody>
          </table></div>
          <p>Check whether the target uses <code>msg.sender</code>, an explicit beneficiary, or a signed order. A beneficiary parameter alone does not make a custom call part of the built-in swap adapter. Use <code>quoteCall</code> for custom calldata. If a position must stay at the original wallet address and both the wallet and contract lack a compatible authorization path, SatsRelay cannot relay that call as that address.</p>
          <p>Use <code>execution: 'permit-call-separate-fee'</code> when the input token supports EIP-2612 and the wallet pays the fee in another supported token. The quote can include <code>inputPermit</code> alongside <code>feePermit</code>. The SDK signs both as ordinary typed data.</p>
          <p>Use <code>execution: 'permit-call-multi-asset'</code> with <code>encodeMultiAssetPermitCall</code> for calls that spend up to four ERC-20 inputs and deliver measurable ERC-20 outputs. SatsRelay quotes fees in MEZO or MUSD and returns unused input to the wallet.</p>
          <p>Use <code>execution: 'nft-transfer'</code> and <code>encodeNftTransfer</code> to sponsor ERC-721 transfers. The collection must support a standard ERC-4494 permit or already approve the SatsRelay NFT gateway. Fees are quoted in MEZO or MUSD.</p>
          <p>Use <code>execution: 'forwarded-native'</code> with a positive <code>value</code> for a payable contract that trusts the SDK’s <code>sponsoredNativeForwarders[chainId]</code>. SatsRelay supplies both BTC value and gas. Show the user the native value and the maximum token charge, which covers both.</p>
          <p>Generic paths are available on Mezo Mainnet and Testnet. Other chains are outside the current SDK scope. The SDK pins the per-chain factories, forwarders, and delegated gateways. Use the same chain ID in the server client, the wallet, and <code>signSponsoredCall</code>.</p>
        </section>

        <section id="wallets">
          <h2>Wallet compatibility</h2>
          <p>ERC-2771 support lives in the destination contract. A compatible EOA wallet signs the request as EIP-712 typed data. The target has to trust the published forwarder and use its forwarded sender for account-sensitive logic. Verify both the action signature and any token permit the route requires. <a href="https://eips.ethereum.org/EIPS/eip-2771">ERC-2771 specification</a></p>
          <p>EIP-7702 attaches contract code to the existing EOA address. SatsRelay’s delegated route requires an explicit authorization for the listed SatsRelay gateway, scoped to the chain and current account nonce. A wallet's batching or paymaster capability does not supply this signature. <a href="https://eips.ethereum.org/EIPS/eip-7702">EIP-7702 specification</a></p>
          <div className="docs-table-wrap"><table>
            <thead><tr><th scope="col">Wallet or signer</th><th scope="col">What is documented</th><th scope="col">SatsRelay integration</th></tr></thead>
            <tbody>
              <tr><td>MetaMask browser EOA</td><td>EIP-712 signing. MetaMask also offers wallet-managed batching on listed networks, which do not currently include Mezo. <a href="https://docs.metamask.com/metamask-connect/evm/guides/send-transactions/batch-transactions/">MetaMask batching</a></td><td>Use typed-data permit or forwarder routes. For Testnet NFT approvals, use the funded approval route where needed.</td></tr>
              <tr><td>Viem local account or wallet-controlled signer</td><td>Viem exposes raw EIP-7702 authorization for local accounts. <a href="https://viem.sh/docs/eip7702/signAuthorization">Viem signing reference</a></td><td>Pass the wallet’s explicit authorization signer to enable the delegated route. Verify consent for the chain and gateway.</td></tr>
              <tr><td>MetaMask Embedded Wallets</td><td>MetaMask documents a configured smart-account flow and a separate quickstart using a local signer. <a href="https://docs.metamask.com/smart-accounts-kit/get-started/smart-account-quickstart/eip7702/">MetaMask EIP-7702 quickstart</a></td><td>Validate custom-chain support and the ability to sign for the SatsRelay gateway before enabling delegated calls.</td></tr>
              <tr><td>Privy embedded wallets</td><td>Privy documents raw EIP-7702 authorization signing. <a href="https://docs.privy.io/recipes/react/eip-7702">Privy signing guide</a></td><td>Confirm the embedded signer can authorize the published gateway and nonce on the chosen Mezo network.</td></tr>
              <tr><td>Ledger Ethereum app</td><td>The device has an opt-in EIP-7702 signing setting. <a href="https://support.ledger.com/article/360009576554-zd">Ledger smart-account setting</a></td><td>The connected wallet or connector still needs to expose the authorization signer. Test the exact device and connector on Mezo.</td></tr>
              <tr><td>Phantom gasless EVM swaps</td><td>Phantom documents a wallet-managed EIP-7702 flow that delegates to Alchemy. <a href="https://help.phantom.com/articles/understanding-gasless-evm-transactions-in-phantom-53467684967443">Phantom gasless transactions</a></td><td>Do not infer SatsRelay authorization or Mezo chain support from that feature.</td></tr>
              <tr><td>Safe or another contract wallet</td><td>Contract accounts can validate signatures through ERC-1271. <a href="https://docs.safe.global/sdk/protocol-kit/guides/signatures">Safe signature guide</a></td><td>Current SatsRelay typed-data gateways expect a recoverable EOA signature. An existing ERC-1271 account needs a compatible execution integration.</td></tr>
            </tbody>
          </table></div>
          <p>This table describes documented capabilities. Verify the exact wallet version, connection method, Mezo network, and account type before advertising support. <code>readWalletCallCapabilities</code> queries wallet-native batching and paymaster capability. Use <code>preflightCall</code> with the capabilities of the signer you actually have.</p>
        </section>

        <section id="wallet-builders">
          <h2>Build a wallet with SatsRelay</h2>
          <ol>
            <li>Keep the project API key on your service. Keep user keys in the wallet or its signing infrastructure. Send only the signed payload to your backend for submission.</li>
            <li>Ask your backend for a quote and verify the connected account and chain. Show the action, recipient, asset amounts, and maximum token charge. When an upgrade is needed, get separate consent to authorize the named delegation contract. The delegation can persist after the call.</li>
            <li>For a browser provider, use <code>createSatsRelayWalletSigner</code>. It checks the active account and chain and verifies the returned signature. For your own local or embedded signer, connect the wallet signing methods directly. Pass an explicit <code>authorizeDelegation</code> callback only if you can produce the chain-specific EIP-7702 signature.</li>
            <li>Submit with <code>submitCall</code> and use <code>status</code> to show pending, confirmed, or failed. Keep request IDs stable on retries. For a wallet-wide approval or new chain capability, recheck the active address and network before signing another quote.</li>
          </ol>
          <p>Use <code>createSatsRelayAccountRpc</code> from your backend for existing contract wallets. <code>verifyContractSignature</code> checks an ERC-1271 signature against a deployed account on the selected Mezo network. For sponsored execution from a deployed ERC-1271 wallet, use <code>execution: 'contract-wallet'</code> when the network has a configured contract wallet forwarder. The target must trust that forwarder and the wallet needs a fee-token allowance for it. Pass the independently configured address as <code>contractWalletForwarder</code> to <code>signSponsoredCall</code> and use your contract wallet signer.</p>
          <p>For ERC-4337, send JSON-RPC 2.0 requests to <code>/api/v1/erc4337/31611</code> on Testnet or <code>/api/v1/erc4337/31612</code> on Mainnet. Discover the supported EntryPoint, obtain paymaster stub data, estimate the user operation, get final paymaster data, sign the operation in the wallet, submit it, and poll the receipt. Both bundling and paymaster sponsorship require configured upstream services for the selected network. Each enabled project needs policy-restricted upstream credentials. SatsRelay pins EntryPoint v0.7 on both Mezo networks and sends an empty paymaster context so clients cannot select an upstream policy. The upstream paymaster applies its configured spending and fee terms. <a href="https://eips.ethereum.org/EIPS/eip-7769">Bundler RPC</a> · <a href="https://eips.ethereum.org/EIPS/eip-7677">Paymaster RPC</a></p>
        </section>

        <section id="custom">
          <h2>Tutorial: Sponsor a call to an existing contract</h2>
          <ol>
            <li>Use your app’s ABI to encode the intended call. For wallet-specific state, read and display balances and positions for the address that will execute it.</li>
            <li>For a smart account, get its address from your backend using <code>relay.smartAccount(owner)</code>. It can receive tokens before deployment. Fund that address with a supported fee token and the assets the action needs. The first successful sponsored call deploys it if necessary.</li>
            <li>Quote the exact order, display the target, action, and maximum token fee, then ask the wallet to sign. Submit through your backend and poll the returned hash until confirmed or reverted.</li>
          </ol>
          <h3>Backend handlers</h3>
          <pre><code>{genericServer}</code></pre>
          <p>Call <code>preflightCall(order, {'{ canSignAuthorization: false }'})</code> on your backend for wallets limited to typed data. It returns the prepared quote and a readiness result before signature prompts. Use <code>execution</code> to show the caller and signature requirements. Use <code>costs</code> to show sponsored BTC gas, the maximum token charge, native value, and declared token commitments. The app supplies any protocol fee details separately.</p>
          <h3>Wallet signing</h3>
          <pre><code>{genericBrowser}</code></pre>
          <p>The sample approves a spender from the smart account. A router that needs this allowance can then be called in a separate order. Use a new 32-byte ID for each distinct call. Amounts embedded in calldata and optional <code>value</code> use base units. In the smart-account path, native value is taken from the smart account.</p>
        </section>

        <section id="sdk">
          <h2>Tutorial: Use a built-in action</h2>
          <h3>On your server</h3>
          <p>Authenticate your own users, check that each request belongs to the user’s wallet, and apply request limits before calling SatsRelay.</p>
          <pre><code>{serverExample}</code></pre>
          <h3>In the browser</h3>
          <p>Use a connected wallet client and configure <code>trustedGateways</code> with the published addresses below. The functions ending in <code>ThroughYourServer</code> call the authenticated routes you create in your app.</p>
          <pre><code>{browserExample}</code></pre>
        </section>

        <section id="gateways">
          <h2>Trusted gateways</h2>
          <p>Pin the Mezo Mainnet gateway addresses in your integration. The SDK checks the quote against this allowlist before asking the wallet to sign.</p>
          <pre><code>{`const trustedGateways = [
  '0xe38bda8bb586704c617676bb2b240f78f3edd098', // swaps
  '0xce8bcb4ac94f4b8b23435c6d932fb1c593d56bf2', // vaults
] as const`}</code></pre>
        </section>

        <section id="actions">
          <h2>Supported actions</h2>
          <p>For Testnet, set <code>chainId: 31611</code> in both <code>createSatsRelayClient</code> and the options passed to <code>signQuote</code>. Pin the Testnet swap gateway <code>0xc0b19cdf713811eb8f494a3560a8768c99e1703a</code> for swaps involving MEZO and <code>0x589611af365490f0ec0028cc0fb6890a62104f50</code> for the other Testnet swaps. Raw HTTP callers include <code>chainId</code> in quote, submit, and status requests.</p>
          <p>Testnet supports basic pool swaps among BTC, MEZO, MUSD, mUSDC, and mUSDT for the asset pairs listed above. Savings deposits and withdrawals use the Testnet savings gateway <code>0xc4e974ecb63efc43866ea713e034f7ebd50e27cf</code>. Lending is available on Mainnet.</p>
          <h3>Mainnet actions</h3>
          <div className="docs-table-wrap"><table>
            <thead><tr><th scope="col">Action</th><th scope="col">Input</th><th scope="col">Output</th></tr></thead>
            <tbody>
              <tr><td><code>swap</code></td><td colSpan={2}>Use two different symbols from BTC, MUSD, mUSDC, and mUSDT, or swap MEZO and MUSD in either direction.</td></tr>
              <tr><td><code>deposit</code></td><td>MUSD</td><td>sMUSD</td></tr>
              <tr><td><code>withdraw</code></td><td>sMUSD</td><td>MUSD</td></tr>
              <tr><td><code>lend</code></td><td>mUSDC</td><td>lendingShares</td></tr>
              <tr><td><code>redeem-lending</code></td><td>lendingShares</td><td>mUSDC</td></tr>
            </tbody>
          </table></div>
          <p>Send <code>order.amount</code> as a positive decimal string in display units. mUSDC and mUSDT use 6 decimals. The other listed assets use 18. Withdrawals and redemptions take the number of shares to spend.</p>
        </section>

        <section id="api">
          <h2>HTTP API</h2>
          <p>Send each action as JSON to <code>POST https://satsrelay.vercel.app/api/v1/defi</code> with <code>Authorization: Bearer &lt;project API key&gt;</code> and <code>Content-Type: application/json</code>. Keep those headers on your backend.</p>
          <h3>Custom contract calls</h3>
          <p>Use <code>smart-account</code> with <code>owner</code> to look up a smart account. Use <code>quote-call</code> with <code>order</code> to get the signing payload. Submit with <code>submit-call</code> and the result of <code>signSponsoredCall</code>, including <code>feePermit</code> or <code>authorization</code> when required. Set <code>chainId</code> explicitly on every request, including status.</p>
          <h3>Built-in action quote</h3>
          <pre><code>{quoteRequest}</code></pre>
          <p>HTTP <code>200</code> returns the signing payloads in <code>typedData</code>, <code>permits</code>, and optional <code>forward</code>, together with action calldata and the quote. <code>expected</code> and <code>minimum</code> are output amounts in base units. Show the fee and minimum before signing. Use <code>quote.expires</code> as the deadline in Unix seconds.</p>
          <h3>Submit</h3>
          <pre><code>{`const body = { action: 'submit', ...signed }
 // signed contains order, quote, minimum, signature, permits,
 // and forwardNonce and forwardSignature when required.`}</code></pre>
          <p>Keep the original order and quote fields. HTTP <code>202</code> returns <code>{'{ hash }'}</code> when the relay accepts the submission. For a network timeout, retry the same signed payload while the quote is valid so the relay can return the existing hash if it already reserved the transaction.</p>
          <h3>Relayer funding</h3>
          <p>Call <code>relay.sponsorHealth()</code> from your backend to check the current relayer BTC balance and low-funding status on your selected chain.</p>
          <h3>Status</h3>
          <pre><code>{'{ "action": "status", "hash": "<transaction hash>" }'}</code></pre>
          <p>HTTP <code>200</code> returns <code>unconfirmed</code> while no receipt is available, <code>confirmed</code> when the transaction succeeds, or <code>reverted</code> when it fails. Receipt responses include <code>blockNumber</code>. Poll with backoff. When present, <code>billing</code> reports gas accounting, including <code>chargeWei</code> once settled. Successful generic calls can include <code>serviceFee</code> with the token address and the collected and unused amounts in base units. If a receipt is missing, polling can rebroadcast the same signed transaction while the original quote is valid. <code>broadcastRetry</code> shows when the retry window expires. An expired retry window with no receipt still means the outcome is unconfirmed.</p>
        </section>

        <section id="sponsorship">
          <h2>Sponsorship and activity</h2>
          <p>SatsRelay pays BTC gas. Built-in project-sponsored quotes can return <code>mode: project</code> and amount <code>0</code>. Generic quotes return a maximum user fee in base units of the quoted token. SatsRelay selects MEZO, MUSD, or the supported token the call targets based on balance. The gateway charges metered execution plus its gas overhead allowance at the quoted rate with a 10 basis point margin. The unused portion stays in the paying account.</p>
          <p>Project-specific controls and new deposits are paused. Paid generic calls use the signed maximum, Mezo’s block gas limit, and the relayer’s available BTC. Built-in sponsored actions use service spending limits. The console lists recent sponsored transactions, their status, gas cost, and links to the Mezo explorer. Projects can still verify earlier deposits.</p>
          <p>The hosted API allows up to 30 requests per minute per project, shared across its keys and across quote, submit, and status requests.</p>
        </section>

        <section id="errors">
          <h2>Troubleshooting</h2>
          <dl className="docs-errors">
            <dt><code>400</code> Invalid request</dt><dd>Check the action, supported asset pair, amount, hash, and original signed quote fields.</dd>
            <dt><code>401</code> Authentication failed</dt><dd>Check the server-side Bearer key and confirm that it is active in the Project Console.</dd>
            <dt><code>409</code> Sponsorship unavailable or quote expired</dt><dd>Request a fresh quote if the deadline passed. Ask the user to review and sign the new quote. If sponsorship is unavailable, show the returned message.</dd>
            <dt><code>422</code> Call cannot be simulated or funded</dt><dd>Check the execution account’s token balance and approvals, the target ABI, and any protocol preconditions. A smart-account fee balance must be at the smart-account address.</dd>
            <dt>Fund an NFT approval on Mezo Testnet</dt><dd>Use <code>quoteNftApprovalGas</code> and <code>signNftApprovalGas</code> to pay in a supported token. Once funding confirms, <code>sendFundedNftApproval</code> sends the exact approval from the owner’s wallet. Wait for its receipt before sending the deposit. Show the maximum token charge before signing. If the user cancels the approval, the funded BTC stays in their wallet.</dd>
            <dt>MetaMask and NFT approvals on Mezo</dt><dd>Use <code>readWalletCallCapabilities</code> to check wallet-native batching for the selected chain. Atomic batching alone does not provide gas sponsorship or an authorization for the SatsRelay gateway. The MetaMask Smart Accounts Kit quickstart is for embedded or locally controlled signers. For an NFT without a permit or trusted forwarder, the owner must submit approval from its address, or grant wallet authorization that lets a relayer do so. If approval already exists, skip it and sponsor the deposit.</dd>
            <dt>Wallet cannot sign EIP-7702</dt><dd>Use smart-account execution if the app can use a separate address. If the contract already trusts the SatsRelay forwarder, use a zero-native-value call with its typed-data fee permit.</dd>
            <dt>Hash returned without a receipt</dt><dd>Poll status on the same chain with backoff. An accepted submission can remain unconfirmed while broadcast or settlement is pending.</dd>
            <dt><code>429</code> Rate limit or relay busy</dt><dd>Back off before retrying and reduce status polling frequency.</dd>
            <dt><code>503</code> Service temporarily unavailable</dt><dd>Retry with backoff. If the quote expires, request a new one.</dd>
          </dl>
        </section>
      </article>
    </div>
  </main>
}
