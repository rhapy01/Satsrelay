export type Hex = `0x${string}`
export type Order = {
  payer: Hex
  kind: 'swap' | 'deposit' | 'withdraw' | 'lend' | 'redeem-lending'
  source: string
  output: string
  amount: string
  id: Hex
}
export type TypedData = {
  domain: { name?: string; version?: string; chainId: number; verifyingContract: Hex }
  types: Record<string, readonly { name: string; type: string }[]>
  primaryType: 'Action' | 'Permit' | 'ForwardRequest' | 'SponsoredCall'
  message: Record<string, string>
}
export type Fee = { mode?: 'project'; symbol: string; amount: string; expires: number; proof: string }
export type Quote = {
  typedData: TypedData
  data: Hex
  permits: TypedData[]
  forward: TypedData | null
  quote: Fee
  expected: string
  minimum: string
  output: string
}
export type SignedQuote = {
  order: Order
  quote: Fee
  minimum: string
  signature: Hex
  permits: Hex[]
  forwardNonce?: string
  forwardSignature?: Hex
}
export type TransactionStatus =
  | { hash: Hex; status: 'unconfirmed'; broadcastRetry?: { expires: number; state: 'available' | 'expired' } }
  | { hash: Hex; status: 'confirmed' | 'reverted'; blockNumber: string
      networkGas?: { asset: 'BTC'; paidBy: Hex; amountWei: string }
      serviceFee?: { token: Hex; paid: string; unused: string }
      billing?: { status: 'reserved' | 'unavailable' } | { status: 'settled'; chargeWei: string } }
export class SatsRelayError extends Error {
  readonly status: number
  constructor(message: string, status: number)
}
export function createSatsRelayClient(options: {
  apiKey: string
  baseUrl?: string
  chainId?: 31611 | 31612
  fetch?: typeof globalThis.fetch
}): {
  quote(order: Order, options?: { userPays?: boolean }): Promise<Quote>
  submit(signed: SignedQuote): Promise<{ hash: Hex }>
  quoteNftApprovalGas(details: NftApprovalGasRequest): Promise<NftApprovalGasQuote>
  sponsorHealth(): Promise<{ chainId: 31611 | 31612; address: Hex; asset: 'BTC'; balanceWei: string; warningThresholdWei: string; status: 'empty' | 'low' | 'funded' }>
  smartAccount(owner: Hex): Promise<{ address: Hex; factory: Hex }>
  preflightCall(order: CallOrder, options?: { canSignTypedData?: boolean; canSignAuthorization?: boolean }): Promise<CallPreflight>
  quoteCall(order: CallOrder): Promise<CallQuote>
  submitCall(signed: SignedCall): Promise<{ hash: Hex }>
  status(hash: Hex): Promise<TransactionStatus>
}
export function signQuote(
  order: Order, prepared: Quote, signTypedData: (data: TypedData) => Promise<Hex>,
  options: { trustedGateways: readonly Hex[]; chainId?: 31611 | 31612 },
): Promise<SignedQuote>

export type CallOrder = { payer: Hex; target: Hex; data: Hex; id: Hex; value?: string; execution?: 'smart-account' | 'permit-call' | 'permit-call-separate-fee' | 'permit-call-multi-asset' | 'nft-transfer' | 'forwarded-native' | 'contract-wallet' }
export type CallAuthorization = { address: Hex; chainId: 31611 | 31612; nonce: number }
export type SignedCallAuthorization = CallAuthorization & { yParity: number; r: Hex; s: Hex }
export type CallPreflight = { ready: true; prepared: CallQuote } | { ready: false; reason: 'typed-data-required' | 'wallet-authorization-required'; prepared: CallQuote }
export type CallExecution = { mode: NonNullable<CallOrder['execution']> | 'forwarder' | 'delegated-wallet'; chainId: 31611 | 31612; signer: Hex; caller: Hex; attributedWallet: Hex | null; gateway: Hex; target: Hex; signatures: string[] }
export type CallCosts = { networkGas: { asset: 'BTC'; paidBy: 'satsrelay'; maximumWei: string }; tokenCharge: { token: Hex; symbol: string; maximum: string; includesNativeValue: boolean }; nativeValue: { amountWei: string; paidBy: 'satsrelay' | 'execution-account' }; inputLimits: { token: Hex; amount: string }[]; minimumOutputs: { token: Hex; amount: string }[]; nft: { collection: Hex; tokenId: string; recipient: Hex } | null }
export type CallQuote = { execution?: CallExecution; costs?: CallCosts; typedData: TypedData; quote: Fee & { maxGasCostWei: string; nativeValueWei?: string }; authorization: CallAuthorization | null; feePermit?: TypedData | null; nftPermit?: TypedData | null; inputPermit?: TypedData | null; inputPermits?: (TypedData | null)[]; smartAccount?: Hex | null }
export type SignedCall = { order: CallOrder; quote: CallQuote["quote"]; signature: Hex; authorization?: SignedCallAuthorization; feePermit?: Hex; nftPermit?: Hex; inputPermit?: Hex; inputPermits?: (Hex | null)[] }
export const sponsoredCallForwarders: Readonly<Record<31611 | 31612, Hex>>
export const sponsoredSmartAccountFactories: Readonly<Record<31611 | 31612, Hex>>
export const sponsoredNativeForwarders: Readonly<Record<31611 | 31612, Hex>>
export const sponsoredNftTransferGateways: Readonly<Record<31611 | 31612, Hex>>
export function encodeNftTransfer(details: { tokenId: bigint; recipient: Hex }): Hex
export const sponsoredMultiAssetGateways: Readonly<Record<31611 | 31612, Hex>>
export function encodeMultiAssetPermitCall(details: { inputs: readonly { token: Hex; amount: bigint }[]; outputs: readonly { token: Hex; amount: bigint }[]; calldataToTarget: Hex }): Hex
export const sponsoredSeparateFeeGateways: Readonly<Record<31611 | 31612, Hex>>
export const sponsoredPermitCallGateways: Readonly<Record<31611 | 31612, Hex>>
export function encodePermitCall(details: { inputToken: Hex; inputAmount: bigint; outputToken: Hex; minimumOutput: bigint; calldataToTarget: Hex }): Hex
export const sponsoredCallGateways: Readonly<Record<31611 | 31612, Hex>>
export function signSponsoredCall(
  order: CallOrder, quote: CallQuote, signTypedData: (data: TypedData) => Promise<Hex>,
  options: { chainId: 31611 | 31612; contractWalletForwarder?: Hex; signAuthorization?: (data: CallAuthorization) => Promise<SignedCallAuthorization> },
): Promise<SignedCall>

export function readWalletCallCapabilities(provider: { request(args: { method: string; params: unknown[] }): Promise<unknown> }, owner: Hex, chainId: 31611 | 31612): Promise<{ chainId: 31611 | 31612; atomic: 'supported' | 'ready' | 'unsupported'; paymasterService: boolean }>

export type NftApprovalGasRequest = { payer: Hex; collection: Hex; spender: Hex; tokenId: string; id: Hex }
export type NftApprovalGasQuote = { status: 'already-approved' } | {
  status: 'funding-required'; order: CallOrder; prepared: CallQuote
  approval: { from: Hex; to: Hex; data: Hex; gas: Hex; maxFeePerGas: Hex; maxPriorityFeePerGas: Hex }
}
export const nftApprovalFundingGateway: Hex
export function signNftApprovalGas(request: NftApprovalGasRequest, quote: NftApprovalGasQuote, signTypedData: (data: TypedData) => Promise<Hex>): Promise<SignedCall>
export function sendFundedNftApproval(
  provider: { request(args: { method: string; params: unknown[] }): Promise<unknown> },
  request: NftApprovalGasRequest, quote: NftApprovalGasQuote,
  receipt: import('viem').TransactionReceipt,
): Promise<unknown>

export function createSatsRelayWalletSigner(options: {
  provider: { request(args: { method: string; params: unknown[] }): Promise<unknown> }
  owner: Hex
  chainId: 31611 | 31612
  authorizeDelegation?: (request: CallAuthorization) => Promise<{
    address?: Hex; contractAddress?: Hex; chainId: number | bigint; nonce: number | bigint
    yParity: number | bigint; r: Hex; s: Hex
  }>
}): {
  capabilities: { canSignTypedData: true; canSignAuthorization: boolean }
  signTypedData(data: TypedData): Promise<Hex>
  signAuthorization?: (request: CallAuthorization) => Promise<SignedCallAuthorization>
}

export function createSatsRelayAccountRpc(options: {
  apiKey: string
  chainId: 31611 | 31612
  baseUrl?: string
  fetch?: typeof globalThis.fetch
}): {
  request(payload: { jsonrpc: '2.0'; id: string | number; method: string; params?: readonly unknown[] }): Promise<
    { jsonrpc: '2.0'; id: string | number; result: unknown } |
    { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string; data?: unknown } }
  >
  verifyContractSignature(input: { account: Hex; digest: Hex; signature: Hex }): Promise<boolean>
}
