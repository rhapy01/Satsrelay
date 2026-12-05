# SatsRelay SDK

Integrate sponsored Mezo swaps, MUSD savings deposits and withdrawals, and mUSDC lending deposits and withdrawals. The SatsRelay relayer pays BTC gas for eligible project API actions. Connect your wallet to the network selected for your client.

## Server

Install the supplied package with `npm install ./satsrelay-sdk-0.19.0.tgz`. Keep the project key on your server. Authenticate your own users and apply your own request limits to the routes that call SatsRelay.

```js
import { createSatsRelayClient } from '@satsrelay/sdk'

const relay = createSatsRelayClient({ apiKey: process.env.SATSRELAY_PROJECT_KEY })
// Call from your own authenticated server routes.
const prepare = (order) => relay.quote(order)
const submit = (signedOrder) => relay.submit(signedOrder)
const check = (hash) => relay.status(hash)
```

## Browser

Build an order using the connected wallet address, a fresh random 32-byte hex ID, and a decimal string for the amount. Get a quote through your server. Display its output, minimum, fee token and fee before asking the user to sign. The quote returns raw token units and an expiry in Unix seconds. Preserve the quote fields when submitting. Configure trustedGateways with the verified SatsRelay contract addresses for your deployment. Obtain these independently of quote responses.

```js
import { signQuote } from '@satsrelay/sdk'

const order = { payer, id, kind: 'swap', source: 'MEZO', output: 'MUSD', amount: '5' }
const quote = await prepareThroughYourServer(order)
// Display the quote and wait for the user to confirm before continuing.
const signed = await signQuote(order, quote, (data) =>
  walletClient.signTypedData({ ...data, account: payer }), { trustedGateways })
const { hash } = await submitThroughYourServer(signed)
```

Use `deposit` for MUSD → sMUSD, `withdraw` for sMUSD → MUSD, `lend` for mUSDC → lendingShares, and `redeem-lending` for lendingShares → mUSDC.

## HTTP API

Send JSON to `POST /api/v1/defi` with `Authorization: Bearer <project key>`. Supported bodies are `{ action: "quote", order }`, `{ action: "submit", ...signed }`, and `{ action: "status", hash }`. Submit returns HTTP 202 and a hash. Status returns `confirmed` when a successful receipt exists, `reverted` when the receipt records failure, or `unconfirmed` when no receipt is available. If a quote expires or fee coverage changes, request a fresh quote and have the user sign again.

## Operator setup

Set `SATSRELAY_PROJECT_KEY_HASHES` on your SatsRelay server to a comma-separated list of SHA-256 hex digests of issued keys. Issue 32 random bytes encoded as base64url or hex and send the raw key privately to each project. Use `baseUrl` when targeting your own deployment. The hosted API allows 30 requests per minute per project, shared across its keys. Deploy Redis for a shared limit across server instances. A server without Redis uses a local limit only. For development use the existing local Mezo fork suite in `scripts/test-sponsored-payment.mjs`. The package uses the SatsRelay sponsor configured on the server. Deploy all instances sharing that sponsor with the same Redis backend so they coordinate broadcasts.

## Project sponsorship

A quote with `quote.mode === 'project'` and `quote.amount === '0'` is covered by SatsRelay. The hosted API returns an error when it cannot sponsor the request. Check transaction status using the same chain selection as the original quote.

## Mezo Testnet

For basic pool swaps on chain 31611, pass `chainId: 31611` to the server client and the browser signing options. Pin `0xc0b19cdf713811eb8f494a3560a8768c99e1703a` for swaps involving MEZO and `0x589611af365490f0ec0028cc0fb6890a62104f50` for the other Testnet swaps. Use BTC, MEZO, MUSD, mUSDC, or mUSDT. For Testnet savings deposits and withdrawals, pin gateway `0xc4e974ecb63efc43866ea713e034f7ebd50e27cf`. Lending is available on Mainnet.

## Sponsor a call to your app contract

Use the same project key on either Mezo network. On your backend, call
`relay.quoteCall({ payer, target, data, id, value: '0' })`. Supply the user wallet,
your contract address, ABI-encoded calldata, and a unique 32-byte request ID.
Optional native value is in wei and comes from the execution account. SatsRelay pays BTC gas. ERC-2771 and permit-based calls require zero native value.

In the wallet flow, call `signSponsoredCall(order, quote, signTypedData, { chainId, signAuthorization })`.
To use MetaMask typed-data signing for an app contract, configure its ERC-2771 context to trust
`sponsoredCallForwarders[chainId]` and use `_msgSender()` in the contract.
The API automatically detects the trusted forwarder for calls with zero native value.
The wallet signs the call and fee permit using its typed-data signer. Contracts using
direct caller semantics can use the EIP-7702 callback when the wallet supports it.
Keep the project key on the backend.

Submit the signed result from your backend using `relay.submitCall(signed)`.
Use `relay.status(hash)` to check settlement. The target contract sees the user
wallet as its caller. SatsRelay quotes the service fee in MEZO, MUSD, or the supported token targeted by the call. It selects a token automatically and the wallet signs a maximum fee. The gateway calculates the charge from metered execution gas and an overhead allowance. The unused portion stays in the sender’s wallet. The gas estimate includes a 10 basis point margin.

## Use a regular MetaMask wallet with an unmodified contract

On your backend, call `relay.smartAccount(owner)` to get the deterministic account
address owned by the connected wallet. Fund that address with a supported fee token
and any assets the app call needs. Existing balances, approvals, and positions at
the owner's original address stay there.

Set `execution: 'smart-account'` on the call order and pass the owner address as
`payer`. The connected wallet signs with `signSponsoredCall` and its ordinary
typed-data signer. The app contract sees the smart account address as its caller.
The first sponsored call deploys the account if needed.

This path uses the SatsRelay relayer. The owner can also deploy the account through
`deployAccount(owner)` on the factory and execute directly if they pay network gas.

## Permit-based calls from a regular wallet

Use `execution: 'permit-call'` and set the order's `data` using
`encodePermitCall({ inputToken, inputAmount, outputToken, minimumOutput, calldataToTarget })`.
Encode the target call with the connected wallet as the recipient. The target must
pull the full input from the gateway and deliver at least the minimum output to
the connected wallet. Use distinct ERC-20 input and output tokens. The supported
input token must support EIP-2612 and covers the fee in addition to the input amount.
The wallet signs the call and the combined permit through `signSponsoredCall`.

Use execution mode `permit-call-separate-fee` for permit-enabled inputs such as PT or YT. SatsRelay automatically quotes an eligible fee token. If the fee token differs from the input, the SDK collects separate typed-data signatures for the exact input and maximum fee. The original wallet receives the output.

Use `execution: 'permit-call-multi-asset'` with `encodeMultiAssetPermitCall({ inputs, outputs, calldataToTarget })` for one to four distinct ERC-20 inputs and outputs. Each entry is `{ token, amount }` in base units. Input amounts are maxima and require EIP-2612. Output amounts are minimum balance increases at the original wallet. The gateway resets target allowances and returns unused input tokens. Fee payment uses MEZO or MUSD.

To sponsor an ERC-721 transfer, set `execution: 'nft-transfer'`, use the collection as the target, and encode `data` with `encodeNftTransfer({ tokenId, recipient })`. The NFT must support ERC-4494 with a name/version-1 signing domain or already approve `sponsoredNftTransferGateways[chainId]`. The SDK signs the NFT permit when required, the call, and a MEZO or MUSD fee permit. This mode transfers the NFT and verifies ownership at the recipient.

For a payable ERC-2771 target that trusts `sponsoredNativeForwarders[chainId]`, set `execution: 'forwarded-native'` and supply a positive `value` in BTC wei. SatsRelay sends that BTC from the relayer, pays network gas, and collects the quoted-rate token equivalent of the contract value and metered gas, including the 10 bps margin. The quote contains `nativeValueWei` and a maximum token charge. Display both before signing. Normal zero-value forwarding uses the existing forwarder.

Use `relay.preflightCall(order, { canSignTypedData, canSignAuthorization })` before prompting the wallet. The prepared quote includes the caller, signatures, gas budget, maximum user charge, native value, and declared asset amounts when supported by the server. After confirmation, `status` reports the actual BTC gas paid and any on-chain token fee settlement. Use `relay.sponsorHealth()` to check relayer funding on the selected chain.

`readWalletCallCapabilities(provider, owner, chainId)` probes EIP-5792 without a signing prompt. Atomic batching, paymaster support, and a raw EIP-7702 authorization signer are separate capabilities. A wallet advertising batching does not make SatsRelay a wallet paymaster.

For the Mezo Testnet NFT approval fallback, use `quoteNftApprovalGas({ payer, collection, spender, tokenId, id })`. When funding is required, show the user the maximum token charge, call `signNftApprovalGas`, and submit its signed call with `submitCall`. Wait for the funding receipt and call `sendFundedNftApproval` with the connected wallet provider. Wait for the wallet approval receipt before quoting the deposit. The funding receipt must match the requested NFT and spender. The token charge settles when BTC is delivered, and unused BTC remains in the wallet if the approval is cancelled.

Wallet apps can use `createSatsRelayWalletSigner({ provider, owner, chainId, authorizeDelegation })` for EIP-1193 browser providers. Pass its capability flags to backend preflight, and use its signers with the SDK. The optional delegation callback must sign the exact Mezo chain, gateway and nonce. The browser adapter exposes ordinary EOA typed-data signing by default. Read the [wallet integration guide](https://satsrelay.vercel.app/docs#wallet-builders) for current wallet and contract boundaries.

For wallet backends, use createSatsRelayAccountRpc with the project key and an explicit Mezo chain ID. The request method submits single JSON-RPC requests to the configured bundler or paymaster. verifyContractSignature checks ERC-1271 for a deployed account. Wallet providers should sign UserOperations in the wallet and keep the project key on their backend.
