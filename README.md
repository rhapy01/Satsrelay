# SatsRelay

SatsRelay pays Mezo’s BTC network fee when a transaction is relayed. The user signs the transaction and pays the quoted service fee in a supported token. Developers can connect their Mezo apps with the SatsRelay SDK.

## What’s in this repository

- **SatsRelay app:** `/transfer` sends MEZO and MUSD on Mezo Mainnet and Testnet. Mainnet also supports avBTCm and avMEZOm. The app quotes the service fee and selects a fee token based on the wallet’s balances.
- **Swap and DeFi app:** `/swap` supports Mainnet swaps, MUSD savings deposits and withdrawals, and mUSDC lending deposits and withdrawals. Testnet action support is listed in the developer docs.
- **Developer SDK:** [`@satsrelay/sdk` v0.19.0](packages/satsrelay-sdk/README.md) connects a project backend to SatsRelay. It supports built-in actions and sponsored calls to app contracts. The user signs in their wallet; SatsRelay’s relayer pays BTC gas.
- **Project Console:** create a project, generate or revoke API keys, and review integration activity. API keys authenticate the SDK; keep them on your backend.

## Fee and project status

The user-paid route quotes a service fee in a supported token. SatsRelay pays the underlying BTC network fee. The fee token is selected from the assets supported by the action and the user’s available balances; it is not guaranteed to be the token used by the action.

Project-specific sponsorship policies, project billing, and new project deposits are paused. Projects do not need to deposit BTC to connect through the SDK. The console retains older policy and balance records for reference.

## Networks and actions

- Mezo Testnet: chain ID `31611`.
- Mezo Mainnet: chain ID `31612`.
- Built-in SDK actions: swaps, MUSD savings deposits and withdrawals, and mUSDC lending deposits and withdrawals. The available assets and actions vary by network; see [Supported actions](https://satsrelay.vercel.app/docs#actions).
- Custom contract calls: the SDK includes forwarding, permit, smart-account, NFT, native-value, and contract-wallet routes. Each route has wallet and contract requirements; see [the SDK guide](packages/satsrelay-sdk/README.md).

## Developer quickstart

1. Create a project at `/projects/request` and open its console.
2. Generate an API key in the console. The full key is shown once; store it as a backend secret.
3. Install the SDK package and create a server client:

   ```sh
   npm install https://satsrelay.vercel.app/downloads/satsrelay-sdk-0.19.0.tgz
   ```

   ```js
   import { createSatsRelayClient } from '@satsrelay/sdk'

   const relay = createSatsRelayClient({
     apiKey: process.env.SATSRELAY_PROJECT_KEY,
     chainId: 31612,
   })
   ```

4. Request a quote from your backend, show its fee and action details, ask the user’s wallet to sign, submit the signed request, and check its status. See the [SDK guide](packages/satsrelay-sdk/README.md) and [developer docs](https://satsrelay.vercel.app/docs).

## Run locally

```sh
pnpm install
pnpm dev
```

The local app needs the relay and gateway settings in `.env`; see [.env.example](.env.example). Keep real private keys out of source control. `pnpm build` builds the app. `pnpm test:sponsorship` runs the sponsored-payment fork test when its local Mezo fork is available.
