import { relayPrivateKey, relayQuoteSecret } from '@/lib/relay-credentials'
import { concatHex, createPublicClient, decodeAbiParameters, parseAbiParameters, createWalletClient, erc20Abi, encodeFunctionData, http, hashDomain, hashTypedData, keccak256, parseAbi, parseEventLogs, parseSignature, recoverTypedDataAddress, zeroAddress, type Chain, type Hex, type TransactionReceipt, type SignedAuthorization } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { recoverAuthorizationAddress } from 'viem/utils'
import { checkFeeCoverage, feeQuotes, parseFeeQuote } from '@/lib/aurove-fees'
import { testnetSwapAssets } from '@/lib/defi-assets'
import { feeTokens, type FeeSymbol, hexOfSize, parseAddress, paymentChain, paymentClient, testnetPaymentClient, PaymentError } from '@/lib/payments'
import { debitProject, projectAllowsAction, projectGasCharge, existingProjectTransaction, withSponsorBroadcastLock, type Project } from '@/lib/project-sponsorship'

const gateways = {
  31611: '0x00fc78298edc07b475659db63caebe80edb1d901',
  31612: '0x637cff1ab214a26409f18ada6e2133df0ff9230c',
}
const smartFactories = {
  31611: '0xea0bb956dfc02136ff33368054028b5e1af537b9',
  31612: '0xb0cef46a9d6a519df6d65c8b2cd52192d250e7cb',
}
const smartRuntime = '0xa999153cdcdd1089709aeca35a83064b69d0dd8892268a0a04d2bb066f6caf29'
const accountAbi = parseAbi(['function accountOf(address owner) view returns(address)'])
const permitGateways = {
  31611: '0xf6e551781bd19e1ed8df95b830fb6dd1b60d79ec',
  31612: '0xc1c398ac5efef9d2cf5467f4ee03bdb48cfbc36a',
}
const separateFeeGateways = {
  31611: '0x75d628843ac7b956e0ff8ae5f403cf99a8b7cc63',
  31612: '0xd3a14681a32a5afd61ab71b33617f63c30b19c21',
}
const separateFeeRuntime = '0xbecca8cf0266d50edaab843a2c34866d358437dd777948c69c448aa822117736'
const nativeForwarders = {
  31611: '0x24fc6479fdb812a70832dab7e4f9bd80f46b257a',
  31612: '0xf30c3f2dcf3b1cad0f0d334e5e55a90fcdd68e45',
}
const nativeRuntime = '0x2bda4441da4a8f7b3750d9737518cc1cbc41a1f51a74bfc78519dd015bc367c1'
const nativeForwarderAbi = parseAbi([
  'struct SponsoredCall { address payer; address sponsor; address target; bytes32 dataHash; uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline; }',
  'struct FeePermit { uint8 v; bytes32 r; bytes32 s; }',
  'function relayCall(SponsoredCall request, bytes data, bytes signature, FeePermit payment) payable',
])
const nftGateways = {
  31611: '0x9e9a3972f0649c9e0c945d40cf44678db974ad6b',
  31612: '0xb389a8edc5f4649611fdc88802ab3056150a11ca',
}
const nftRuntime = '0x0a08a3d7bda235aee4a0b4b9cc10b091a49a7a31764949bda4482c5894daee18'
const nftParameters = parseAbiParameters('uint256 tokenId,address recipient')
const nftAbi = parseAbi([
  'function ownerOf(uint256 tokenId) view returns(address)',
  'function getApproved(uint256 tokenId) view returns(address)',
  'function isApprovedForAll(address owner,address operator) view returns(bool)',
  'function supportsInterface(bytes4 interfaceId) view returns(bool)',
  'function name() view returns(string)',
  'function nonces(uint256 tokenId) view returns(uint256)',
  'function DOMAIN_SEPARATOR() view returns(bytes32)',
  'function safeTransferFrom(address from,address to,uint256 tokenId)',
])
const nftPermitTypes = { Permit: [
  { name: 'spender', type: 'address' }, { name: 'tokenId', type: 'uint256' },
  { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
] } as const
const nftGatewayAbi = parseAbi([
  'struct SponsoredCall { address payer; address sponsor; address target; bytes32 dataHash; uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline; }',
  'struct FeePermit { uint8 v; bytes32 r; bytes32 s; }',
  'function relayCall(SponsoredCall request, bytes data, bytes signature, FeePermit payment, bytes nftPermit)',
])
const multiAssetGateways = {
  31611: '0xf075bc673908b46059d6effd47b209966b38be0b',
  31612: '0x07ee23f5d9674dca010d2b3a4777bc742284161e',
}
const multiAssetRuntime = '0xc784247f2081559733dc4f3f804317f33a1bb1bed60da0985744fbb981fbd59f'
const multiParameters = parseAbiParameters('((address token,uint256 amount)[] inputs,(address token,uint256 amount)[] outputs,bytes calldataToTarget)')
const permitRuntime = '0xdd499281e1e28edc7133453decc533998e10f9e5aabc833ff7b46c11acf79e27'
const tradeParameters = parseAbiParameters('(address inputToken, uint256 inputAmount, address outputToken, uint256 minimumOutput, bytes calldataToTarget)')
const forwarders = {
  31611: '0x8e2a518b842c54b0d748f053dbb4ed7a8e91caed',
  31612: '0x8e40ef5d46f7393c38e308d579d361ff53a0d53c',
}
const forwarderRuntime = '0xdaadfc9f8e3b667b7912ab612c9ac7b413555f0999d6632fb10111caefe295b8'
const trustAbi = parseAbi(['function isTrustedForwarder(address forwarder) view returns(bool)'])
const permitAbi = parseAbi(['function name() view returns(string)', 'function nonces(address owner) view returns(uint256)'])
const forwarderAbi = parseAbi([
  'struct SponsoredCall { address payer; address sponsor; address target; bytes32 dataHash; uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline; }',
  'struct FeePermit { uint8 v; bytes32 r; bytes32 s; }',
  'function relayCall(SponsoredCall request, bytes data, bytes signature, FeePermit permission)',
])
const separateFeeAbi = parseAbi([
  'struct SponsoredCall { address payer; address sponsor; address target; bytes32 dataHash; uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline; }',
  'struct FeePermit { uint8 v; bytes32 r; bytes32 s; }',
  'function relayCall(SponsoredCall request, bytes data, bytes signature, FeePermit payment, FeePermit asset)',
])
const multiAssetAbi = parseAbi([
  'struct SponsoredCall { address payer; address sponsor; address target; bytes32 dataHash; uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline; }',
  'struct FeePermit { uint8 v; bytes32 r; bytes32 s; }',
  'function relayCall(SponsoredCall request, bytes data, bytes signature, FeePermit payment, FeePermit[] assets)',
])
const permitTypes = { Permit: [
  { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' },
  { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
] } as const
const mainnetCallClient = createPublicClient({ chain: paymentChain, transport: http() })
const runtime = '0xead8ee111526a756f3cbcfede5c1b787600e9fa0b03f4645ea801d21e9a10dab'
const abi = parseAbi(['function relayCall((address payer,address sponsor,address target,bytes32 dataHash,uint256 value,address feeToken,uint256 feeAmount,uint256 maxGasCost,uint256 gasOverhead,bytes32 id,uint256 deadline) request,bytes data,bytes signature)'])
const types = { SponsoredCall: [
  { name: 'payer', type: 'address' }, { name: 'sponsor', type: 'address' },
  { name: 'target', type: 'address' }, { name: 'dataHash', type: 'bytes32' },
  { name: 'value', type: 'uint256' },
  { name: 'feeToken', type: 'address' }, { name: 'feeAmount', type: 'uint256' }, { name: 'maxGasCost', type: 'uint256' },
  { name: 'gasOverhead', type: 'uint256' }, { name: 'id', type: 'bytes32' }, { name: 'deadline', type: 'uint256' },
] } as const

const feeEvents = parseAbi([
  'event CallFeePaid(bytes32 indexed id, address indexed token, uint256 amount)',
  'event UnusedCallFee(bytes32 indexed id, address indexed token, uint256 amount)',
])

export function sponsoredCallSettlement(receipt: TransactionReceipt, chainId: 31611 | 31612) {
  const target = receipt.to?.toLowerCase()
  const trusted = [gateways[chainId], smartFactories[chainId], forwarders[chainId], permitGateways[chainId], separateFeeGateways[chainId], multiAssetGateways[chainId], nftGateways[chainId], nativeForwarders[chainId]]
  if (receipt.status !== 'success' || !target || !trusted.includes(target)) return
  const events = parseEventLogs({ abi: feeEvents, logs: receipt.logs.filter(log => log.address.toLowerCase() === target) })
  const paid = events.find(event => event.eventName === 'CallFeePaid')
  if (!paid) return
  const unused = events.find(event => event.eventName === 'UnusedCallFee' && event.args.id === paid.args.id && event.args.token === paid.args.token)
  return { token: paid.args.token, paid: paid.args.amount.toString(), unused: (unused?.args.amount ?? 0n).toString() }
}

export async function sponsoredSmartAccount(ownerInput: unknown, chainId: 31611 | 31612) {
  const owner = parseAddress(ownerInput)
  const factory = parseAddress(smartFactories[chainId])
  if (!owner || owner === zeroAddress) throw new PaymentError(400, 'Provide the wallet address that will own the smart account.')
  if (!factory) throw new PaymentError(503, 'The smart-account factory is unavailable.')
  const client = chainId === 31611 ? testnetPaymentClient : mainnetCallClient
  const code = await client.getCode({ address: factory })
  if (!code || keccak256(code) !== smartRuntime) throw new PaymentError(503, 'The smart-account factory could not be verified.')
  const address = await client.readContract({ address: factory, abi: accountAbi, functionName: 'accountOf', args: [owner] })
  return { address, factory }
}

export async function relayContractCall(input: Record<string, unknown>, project: Project | undefined, chainId: 31611 | 31612) {
  if (!project) throw new PaymentError(409, 'The project key has no sponsorship policy.')
  if (!projectAllowsAction(project, 'call')) throw new PaymentError(409, 'Sponsored contract calls are disabled for this project.')
  const order = input.order as Record<string, unknown> | undefined
  const payer = parseAddress(order?.payer)
  const target = parseAddress(order?.target)
  const data = order?.data
  const id = order?.id
  const value = order?.value ?? '0'
  if (!payer || payer === zeroAddress || !target || target === zeroAddress || payer === target ||
      !hexOfSize(id, 32) || BigInt(id) === 0n || typeof data !== 'string' || !/^0x(?:[0-9a-f]{2}){0,4096}$/i.test(data) ||
      typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value) || BigInt(value) >= 2n ** 256n) {
    throw new PaymentError(400, 'Provide a payer, target, calldata, request ID, and optional native value in wei.')
  }
  const key = relayPrivateKey(chainId)
  if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new PaymentError(503, 'The SatsRelay sponsor is unavailable.')
  const sponsor = privateKeyToAccount(`0x${key}`)
  const client = chainId === 31611 ? testnetPaymentClient : mainnetCallClient
  const contractWallet = order?.execution === 'contract-wallet'
  const contractForwarder = contractWallet && parseAddress(process.env[chainId === 31611
    ? 'SATSRELAY_TESTNET_CONTRACT_WALLET_FORWARDER' : 'SATSRELAY_MAINNET_CONTRACT_WALLET_FORWARDER'])
  if (contractWallet && !contractForwarder) throw new PaymentError(503, 'The contract wallet forwarder is unavailable.')
  if (contractWallet && value !== '0') throw new PaymentError(400, 'Contract wallet forwarding requires zero BTC value.')
  const nativeForwarded = order?.execution === 'forwarded-native'
  const principal = nativeForwarded ? BigInt(value) : 0n
  if (nativeForwarded && (principal === 0n || principal >= 10n ** 38n)) {
    throw new PaymentError(400, 'Provide a positive BTC value for a native-value forward.')
  }
  const nftTransfer = order?.execution === 'nft-transfer' ? (() => {
    try {
      const [tokenId, recipient] = decodeAbiParameters(nftParameters, data as `0x${string}`)
      if (data.length !== 130 || recipient === zeroAddress || recipient === payer || value !== '0') throw new Error()
      return { tokenId, recipient }
    } catch {
      throw new PaymentError(400, 'Provide an NFT token ID and a distinct recipient.')
    }
  })() : null
  const multiAsset = order?.execution === 'permit-call-multi-asset'
  const multiTrade = multiAsset ? (() => {
    try {
      const [details] = decodeAbiParameters(multiParameters, data as `0x${string}`)
      if (value !== '0' || details.calldataToTarget.length < 10) throw new Error()
      for (const entries of [details.inputs, details.outputs]) {
        if (entries.length < 1 || entries.length > 4 || entries.some(({ token, amount }, index) =>
          token === zeroAddress || amount === 0n || (index > 0 && BigInt(entries[index - 1].token) >= BigInt(token)))) throw new Error()
      }
      if (details.inputs.some(entry => entry.token.toLowerCase() === target.toLowerCase())) throw new Error()
      return details
    } catch {
      throw new PaymentError(400, 'Provide one to four distinct inputs and outputs with nonzero amounts and target calldata.')
    }
  })() : null
  const separateFee = order?.execution === 'permit-call-separate-fee'
  const permitCall = separateFee || order?.execution === 'permit-call'
  const trade = permitCall ? (() => {
    try {
      const [details] = decodeAbiParameters(tradeParameters, data as `0x${string}`)
      if (value !== '0' || details.inputAmount === 0n || details.minimumOutput === 0n ||
          details.inputToken === details.outputToken || details.calldataToTarget.length < 10) throw new Error()
      return details
    } catch {
      throw new PaymentError(400, 'Provide the encoded permit-call token amounts and target calldata.')
    }
  })() : null
  const inputs = multiTrade?.inputs ?? (trade ? [{ token: trade.inputToken, amount: trade.inputAmount }] : [])
  const callsWithPermit = permitCall || multiAsset
  const smart = order?.execution === 'smart-account' ? await sponsoredSmartAccount(payer, chainId) : null
  const executionAccount = smart?.address ?? payer
  const forwarder = contractForwarder || parseAddress((nativeForwarded ? nativeForwarders : forwarders)[chainId])
  if (!forwarder || payer === sponsor.address || target === forwarder) throw new PaymentError(400, 'Choose a supported payer and target.')
  const forwarded = !nftTransfer && !callsWithPermit && !smart && (nativeForwarded || value === '0') && await client.readContract({
    address: target, abi: trustAbi, functionName: 'isTrustedForwarder', args: [forwarder],
  }).catch(() => false)
  if (contractWallet && !forwarded) throw new PaymentError(422, 'The target must trust the contract wallet forwarder.')
  if (nativeForwarded && !forwarded) throw new PaymentError(422, 'The target does not trust the SatsRelay native-value forwarder.')
  const gateway = nftTransfer ? parseAddress(nftGateways[chainId]) : multiAsset ? parseAddress(multiAssetGateways[chainId]) : permitCall ? parseAddress((separateFee ? separateFeeGateways : permitGateways)[chainId]) : smart?.factory ?? (forwarded ? forwarder : parseAddress(gateways[chainId]))
  if (!gateway || target === gateway || target === executionAccount) throw new PaymentError(400, 'Choose a supported target.')
  const [implementation, code, block] = await Promise.all([
    client.getCode({ address: gateway }), client.getCode({ address: executionAccount }), client.getBlock(),
  ])
  if (contractWallet && (!code || code === '0x' || code.startsWith('0xef0100'))) {
    throw new PaymentError(400, 'Provide a deployed ERC-1271 contract wallet.')
  }
  const networkGasLimit = block.gasLimit
  if (!implementation || keccak256(implementation) !== (nftTransfer ? nftRuntime : multiAsset ? multiAssetRuntime : separateFee ? separateFeeRuntime : permitCall ? permitRuntime : smart ? smartRuntime : forwarded ? (nativeForwarded ? nativeRuntime : contractWallet ? '0x6ccd05fb819ea0c53cccaa94374c98f1548468e74435d4900e5db343512070ad' : forwarderRuntime) : runtime)) throw new PaymentError(503, 'The call gateway could not be verified.')
  const delegated = code?.toLowerCase() === `0xef0100${gateway.slice(2).toLowerCase()}`
  const dataHash = keccak256(data as `0x${string}`)
  const call = { payer, kind: 'call', source: target, output: dataHash, amount: value, id }
  const proofKey = ['call-fee', chainId, gateway, relayQuoteSecret(key), project.id, payer, target, dataHash, value, id].join(':')
  if (input.action === 'submit-call') {
    const previous = await existingProjectTransaction(project, call, chainId)
    if (previous) return Response.json({ hash: previous }, { status: 202 })
  }
  const legacyGateway = chainId === 31611 ? '0xa1f5e7d222fb906383cd2824cc6a8bd82d5cc9b3' : '0x90aa2baa43e450fb23a755560b362f549a625712'
  const priorPaidGateway = chainId === 31611 ? '0x8b995951d406fe152d01d01635ec3dcec2d541a5' : '0xac1c1ad42e941c1e45e5c02f54bb3e7f2d310ae5'
  const migratable = [legacyGateway, priorPaidGateway].some(address => code?.toLowerCase() === '0xef0100' + address.slice(2))
  if (!permitCall && !smart && !forwarded && !delegated && code && code !== '0x' && !migratable) {
    throw new PaymentError(409, 'The wallet already uses another delegation.')
  }
  const authorization = nftTransfer || callsWithPermit || smart || forwarded || delegated ? null : { address: gateway, chainId, nonce: await client.getTransactionCount({ address: payer, blockTag: 'pending' }) }
  const nftPermission = nftTransfer ? await (async () => {
    const { tokenId, recipient } = nftTransfer
    if (recipient.toLowerCase() === gateway.toLowerCase() || recipient.toLowerCase() === payer.toLowerCase()) {
      throw new PaymentError(400, 'Choose a supported NFT recipient.')
    }
    const [owner, approved, approvedForAll] = await Promise.all([
      client.readContract({ address: target, abi: nftAbi, functionName: 'ownerOf', args: [tokenId] }),
      client.readContract({ address: target, abi: nftAbi, functionName: 'getApproved', args: [tokenId] }),
      client.readContract({ address: target, abi: nftAbi, functionName: 'isApprovedForAll', args: [payer, gateway] }),
    ]).catch(() => { throw new PaymentError(422, 'The target NFT or token ID could not be verified.') })
    if (owner.toLowerCase() !== payer.toLowerCase()) throw new PaymentError(422, 'The connected wallet does not own this NFT.')
    if (approvedForAll || approved.toLowerCase() === gateway.toLowerCase()) return null
    const [supported, name, nonce, separator] = await Promise.all([
      client.readContract({ address: target, abi: nftAbi, functionName: 'supportsInterface', args: ['0x5604e225'] }),
      client.readContract({ address: target, abi: nftAbi, functionName: 'name' }),
      client.readContract({ address: target, abi: nftAbi, functionName: 'nonces', args: [tokenId] }),
      client.readContract({ address: target, abi: nftAbi, functionName: 'DOMAIN_SEPARATOR' }),
    ]).catch(() => { throw new PaymentError(422, 'This NFT requires an existing gateway approval or ERC-4494 permit support.') })
    const domain = { name, version: '1', chainId, verifyingContract: target }
    const EIP712Domain = [
      { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
    ] as const
    if (!supported || hashDomain({ domain: { ...domain, chainId: BigInt(chainId) }, types: { EIP712Domain } }) !== separator) {
      throw new PaymentError(422, 'This NFT does not expose a compatible ERC-4494 permit.')
    }
    return { domain, types: nftPermitTypes, primaryType: 'Permit' as const, message: { spender: gateway, tokenId, nonce } }
  })() : null
  const registry: Partial<typeof feeTokens> | typeof testnetSwapAssets = chainId === 31611 ? testnetSwapAssets : feeTokens
  const assets = registry as Partial<Record<FeeSymbol, { address: `0x${string}` }>>
  const fallback = (Object.keys(feeTokens) as FeeSymbol[]).find(symbol => assets[symbol]?.address.toLowerCase() === (trade?.inputToken ?? target).toLowerCase() && !multiAsset && !nftTransfer)
  if (trade && !fallback && !separateFee) throw new PaymentError(400, 'The permit-call input token is unavailable for fee payment.')
  const symbols = trade && fallback && !separateFee ? [fallback] : [...new Set<FeeSymbol>(['MEZO', 'MUSD', ...(fallback ? [fallback] : [])])]
  // Covers transaction intrinsic gas, gateway dispatch, fee transfer, and settlement logs.
  const gasOverhead = 57_000n + (authorization ? 25_000n : 0n) + 16n * BigInt((data.length - 2) / 2)
  const feeKey = (maximum: string) => [proofKey, maximum, gasOverhead.toString()].join(':')
  const quote = input.action === 'quote-call' ? await (async () => {
    const [estimate, { maxFeePerGas }] = await Promise.all([
      (nativeForwarded ? (async () => {
        const estimateRequest = { account: gateway, to: target, data: concatHex([data as `0x${string}`, payer]), value: principal }
        const stateOverride = [{ address: gateway, balance: principal }]
        try {
          return await client.estimateGas({ ...estimateRequest, stateOverride })
        } catch {
          const [block] = await client.simulateBlocks({ validation: false, blocks: [{
            stateOverrides: stateOverride, calls: [{ ...estimateRequest, gas: 400_000n }],
          }] })
          const simulated = block?.calls[0]
          if (simulated?.status !== 'success') throw new Error()
          return simulated.gasUsed
        }
      })() : nftTransfer ? client.estimateGas({ account: payer, to: target, data: encodeFunctionData({ abi: nftAbi, functionName: 'safeTransferFrom', args: [payer, nftTransfer.recipient, nftTransfer.tokenId] }) }) : callsWithPermit ? (async () => {
        const funding = inputs.flatMap(asset => [
          { account: payer, to: asset.token, gas: 100_000n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [gateway, asset.amount] }) },
          { account: gateway, to: asset.token, gas: 100_000n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [target, asset.amount] }) },
        ])
        for (const gas of [350_000n, 1_200_000n, 4_000_000n, networkGasLimit / 2n]) {
          if (gas + BigInt(funding.length) * 100_000n >= networkGasLimit) continue
          const [block] = await client.simulateBlocks({ validation: false, blocks: [{ calls: [
            ...funding, { account: gateway, to: target, data: (multiTrade ?? trade)?.calldataToTarget, gas },
          ] }] })
          if (!block || block.calls.length !== funding.length + 1 || block.calls.slice(0, funding.length).some(call => call.status !== 'success')) throw new Error()
          if (block.calls[funding.length].status === 'success') return block.calls.reduce((sum, call) => sum + call.gasUsed, 0n)
        }
        throw new Error()
      })() : client.estimateGas({ account: executionAccount, to: target, data: data as `0x${string}`, value: BigInt(value) }))
        .catch(() => { throw new PaymentError(422, 'The requested app call could not be estimated.') }),
      client.estimateFeesPerGas(),
    ])
    // Include delegation, signature validation, and the token transfer.
    const quotedGas = ((estimate + (nftTransfer ? 200_000n : multiAsset ? 200_000n + BigInt(inputs.length) * 60_000n : trade ? (separateFee ? 200_000n : 150_000n) : smart ? (code ? 120_000n : 400_000n) : forwarded || authorization ? 135_000n : 105_000n)) * 12n + 9n) / 10n
    if (quotedGas > networkGasLimit) throw new PaymentError(422, 'The call exceeds Mezo’s block gas limit.')
    const maxGasCostWei = (quotedGas * maxFeePerGas + principal).toString()
    if (nativeForwarded && await client.getBalance({ address: sponsor.address }) < BigInt(maxGasCostWei)) {
      throw new PaymentError(503, 'The relayer has insufficient BTC to fund the contract value and gas.')
    }
    const prices = await feeQuotes(feeKey(maxGasCostWei), BigInt(maxGasCostWei), symbols)
    const balances = await Promise.all(symbols.map(async symbol => {
      const asset = assets[symbol]
      if (!prices[symbol] || !asset) return 0n
      if (!contractWallet && (forwarded || callsWithPermit || nftTransfer) && !await client.readContract({ address: asset.address, abi: permitAbi, functionName: 'nonces', args: [payer] }).then(() => true, () => false)) return 0n
      if (contractWallet && await client.readContract({
        address: asset.address, abi: erc20Abi, functionName: 'allowance', args: [payer, gateway],
      }) < BigInt(prices[symbol].amount)) return 0n
      return client.readContract({ address: asset.address, abi: erc20Abi, functionName: 'balanceOf', args: [executionAccount] }).catch(() => 0n)
    }))
    const selected = symbols.find((symbol, index) => {
      const price = prices[symbol]
      const inputAmount = inputs.find(asset => asset.token.toLowerCase() === assets[symbol]?.address.toLowerCase())?.amount ?? 0n
      return price && balances[index] >= BigInt(price.amount) + inputAmount
    })
    if (!symbols.some(symbol => prices[symbol])) throw new PaymentError(503, 'Token fee pricing is temporarily unavailable.')
    if (!selected) throw new PaymentError(422, smart
      ? 'The smart account needs a supported token balance to cover the maximum service fee.'
      : 'The wallet has insufficient supported tokens to cover the service fee.')
    return { ...prices[selected], maxGasCostWei, ...(nativeForwarded ? { nativeValueWei: principal.toString() } : {}) }
  })() : input.quote as { maxGasCostWei?: unknown } | undefined
  const maximum = quote?.maxGasCostWei
  if (typeof maximum !== 'string' || !/^[1-9][0-9]{0,37}$/.test(maximum)) {
    throw new PaymentError(400, 'Provide a valid maximum gas cost from the quote.')
  }
  const fee = parseFeeQuote(feeKey(maximum), quote, fallback)
  const feeToken = assets[fee.symbol]?.address
  if (!feeToken) throw new PaymentError(400, 'This fee token is unavailable on the selected network.')
  const message = { payer, sponsor: sponsor.address, target, dataHash, value: BigInt(value), feeToken, feeAmount: BigInt(fee.feeAmount), maxGasCost: BigInt(maximum), gasOverhead, id, deadline: BigInt(fee.deadline) }
  const typedData = { domain: { name: 'SatsRelay Sponsored Payment', version: '2', chainId, verifyingContract: gateway }, types, primaryType: 'SponsoredCall', message } as const
  const buildPermit = async (token: typeof feeToken, value: bigint) => {
    const [name, nonce] = await Promise.all([
      client.readContract({ address: token, abi: permitAbi, functionName: 'name' }),
      client.readContract({ address: token, abi: permitAbi, functionName: 'nonces', args: [payer] }),
    ])
    return {
      domain: { name, version: '1', chainId, verifyingContract: token },
      types: permitTypes, primaryType: 'Permit',
      message: { owner: payer, spender: gateway, value, nonce, deadline: message.deadline },
    } as const
  }
  const distinctInput = trade && trade.inputToken.toLowerCase() !== feeToken.toLowerCase() ? trade : null
  const feeInput = inputs.find(asset => asset.token.toLowerCase() === feeToken.toLowerCase())
  const [permit, inputPermit, inputPermits] = await Promise.all([
    !contractWallet && (forwarded || callsWithPermit || nftTransfer) ? buildPermit(feeToken, message.feeAmount + (feeInput?.amount ?? 0n)) : null,
    distinctInput ? buildPermit(distinctInput.inputToken, distinctInput.inputAmount) : null,
    multiAsset ? Promise.all(inputs.map(asset => asset === feeInput ? null : buildPermit(asset.token, asset.amount))) : [],
  ])
  const nftTyped = nftPermission && { ...nftPermission, message: { ...nftPermission.message, deadline: message.deadline } }
  if (input.action === 'quote-call') {
    const nftPermit = nftTyped && { ...nftTyped, message: { ...nftTyped.message, tokenId: nftTyped.message.tokenId.toString(), nonce: nftTyped.message.nonce.toString(), deadline: fee.deadline } }
    const serialize = (permission: typeof permit) => permission && {
      ...permission, message: { ...permission.message, value: permission.message.value.toString(), nonce: permission.message.nonce.toString(), deadline: fee.deadline },
    }
    const feePermit = serialize(permit)
    const mode = nftTransfer ? 'nft-transfer' : multiAsset ? 'permit-call-multi-asset' :
      separateFee ? 'permit-call-separate-fee' : permitCall ? 'permit-call' : smart ? 'smart-account' :
      nativeForwarded ? 'forwarded-native' : contractWallet ? 'contract-wallet' : forwarded ? 'forwarder' : 'delegated-wallet'
    const signatures = [
      'call',
      ...(authorization ? ['wallet-authorization'] : []),
      ...(feePermit ? ['fee-permit'] : []),
      ...(inputPermit ? ['input-permit'] : []),
      ...inputPermits.filter(Boolean).map(() => 'input-permit'),
      ...(nftPermit ? ['nft-permit'] : []),
    ]
    return Response.json({
      quote, authorization, feePermit, nftPermit, inputPermit: serialize(inputPermit),
      inputPermits: inputPermits.map(serialize), smartAccount: smart?.address ?? null,
      execution: { mode, chainId, signer: payer, caller: forwarded || callsWithPermit || nftTransfer ? gateway : executionAccount,
        attributedWallet: forwarded ? payer : null, gateway, target, signatures },
      costs: {
        networkGas: { asset: 'BTC', paidBy: 'satsrelay', maximumWei: (BigInt(maximum) - principal).toString() },
        tokenCharge: { token: feeToken, symbol: fee.symbol, maximum: fee.feeAmount, includesNativeValue: nativeForwarded },
        nativeValue: { amountWei: value, paidBy: nativeForwarded ? 'satsrelay' : 'execution-account' },
        inputLimits: inputs.map(asset => ({ token: asset.token, amount: asset.amount.toString() })),
        minimumOutputs: (multiTrade?.outputs ?? (trade ? [{ token: trade.outputToken, amount: trade.minimumOutput }] : []))
          .map(asset => ({ token: asset.token, amount: asset.amount.toString() })),
        nft: nftTransfer ? { collection: target, tokenId: nftTransfer.tokenId.toString(), recipient: nftTransfer.recipient } : null,
      },
      typedData: { ...typedData, message: { ...message, value, feeAmount: fee.feeAmount, maxGasCost: maximum,
        gasOverhead: gasOverhead.toString(), deadline: fee.deadline } },
    })
  }
  const rawSignature = input.signature
  if (typeof rawSignature !== 'string' || !/^0x(?:[0-9a-f]{2}){0,8192}$/i.test(rawSignature)) {
    throw new PaymentError(400, 'Provide a valid call signature.')
  }
  const signature = rawSignature as Hex
  const validSignature = contractWallet ? await client.readContract({
    account: gateway, address: payer,
    abi: parseAbi(['function isValidSignature(bytes32,bytes) view returns (bytes4)']),
    functionName: 'isValidSignature', args: [hashTypedData(typedData), signature],
  }).then(result => result === '0x1626ba7e', () => false) :
    hexOfSize(signature, 65) && await recoverTypedDataAddress({ ...typedData, signature }).catch(() => zeroAddress) === payer
  if (!validSignature) {
    throw new PaymentError(400, 'The call signature must match the payer.')
  }
  const auth = input.authorization as Record<string, unknown> | undefined
  let envelope: { authorizationList?: SignedAuthorization[] } = {}
  if (authorization) {
    if (parseAddress(auth?.address) !== gateway || auth?.chainId !== chainId || auth.nonce !== authorization.nonce ||
        (auth.yParity !== 0 && auth.yParity !== 1) || !hexOfSize(auth.r, 32) || !hexOfSize(auth.s, 32)) {
      throw new PaymentError(409, 'Sign the current chain-specific wallet delegation.')
    }
    const signed = { ...authorization, yParity: auth.yParity, r: auth.r, s: auth.s }
    if (await recoverAuthorizationAddress({ authorization: signed }).catch(() => zeroAddress) !== payer) throw new PaymentError(400, 'The delegation signer must match the payer.')
    envelope = { authorizationList: [signed] }
  }
  let callData
  if (permit) {
    const verifyPermit = async (permission: typeof permit, raw: unknown) => {
      if (!hexOfSize(raw, 65) ||
          await recoverTypedDataAddress({ ...permission, signature: raw }).catch(() => zeroAddress) !== payer) {
        throw new PaymentError(400, 'Sign the current token permit.')
      }
      const { r, s, yParity } = parseSignature(raw)
      return { r, s, v: yParity + 27 }
    }
    const emptyPermitWord = '0x0000000000000000000000000000000000000000000000000000000000000000'
    const payment = contractWallet ? { r: emptyPermitWord, s: emptyPermitWord, v: 0 } as const :
      await verifyPermit(permit, input.feePermit)
    if (nftTransfer) {
      const raw = input.nftPermit
      if (nftTyped && (!hexOfSize(raw, 65) ||
          await recoverTypedDataAddress({ ...nftTyped, signature: raw }).catch(() => zeroAddress) !== payer)) {
        throw new PaymentError(400, 'Sign the current NFT permit.')
      }
      callData = encodeFunctionData({ abi: nftGatewayAbi, functionName: 'relayCall',
        args: [message, data as `0x${string}`, signature, payment, nftTyped && hexOfSize(raw, 65) ? raw : '0x'] })
    } else if (multiAsset) {
      const raw = input.inputPermits
      if (!Array.isArray(raw) || raw.length !== inputPermits.length) throw new PaymentError(400, 'Sign all input permits.')
      const empty = '0x0000000000000000000000000000000000000000000000000000000000000000'
      const permissions = await Promise.all(inputPermits.map((item, index) => item ? verifyPermit(item, raw[index]) : { r: empty, s: empty, v: 0 } as const))
      callData = encodeFunctionData({ abi: multiAssetAbi, functionName: 'relayCall',
        args: [message, data as `0x${string}`, signature, payment, permissions] })
    } else if (separateFee) {
      const empty = '0x0000000000000000000000000000000000000000000000000000000000000000'
      const asset = inputPermit ? await verifyPermit(inputPermit, input.inputPermit) : { r: empty, s: empty, v: 0 } as const
      callData = encodeFunctionData({ abi: separateFeeAbi, functionName: 'relayCall',
        args: [message, data as `0x${string}`, signature, payment, asset] })
    } else {
      callData = encodeFunctionData({ abi: nativeForwarded ? nativeForwarderAbi : forwarderAbi, functionName: 'relayCall',
        args: [message, data as `0x${string}`, signature, payment] })
    }
  } else {
    callData = encodeFunctionData({ abi, functionName: 'relayCall', args: [message, data as `0x${string}`, signature] })
  }
  const tx = { to: gateway, data: callData, value: principal, ...envelope }
  const chain: Chain = client.chain
  const wallet = createWalletClient({ account: sponsor, chain, transport: http(undefined, { timeout: 8000, retryCount: 0 }) })
  return withSponsorBroadcastLock(sponsor.address, async hold => {
    const previous = await existingProjectTransaction(project, call, chainId)
    if (previous) return Response.json({ hash: previous }, { status: 202 })
    const fees = await client.estimateFeesPerGas()
    const estimate = await (async () => {
        try {
          return await client.estimateGas({ account: sponsor.address, ...tx, ...fees })
        } catch {
          // Some nodes only accept authorization lists through block simulation.
        }
        try {
          const [block] = await client.simulateBlocks({ validation: false, blocks: [{ calls: [
            { account: sponsor.address, gas: networkGasLimit, ...tx, ...fees },
          ] }] })
          const call = block?.calls[0]
          if (call?.status !== 'success') throw new Error('Call reverted.')
          return call.gasUsed
        } catch {
          throw new PaymentError(422, 'The authorized call could not be simulated.')
        }
    })()
    const gas = (estimate * 12n + 9n) / 10n
    const cost = gas * fees.maxFeePerGas
    if (gas > networkGasLimit) throw new PaymentError(422, 'The call exceeds Mezo’s block gas limit.')
    if (cost + principal > message.maxGasCost) throw new PaymentError(409, 'Gas costs changed. Request a fresh fee quote.')
    await checkFeeCoverage(fee.symbol, message.feeAmount, message.maxGasCost)
    if (await client.getBalance({ address: sponsor.address, blockTag: 'pending' }) < cost + principal) {
      throw new PaymentError(503, 'The relayer has insufficient BTC to fund the contract value and gas.')
    }
    const nonce = await client.getTransactionCount({ address: sponsor.address, blockTag: 'pending' })
    const transaction = { to: tx.to, data: tx.data, value: tx.value, ...fees, gas, nonce, chainId }
    const serializedTransaction = envelope.authorizationList
      ? await sponsor.signTransaction({ ...transaction, type: 'eip7702', authorizationList: envelope.authorizationList })
      : await sponsor.signTransaction({ ...transaction, type: 'eip1559' })
    const hash = keccak256(serializedTransaction)
    await debitProject(project, call, projectGasCharge(cost), hash, Number(fee.deadline), chainId, serializedTransaction)
    try {
      await wallet.sendRawTransaction({ serializedTransaction })
    } catch (primaryError) {
      try {
        if (chainId !== 31612) throw primaryError
        await paymentClient.sendRawTransaction({ serializedTransaction })
      } catch (error) {
        hold()
        const reason = error instanceof Error && 'shortMessage' in error ? error.shortMessage : undefined
        console.error('[SatsRelay] Call broadcast requires reconciliation', project.id, hash, reason)
      }
    }
    return Response.json({ hash }, { status: 202 })
  }, chainId)
}
