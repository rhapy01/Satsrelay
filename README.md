# SatsRelay

Gas sponsored MEZO and MUSD transfers on Mezo Testnet and Mainnet. The sender signs the exact token, recipient, amount, service fee, nonce, and expiry. A configured relayer submits that signed transfer and pays the network fee in BTC.

## Networks

- **Testnet** (default): chain ID `31611`, BTC is test currency.
- **Mainnet**: chain ID `31612`, transfers move real assets. The app requires an explicit acknowledgement before enabling a Mainnet send. Users only select the network in the UI; they do not configure environment variables.

The app uses ERC-2612 token permits: the user signs the exact token allowance off-chain, then the relayer submits the permit and transfer atomically. No wallet authorization or native BTC is needed from the sender.

## Run locally

1. Install dependencies with `pnpm install`.
2. Copy `.env.example` to `.env` and put the shared EVM private key in `ALL_PRIVATE_KEYS` (64 hex characters, with or without `0x`).
3. Fund that wallet with Testnet BTC and deploy using `pnpm deploy:testnet`. The script saves the Testnet delegate address to `.env` automatically.
4. Start the app with `pnpm dev`, connect a wallet holding the transfer token plus its platform fee, and send a Testnet transfer.

The relay quotes the service fee from the BTC gas budget plus a 10 basis point (0.10%) margin. The sender signs the exact fee, and the relayer checks the signed fee against simulated gas and current market prices before broadcasting. The recipient receives the full amount.

## Enable Mainnet

Deploy Mainnet with the same `.env` key using `pnpm deploy:mainnet`. That wallet needs real BTC on Mainnet; the script saves the Mainnet delegate address automatically. The same key/address is used as the relayer on both chains, and each delegate sends service fees to that wallet. Mainnet appears in the UI network selector; users do not need chain-specific environment variables. Fund the shared wallet on each chain to sponsor that chain's gas. Since this key controls both networks' relayer funds, keep it in the server's secret store and out of source control.

Mainnet token defaults are the official MEZO token (`0x7B7c000000000000000000000000000000000001`) and MUSD (`0xdd468a1ddc392dcdbef6db6e34e89aa338f9f186`). Testnet defaults are set in `lib/mezo.ts`. The API checks the deployed delegate configuration, token code, relayer fee recipient, and available relayer BTC before advertising a network as ready.

Never commit private keys or reuse a Testnet key on Mainnet. The sample API limiter is process-local; use a shared persistent limiter and operational spend controls before exposing a production relayer to public traffic.

## Sponsored avBTCm and avMEZOm in SatsRelay

Select Mezo Mainnet and choose avBTCm or avMEZOm. SatsRelay pays the BTC network fee from its existing server-side relayer wallet. On Mainnet, SatsRelay picks the fee asset automatically from the connected wallet’s balances. MEZO and MUSD sends keep their existing permit flow when the same-asset fee is affordable. For Aurove sends and other fallbacks, the app checks MEZO, MUSD, then the asset being sent, and shows the selected fee before signing. Quotes convert BTC cost to the fee asset at current reference prices. MEZO and avMEZOm use a fresh MEZO/BTC market price, BTC and avBTCm use BTC units, and supported stablecoins use Mezo Pools quotes into BTC. The optional COINGECKO_DEMO_API_KEY setting supplies an API key for price requests. The quote expires after 90 seconds, and its amount and token are included in the wallet signature. The recipient receives the full entered amount, and the fee goes to the relayer in the same transaction.

Aurove transfers and transfers paid for with a different fee asset use the signed gateway flow. Existing same-asset MEZO and MUSD transfers use their original relay. The first gateway transfer from a previously undelegated account requires a wallet that exposes EIP-7702 authorization signing to the app. Ordinary injected wallet connections can lack this capability. SatsRelay declines unsupported wallets and accounts delegated to another implementation. An installed SatsRelay delegation persists on Mezo until the user rotates or clears it, and every transfer still requires a separate signature.

Deploy the version 2 gateway separately from the legacy transfer delegate using `node --env-file=.env scripts/deploy-sponsored-payment.mjs`, with a funded `SPONSORED_PAYMENT_DEPLOYER_KEY`. Set the reported `SPONSORED_PAYMENT_GATEWAY_MAINNET` address on the app server. Keep the deployment key outside the app runtime. The app server uses the existing `ALL_PRIVATE_KEYS` wallet as sponsor. Optionally set `SATSPAY_MEZO_RPC_URL` and `AUROVE_MAX_GAS_COST_WEI` to specify the RPC and the maximum gas cost per transfer. The app enforces process-local submission limits. Use shared spend controls for multiple instances.

### Verify against a local Mainnet fork

Start `anvil --port 18545 --chain-id 31612 --hardfork prague --fork-url https://mezo-mainnet.boar.network --fork-block-number 13623434`, then run `node --experimental-transform-types scripts/test-sponsored-payment.mjs`. The test uses the actual Aurove contracts on the fork and ephemeral sponsor, payer and recipient accounts.



## Sponsored swaps and MUSD savings

Open **Swap & save** in the app. This release integrates Mezo's basic pool router for BTC, MUSD, mUSDC, and mUSDT, with MUSD as an intermediate hop when needed. MEZO ↔ MUSD uses Mezo’s concentrated-liquidity router. Every supported swap uses ERC-2612 token permissions, including routes through the basic router. A compatible wallet signs the swap and one permission per token spent. Deploy the dedicated permit swap contract with the deploy-permit-swap script and set PERMIT_SWAP_ALL_ROUTES_MAINNET to its verified address. Other DeFi actions still use the sponsored account gateway. The quote simulates the sponsored swap on Mezo to measure output and gas, then adds a 2% gas-use buffer and the 10 basis point service margin. The signed swap is simulated again before the relay broadcasts it. It also integrates MUSD deposits and sMUSD withdrawals through the MUSD Savings Vault, plus mUSDC supply and share redemption through Mezo's Morpho USDC Lending Vault. Lending withdrawals depend on available vault liquidity. The review shows a short-lived quote, the fee asset and amount, and the minimum output. Swaps use a 0.5% slippage tolerance.

SatsRelay checks MEZO, then MUSD, then the swap input asset for an affordable service fee. The fee uses a route-specific gas budget and the same 10 basis point margin. Savings and lending-share withdrawals require MEZO or MUSD for the fee. The sponsor pays gas in BTC. The original wallet supplies the input asset. An exact action signature binds the target, call data, input, minimum output, fee, and expiry. The gateway checks the wallet's output balance before collecting the fee, so a reverted action charges no service fee. Only the configured router and savings vault actions are generated by the relay.

Deploy the updated gateway with the existing deployment script and update `SPONSORED_PAYMENT_GATEWAY_MAINNET`. The new gateway retains transfer support. Wallets already delegated to an older gateway need to clear the old delegation before authorizing the new gateway. The optional `DEFI_MAX_GAS_COST_WEI` setting caps sponsor cost per DeFi action and defaults to 1500000000000. The same sponsor and submission limits apply to transfers and DeFi actions.


## Project console

Open `/projects/request` to create a project using a handle and password. Signup opens the Project Console immediately. Use the handle and password for later sign-ins. The console session expires after eight hours.

Generate or revoke API keys in the Project Console. Use them from your backend. The full key is shown once when generated. All keys for a project use the same budget and sponsorship policy. New projects start with an empty budget.

Projects with keys from before password login can claim their existing project once from the signup form to carry over their budget and settings. The old key continues to work for API calls.

The existing sponsorship policy defines the actions and maximum per-action cap granted to the project. The console can pause sponsorship and adjust rules within those limits. Changes apply to new quotes and are checked again at submission.

Set `SATSRELAY_FUNDING_ADDRESS` to a Mezo native BTC treasury address controlled by SatsRelay, preferably an ordinary wallet address that can accept transfers with data. The console attaches a project-specific tag to each wallet transfer. Verification checks the amount, destination, tag, successful receipt, and 12 Mezo confirmations, then atomically credits the budget once per transaction. Use the in-console send flow and keep the deposit hash. Reconcile treasury balances with the BTC relayer as part of operations.

## SatsRelay ERC-4337 token paymaster

The ERC-4337 backend can sign its own Mezo EntryPoint v0.7 paymaster quotes.
Register the project, configure its bundler, and configure the network's token
paymaster address, quote signer key, and maximum native gas cost in wei. Deploy
with node scripts/deploy-token-paymaster.mjs <chainId> <MEZO-address> <MUSD-address>.
The operator funds the paymaster's EntryPoint deposit and adds stake. Use a
bundler configured to accept the paymaster's validation-time ERC-20 transfer.

The account approves the paymaster for MEZO or MUSD before requesting final
paymaster data. The quote returns the maximum token charge. The contract reserves
that amount. After the bundle confirms, the operator runs
node scripts/settle-token-paymaster.mjs <chainId> <bundle-hash> <user-operation-hash>.
Settlement uses the exact native gas debit from EntryPoint's UserOperationEvent.
The settlement event identifies the UserOperation and project. The paymaster
returns excess tokens automatically and records a claimable balance if the
transfer fails. If settlement is missed, anyone can call releaseExpired after
the refund delay and the wallet receives the full reservation. The operator
withdraws collected fees through claim. Shared Redis reserves outstanding quote
exposure against both the deposit and a per-project limit. The quote must be
reviewed before the account signs the UserOperation.

For automated ERC-4337 settlement, schedule one instance per network of
node scripts/run-paymaster-settlement.mjs <chainId> <checkpoint-path> <first-block>.
Use persistent storage for the checkpoint and start at the paymaster deployment block.
The worker scans confirmed EntryPoint events and resumes from its checkpoint.

The default settlement budget is 86,000 gas, rounded from an 85,859-gas
MUSD automatic-refund settlement on a Mezo Mainnet fork. Override it with
SATSRELAY_PAYMASTER_SETTLEMENT_GAS after measuring the deployment. Run
node scripts/calibrate-paymaster-settlement.mjs against a local Mezo fork
to check the fee split and record settlement gas.
