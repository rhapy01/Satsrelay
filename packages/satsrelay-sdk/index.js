import { decodeAbiParameters, encodeAbiParameters, parseAbiParameters, encodeFunctionData, getTypesForEIP712Domain, keccak256, parseAbi, parseEventLogs, recoverTypedDataAddress, serializeTypedData, zeroAddress } from 'viem'
import { recoverAuthorizationAddress } from 'viem/utils'

export class SatsRelayError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SatsRelayError'
    this.status = status
  }
}

export async function readWalletCallCapabilities(provider, owner, chainId) {
  if (chainId !== 31611 && chainId !== 31612) throw new TypeError('Choose Mezo Testnet or Mainnet.')
  const chain = '0x' + chainId.toString(16)
  let result
  try {
    result = await provider.request({ method: 'wallet_getCapabilities', params: [owner, [chain]] })
  } catch (error) {
    if (![-32601, -32004, 4200].includes(Number(error?.code))) throw error
    return { chainId, atomic: 'unsupported', paymasterService: false }
  }
  const capabilities = result?.[chain]
  const atomic = capabilities?.atomic?.status
  return {
    chainId,
    atomic: atomic === 'supported' || atomic === 'ready' ? atomic : 'unsupported',
    paymasterService: capabilities?.paymasterService?.supported === true,
  }
}

/** Keep this transport on your backend because it uses a project key. */
export function createSatsRelayAccountRpc({ apiKey, chainId, baseUrl = 'https://satsrelay.vercel.app', fetch: fetcher = globalThis.fetch }) {
  if (chainId !== 31611 && chainId !== 31612) throw new TypeError('Choose Mezo Testnet or Mainnet.')
  if (!apiKey) throw new TypeError('Provide a project API key.')
  const base = new URL(baseUrl)
  if (base.username || base.password || (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) {
    throw new TypeError('Use HTTPS or a loopback address for the SatsRelay API.')
  }
  async function post(path, body) {
    const response = await fetcher(new URL(path, base), {
      method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new SatsRelayError('SatsRelay account request failed.', response.status)
    return response.json()
  }
  return {
    request(payload) {
      return post('/api/v1/erc4337/' + chainId, payload)
    },
    async verifyContractSignature({ account, digest, signature }) {
      const response = await post('/api/v1/signatures', { chainId, account, digest, signature })
      return response.valid === true
    },
  }
}

export function createSatsRelayWalletSigner({ provider, owner, chainId, authorizeDelegation }) {
  if (chainId !== 31611 && chainId !== 31612) throw new TypeError('Choose Mezo Testnet or Mainnet.')
  if (!/^0x[0-9a-f]{40}$/i.test(owner) || sameAddress(owner, zeroAddress)) throw new TypeError('Provide a connected wallet address.')
  const expectedChain = '0x' + chainId.toString(16)
  async function checkConnection() {
    const [activeChain, accounts] = await Promise.all([
      provider.request({ method: 'eth_chainId', params: [] }),
      provider.request({ method: 'eth_accounts', params: [] }),
    ])
    if (!sameAddress(activeChain, expectedChain)) throw new Error('Switch the wallet to the quoted Mezo network.')
    if (!Array.isArray(accounts) || !accounts.some(account => sameAddress(account, owner))) {
      throw new Error('Reconnect the wallet that owns this action.')
    }
  }
  const canSignAuthorization = typeof authorizeDelegation === 'function'
  return {
    capabilities: { canSignTypedData: true, canSignAuthorization },
    async signTypedData(data) {
      if (data?.domain?.chainId !== chainId) throw new Error('The signing request is for a different network.')
      await checkConnection()
      const signature = await provider.request({
        method: 'eth_signTypedData_v4', params: [owner, serializeTypedData({
          ...data, types: { EIP712Domain: getTypesForEIP712Domain({ domain: data.domain }), ...data.types },
        })],
      })
      if (typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature) ||
          !sameAddress(await recoverTypedDataAddress({ ...data, signature }).catch(() => null), owner)) {
        throw new Error('The wallet signature does not match the connected account.')
      }
      return signature
    },
    signAuthorization: canSignAuthorization ? async request => {
      if (request.chainId !== chainId || !sameAddress(request.address, sponsoredCallGateways[chainId]) ||
          !Number.isSafeInteger(request.nonce) || request.nonce < 0) {
        throw new Error('The account authorization does not match the SatsRelay gateway.')
      }
      await checkConnection()
      const signed = await authorizeDelegation(request)
      const address = signed?.address ?? signed?.contractAddress
      const authorizedChain = Number(signed?.chainId)
      const nonce = Number(signed?.nonce)
      const yParity = Number(signed?.yParity)
      if ((signed?.contractAddress && !sameAddress(address, signed.contractAddress)) ||
          !sameAddress(address, request.address) || authorizedChain !== chainId || nonce !== request.nonce ||
          (yParity !== 0 && yParity !== 1) || !/^0x[0-9a-f]{64}$/i.test(signed?.r) || !/^0x[0-9a-f]{64}$/i.test(signed?.s)) {
        throw new Error('The wallet returned a different account authorization.')
      }
      const authorization = { address, chainId, nonce, yParity, r: signed.r, s: signed.s }
      if (!sameAddress(await recoverAuthorizationAddress({ authorization }).catch(() => null), owner)) {
        throw new Error('The account authorization does not match the connected wallet.')
      }
      return authorization
    } : undefined,
  }
}

export function createSatsRelayClient({ apiKey, baseUrl = 'https://satsrelay.vercel.app', fetch: fetcher = globalThis.fetch, chainId = 31612 }) {
  if (chainId !== 31611 && chainId !== 31612) throw new TypeError('Choose Mezo Testnet or Mainnet.')
  if (!apiKey) throw new TypeError('Provide a project API key.')
  const endpoint = new URL('/api/v1/defi', baseUrl)
  if (endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)))) {
    throw new TypeError('Use HTTPS or a loopback address for the SatsRelay API.')
  }
  async function request(action, fields) {
    const response = await fetcher(endpoint, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...fields, action, chainId }),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok || result === null) {
      throw new SatsRelayError(result?.error ?? 'SatsRelay could not complete the request.', response.status)
    }
    return result
  }
  return {
    quote: (order, options) => request('quote', { order, userPays: options?.userPays ?? chainId !== 31611 }),
    submit: (signed) => request('submit', signed),
    quoteNftApprovalGas: (requestDetails) => request('quote-nft-approval-gas', requestDetails),
    sponsorHealth: () => request('sponsor-health', {}),
    smartAccount: (owner) => request('smart-account', { owner }),
    quoteCall: (order) => request('quote-call', { order }),
    async preflightCall(order, { canSignTypedData = true, canSignAuthorization = false } = {}) {
      const prepared = await request('quote-call', { order })
      if (!canSignTypedData) return { ready: false, reason: 'typed-data-required', prepared }
      if (prepared.authorization && !canSignAuthorization) return { ready: false, reason: 'wallet-authorization-required', prepared }
      return { ready: true, prepared }
    },
    submitCall: (signed) => request('submit-call', signed),
    status: (hash) => request('status', { hash }),
  }
}


const mainnetAssets = {
  BTC: ['0x7b7c000000000000000000000000000000000000', 18],
  MEZO: ['0x7b7c000000000000000000000000000000000001', 18],
  MUSD: ['0xdd468a1ddc392dcdbef6db6e34e89aa338f9f186', 18],
  mUSDC: ['0x04671c72aab5ac02a03c1098314b1bb6b560c197', 6],
  mUSDT: ['0xeb5a5d39de4ea42c2aa6a57eca2894376683bb8e', 6],
  sMUSD: ['0xb4d498029af77680cd1ef828b967f010d06c51cc', 18],
  lendingShares: ['0x06291b67e3d7660240ab44afc9a708d82b976a8b', 18],
}
const testnetAssets = {
  sMUSD: ['0x6f461c68B2c5492C0F5CCEc5a264d692aA7A8e16', 18],
  BTC: mainnetAssets.BTC,
  MEZO: mainnetAssets.MEZO,
  MUSD: ['0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503', 18],
  mUSDC: ['0xe1a26db653708A2AD8F824E92Db9852410e33A59', 6],
  mUSDT: ['0x629320719a6190bd145C277226fd45e7648F950A', 6],
}
const sameAddress = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase()
const fields = (names) => names.map(([name, type]) => ({ name, type }))
const schemas = {
  Action: fields([
    ['payer', 'address'], ['sponsor', 'address'], ['target', 'address'], ['dataHash', 'bytes32'],
    ['inputToken', 'address'], ['inputAmount', 'uint256'], ['outputToken', 'address'], ['minimumOutput', 'uint256'],
    ['value', 'uint256'], ['feeToken', 'address'], ['feeAmount', 'uint256'], ['id', 'bytes32'], ['deadline', 'uint256'],
  ]),
  Permit: fields([['owner', 'address'], ['spender', 'address'], ['value', 'uint256'], ['nonce', 'uint256'], ['deadline', 'uint256']]),
  ForwardRequest: fields([
    ['from', 'address'], ['to', 'address'], ['value', 'uint256'], ['gas', 'uint256'], ['nonce', 'uint256'],
    ['data', 'bytes'], ['validUntilTime', 'uint256'],
  ]),
}
const savingsAbi = parseAbi(['function deposit(uint256 amount)', 'function withdraw(uint256 amount)'])

function typedData(data, primaryType, chainId) {
  const schema = schemas[primaryType]
  if (data?.primaryType !== primaryType || data.domain?.chainId !== chainId) throw new Error('Unexpected wallet signature request.')
  const { name, version, verifyingContract } = data.domain
  return {
    domain: { name, version, chainId, verifyingContract },
    types: { [primaryType]: schema }, primaryType,
    message: Object.fromEntries(schema.map(({ name }) => [name, data.message[name]])),
  }
}

function tokenAmount(value, decimals) {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value)) return
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > decimals) return
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

export async function signQuote(order, prepared, signTypedData, { trustedGateways = [], chainId = 31612 } = {}) {
  if (chainId !== 31611 && chainId !== 31612) throw new TypeError('Choose Mezo Testnet or Mainnet.')
  if (chainId === 31611 && (order.kind === 'lend' || order.kind === 'redeem-lending')) throw new Error('The lending vault is unavailable on Testnet.')
  const assets = chainId === 31611 ? testnetAssets : mainnetAssets
  const action = typedData(prepared?.typedData, 'Action', chainId)
  const { domain, message } = action
  const [source, decimals] = Object.hasOwn(assets, order.source) ? assets[order.source] : []
  const output = Object.hasOwn(assets, order.output) ? assets[order.output][0] : undefined
  const amount = tokenAmount(order.amount, decimals)
  const gateway = domain.verifyingContract
  const projectPaid = prepared.quote.mode === 'project'
  const feeSymbol = prepared.quote.symbol
  const feeToken = projectPaid ? zeroAddress : Object.hasOwn(assets, feeSymbol) ? assets[feeSymbol][0] : undefined
  if (!trustedGateways.some((candidate) => sameAddress(gateway, candidate)) ||
      domain.name !== 'SatsRelay Sponsored Payment' || domain.version !== '2' ||
      !sameAddress(message.payer, order.payer) || !source || !output ||
      !sameAddress(message.inputToken, source) || !sameAddress(message.outputToken, output) ||
      prepared.output !== order.output || !amount || message.inputAmount !== amount.toString() ||
      message.value !== '0' || message.id !== order.id || prepared.minimum !== message.minimumOutput ||
      prepared.quote.amount !== message.feeAmount || !sameAddress(message.feeToken, feeToken) ||
      message.deadline !== String(prepared.quote.expires) || prepared.quote.expires <= Date.now() / 1000 ||
      keccak256(prepared.data) !== message.dataHash) {
    throw new Error('The quote does not match the order or a trusted SatsRelay contract.')
  }
  const fee = BigInt(message.feeAmount)
  if (fee < 0n || (projectPaid ? fee !== 0n : fee === 0n || !['MEZO', 'MUSD', order.source].includes(feeSymbol))) {
    throw new Error('The quote contains an invalid service fee.')
  }
  const savings = order.kind === 'deposit' || order.kind === 'withdraw'
  const lending = order.kind === 'lend' || order.kind === 'redeem-lending'
  if ((savings && !sameAddress(message.target, assets.sMUSD[0])) ||
      (lending && !sameAddress(message.target, assets.lendingShares[0])) ||
      (!savings && !lending && order.kind !== 'swap') || savings !== Boolean(prepared.forward)) {
    throw new Error('The quote contains an unexpected protocol target.')
  }
  const combined = !savings && fee > 0n && sameAddress(source, feeToken)
  const permissions = []
  if (order.kind !== 'withdraw') permissions.push([source, order.kind === 'deposit' ? message.target : gateway, amount + (combined ? fee : 0n)])
  if (fee > 0n && !combined) permissions.push([feeToken, gateway, fee])
  if (!Array.isArray(prepared.permits) || prepared.permits.length !== permissions.length) {
    throw new Error('The quote contains unexpected token permissions.')
  }
  const permits = prepared.permits.map((data, index) => {
    const permit = typedData(data, 'Permit', chainId)
    const [token, spender, value] = permissions[index]
    if (!sameAddress(permit.domain.verifyingContract, token) || !sameAddress(permit.message.owner, order.payer) ||
        !sameAddress(permit.message.spender, spender) || permit.message.value !== value.toString() ||
        permit.message.deadline !== message.deadline) throw new Error('The quote contains an unsafe token permission.')
    return permit
  })
  const forward = savings ? typedData(prepared.forward, 'ForwardRequest', chainId) : undefined
  if (forward) {
    const expected = encodeFunctionData({ abi: savingsAbi, functionName: order.kind, args: [amount] })
    if (!sameAddress(forward.domain.verifyingContract, chainId === 31611 ? '0x5fa3d34f6c1537a0393098f0e124064b66ce8e24' : '0xe6f919e62c370ef04edf4ca5e2a901ea1aa87085') ||
        forward.domain.name !== 'SatsRelay Vault' || forward.domain.version !== '1' ||
        !sameAddress(forward.message.from, order.payer) || !sameAddress(forward.message.to, assets.sMUSD[0]) ||
        forward.message.value !== '0' || forward.message.gas !== '550000' ||
        forward.message.validUntilTime !== message.deadline || forward.message.data !== expected || prepared.data !== expected) {
      throw new Error('The quote contains an unsafe savings request.')
    }
  }

  const signature = await signTypedData(action)
  const signedPermits = []
  for (const permit of permits) signedPermits.push(await signTypedData(permit))
  return {
    order, quote: prepared.quote, minimum: prepared.minimum, signature, permits: signedPermits,
    ...(forward && { forwardNonce: forward.message.nonce, forwardSignature: await signTypedData(forward) }),
  }
}

export const sponsoredCallGateways = Object.freeze({
  31611: '0x00fc78298edc07b475659db63caebe80edb1d901',
  31612: '0x637cff1ab214a26409f18ada6e2133df0ff9230c',
})

export const sponsoredCallForwarders = Object.freeze({
  31611: '0x8e2a518b842c54b0d748f053dbb4ed7a8e91caed',
  31612: '0x8e40ef5d46f7393c38e308d579d361ff53a0d53c',
})

export const sponsoredSmartAccountFactories = Object.freeze({
  31611: '0xea0bb956dfc02136ff33368054028b5e1af537b9',
  31612: '0xb0cef46a9d6a519df6d65c8b2cd52192d250e7cb',
})

export const sponsoredPermitCallGateways = Object.freeze({
  31611: '0xf6e551781bd19e1ed8df95b830fb6dd1b60d79ec',
  31612: '0xc1c398ac5efef9d2cf5467f4ee03bdb48cfbc36a',
})

export const sponsoredSeparateFeeGateways = Object.freeze({
  31611: '0x75d628843ac7b956e0ff8ae5f403cf99a8b7cc63',
  31612: '0xd3a14681a32a5afd61ab71b33617f63c30b19c21',
})

export const sponsoredMultiAssetGateways = Object.freeze({
  31611: '0xf075bc673908b46059d6effd47b209966b38be0b',
  31612: '0x07ee23f5d9674dca010d2b3a4777bc742284161e',
})

export const sponsoredNftTransferGateways = Object.freeze({
  31611: '0x9e9a3972f0649c9e0c945d40cf44678db974ad6b',
  31612: '0xb389a8edc5f4649611fdc88802ab3056150a11ca',
})

export const sponsoredNativeForwarders = Object.freeze({
  31611: '0x24fc6479fdb812a70832dab7e4f9bd80f46b257a',
  31612: '0xf30c3f2dcf3b1cad0f0d334e5e55a90fcdd68e45',
})

const nftTransferParameters = parseAbiParameters('uint256 tokenId,address recipient')

export function encodeNftTransfer({ tokenId, recipient }) {
  return encodeAbiParameters(nftTransferParameters, [tokenId, recipient])
}

const multiCallParameters = parseAbiParameters('((address token,uint256 amount)[] inputs,(address token,uint256 amount)[] outputs,bytes calldataToTarget)')

export function encodeMultiAssetPermitCall({ inputs, outputs, calldataToTarget }) {
  const sorted = items => [...items].sort((a, b) => BigInt(a.token) < BigInt(b.token) ? -1 : BigInt(a.token) > BigInt(b.token) ? 1 : 0)
  return encodeAbiParameters(multiCallParameters, [{ inputs: sorted(inputs), outputs: sorted(outputs), calldataToTarget }])
}

const permitCallParameters = parseAbiParameters('(address inputToken, uint256 inputAmount, address outputToken, uint256 minimumOutput, bytes calldataToTarget)')

export function encodePermitCall(details) {
  return encodeAbiParameters(permitCallParameters, [details])
}

export async function signSponsoredCall(order, prepared, signTypedData, { chainId, signAuthorization, contractWalletForwarder } = {}) {
  const contractWallet = order.execution === 'contract-wallet'
  if (contractWallet && (!/^0x[0-9a-f]{40}$/i.test(contractWalletForwarder) || sameAddress(contractWalletForwarder, zeroAddress) ||
      prepared.execution?.mode !== 'contract-wallet' || prepared.authorization || prepared.feePermit || (order.value ?? '0') !== '0')) {
    throw new Error('The quote does not use the configured contract wallet forwarder.')
  }
  const nativeForwarded = order.execution === 'forwarded-native'
  const nft = order.execution === 'nft-transfer' ? decodeAbiParameters(nftTransferParameters, order.data) : null
  const smart = order.execution === 'smart-account'
  const multiTrade = order.execution === 'permit-call-multi-asset' ? decodeAbiParameters(multiCallParameters, order.data)[0] : null
  const separateFee = order.execution === 'permit-call-separate-fee'
  const trade = separateFee || order.execution === 'permit-call' ? decodeAbiParameters(permitCallParameters, order.data)[0] : null
  const gateway = contractWallet ? contractWalletForwarder : nativeForwarded ? sponsoredNativeForwarders[chainId] : nft ? sponsoredNftTransferGateways[chainId] : multiTrade ? sponsoredMultiAssetGateways[chainId] : trade ? (separateFee ? sponsoredSeparateFeeGateways : sponsoredPermitCallGateways)[chainId] : smart ? sponsoredSmartAccountFactories[chainId] : prepared.feePermit ? sponsoredCallForwarders[chainId] : sponsoredCallGateways[chainId]
  if (smart && (prepared.feePermit || prepared.authorization || !/^0x[0-9a-f]{40}$/i.test(prepared.smartAccount))) {
    throw new Error('The quote does not use the requested smart account.')
  }
  const { domain, message, primaryType } = prepared.typedData ?? {}
  const quote = prepared.quote
  const assets = chainId === 31611 ? testnetAssets : mainnetAssets
  const aurove = chainId === 31612 ? { avBTCm: ["0xf333171788de7005695b2e8fb9cae97ba9c4dd7a"], avMEZOm: ["0xb894b11a78b762c82cb095148f5bc11dc93c3560"] } : {}
  const token = Object.hasOwn(assets, quote?.symbol) ? assets[quote.symbol][0] : Object.hasOwn(aurove, quote?.symbol) ? aurove[quote.symbol][0] : undefined
  if (nativeForwarded && (!prepared.feePermit || prepared.authorization || !/^[1-9][0-9]*$/.test(order.value) ||
      quote?.nativeValueWei !== order.value || !/^[1-9][0-9]{0,37}$/.test(quote?.maxGasCostWei) ||
      BigInt(quote.maxGasCostWei) <= BigInt(order.value))) {
    throw new Error('The quote does not match the requested native BTC value.')
  }
  if (nft && (!prepared.feePermit || prepared.authorization || !['MEZO', 'MUSD'].includes(quote?.symbol))) {
    throw new Error('The quote does not use the requested NFT transfer flow.')
  }
  const multiFeeInput = multiTrade?.inputs.find(asset => sameAddress(asset.token, token))
  if (multiTrade && (!prepared.feePermit || prepared.authorization || !['MEZO', 'MUSD'].includes(quote?.symbol))) {
    throw new Error('The quote does not use the requested multi-asset permit flow.')
  }
  const distinctInput = trade && !sameAddress(trade.inputToken, token) ? trade : null
  if (!gateway || primaryType !== 'SponsoredCall' || domain?.chainId !== chainId ||
      domain.name !== 'SatsRelay Sponsored Payment' || domain.version !== '2' ||
      !sameAddress(domain.verifyingContract, gateway) || !sameAddress(message?.payer, order.payer) ||
      !sameAddress(message.target, order.target) || !sameAddress(message.id, order.id) ||
      message.dataHash !== keccak256(order.data) || message.value !== (order.value ?? '0') ||
      !token || !sameAddress(message.feeToken, token) || !/^[1-9][0-9]{0,77}$/.test(quote.amount) ||
      message.feeAmount !== quote.amount || (trade ? (distinctInput && (!separateFee || !['MEZO', 'MUSD'].includes(quote.symbol))) || !prepared.feePermit || Boolean(prepared.authorization) : !['MEZO', 'MUSD'].includes(quote.symbol) && !sameAddress(order.target, token)) ||
      message.maxGasCost !== quote.maxGasCostWei || !/^[1-9][0-9]{0,37}$/.test(quote.maxGasCostWei) ||
      message.gasOverhead !== String(57000 + (prepared.authorization ? 25000 : 0) + 16 * ((order.data.length - 2) / 2)) ||
      message.deadline !== String(quote.expires) ||
      quote.expires <= Date.now() / 1000) throw new Error('The sponsorship quote does not match the approved call.')
  const requested = prepared.authorization
  const permit = prepared.feePermit ? typedData(prepared.feePermit, 'Permit', chainId) : null
  if (permit && (requested || !sameAddress(permit.domain.verifyingContract, token) ||
      permit.domain.version !== '1' || !sameAddress(permit.message.owner, order.payer) ||
      !sameAddress(permit.message.spender, gateway) || permit.message.value !== (BigInt(quote.amount) + (multiFeeInput?.amount ?? (distinctInput ? 0n : trade?.inputAmount ?? 0n))).toString() ||
      permit.message.deadline !== message.deadline || !/^\d{1,78}$/.test(permit.message.nonce))) {
    throw new Error('The fee permit does not match the sponsored call.')
  }
  const inputPermit = prepared.inputPermit ? typedData(prepared.inputPermit, 'Permit', chainId) : null
  if (Boolean(inputPermit) !== Boolean(distinctInput) || (inputPermit && (
      !sameAddress(inputPermit.domain.verifyingContract, distinctInput.inputToken) || inputPermit.domain.version !== '1' ||
      !sameAddress(inputPermit.message.owner, order.payer) || !sameAddress(inputPermit.message.spender, gateway) ||
      inputPermit.message.value !== distinctInput.inputAmount.toString() || inputPermit.message.deadline !== message.deadline ||
      !/^\d{1,78}$/.test(inputPermit.message.nonce)))) throw new Error('The input permit does not match the sponsored call.')
  const nftPermit = prepared.nftPermit
  let nftTyped
  if (nftPermit) {
    const { domain: permitDomain, message: permitMessage, primaryType: permitType } = nftPermit
    if (!nft || permitType !== 'Permit' || permitDomain?.chainId !== chainId ||
        permitDomain.version !== '1' || !sameAddress(permitDomain.verifyingContract, order.target) ||
        !sameAddress(permitMessage?.spender, gateway) || permitMessage.tokenId !== nft[0].toString() ||
        permitMessage.deadline !== message.deadline || !/^\d{1,78}$/.test(permitMessage.nonce)) {
      throw new Error('The NFT permit does not match the sponsored transfer.')
    }
    nftTyped = {
      domain: permitDomain, primaryType: 'Permit',
      types: { Permit: fields([['spender', 'address'], ['tokenId', 'uint256'], ['nonce', 'uint256'], ['deadline', 'uint256']]) },
      message: permitMessage,
    }
  }
  const multiPermits = prepared.inputPermits ?? []
  const expectedInputs = multiTrade?.inputs ?? []
  if (!Array.isArray(multiPermits) || multiPermits.length !== expectedInputs.length) throw new Error('The quote does not contain all input permits.')
  const permissions = expectedInputs.map((asset, index) => {
    const entry = multiPermits[index]
    if (sameAddress(asset.token, token) && entry === null) return null
    const permission = typedData(entry, 'Permit', chainId)
    if (sameAddress(asset.token, token) || !sameAddress(permission.domain.verifyingContract, asset.token) ||
        permission.domain.version !== '1' || !sameAddress(permission.message.owner, order.payer) ||
        !sameAddress(permission.message.spender, gateway) || permission.message.value !== asset.amount.toString() ||
        permission.message.deadline !== message.deadline || !/^\d{1,78}$/.test(permission.message.nonce)) {
      throw new Error('An input permit does not match the sponsored call.')
    }
    return permission
  })
  if (requested && (!sameAddress(requested.address, gateway) || requested.chainId !== chainId ||
      !Number.isSafeInteger(requested.nonce) || requested.nonce < 0 || typeof signAuthorization !== 'function')) {
    throw new Error('This target needs EIP-7702. Configure the app contract to trust the SatsRelay forwarder to use typed-data signing.')
  }
  const signature = await signTypedData({
    domain, primaryType,
    types: { SponsoredCall: fields([['payer', 'address'], ['sponsor', 'address'], ['target', 'address'],
      ['dataHash', 'bytes32'], ['value', 'uint256'], ['feeToken', 'address'], ['feeAmount', 'uint256'], ['maxGasCost', 'uint256'], ['gasOverhead', 'uint256'], ['id', 'bytes32'], ['deadline', 'uint256']]) },
    message: { ...message, value: BigInt(message.value), feeAmount: BigInt(message.feeAmount), maxGasCost: BigInt(message.maxGasCost),
      gasOverhead: BigInt(message.gasOverhead), deadline: BigInt(message.deadline) },
  })
  const signed = requested ? await signAuthorization(requested) : undefined
  const authorization = signed && { address: signed.address, chainId: Number(signed.chainId), nonce: Number(signed.nonce),
    yParity: Number(signed.yParity), r: signed.r, s: signed.s }
  const feePermit = permit ? await signTypedData(permit) : undefined
  const signedInputPermit = inputPermit ? await signTypedData(inputPermit) : undefined
  const signedInputs = []
  for (const permission of permissions) signedInputs.push(permission ? await signTypedData(permission) : null)
  return { order, quote, signature, authorization, feePermit, inputPermit: signedInputPermit,
    ...(multiTrade ? { inputPermits: signedInputs } : {}),
    ...(nftTyped ? { nftPermit: await signTypedData(nftTyped) } : {}) }
}

export const nftApprovalFundingGateway = '0xacac93ea772d583190aa427e6bc9ea60f562feb6'
const nftApprovalAbi = parseAbi(['function approve(address spender,uint256 tokenId)'])
const approvalFundingAbi = parseAbi([
  'function fundApproval(address collection,uint256 tokenId,address spender)',
  'event ApprovalGasFunded(address indexed owner,address indexed collection,uint256 indexed tokenId,address spender,uint256 amount)',
])

function verifyNftApprovalFunding(request, quote) {
  if (quote?.status !== 'funding-required') throw new Error('No approval funding is required.')
  const { order, approval } = quote
  const tokenId = BigInt(request.tokenId)
  const expectedFunding = encodeFunctionData({ abi: approvalFundingAbi, functionName: 'fundApproval',
    args: [request.collection, tokenId, request.spender] })
  const expectedApproval = encodeFunctionData({ abi: nftApprovalAbi, functionName: 'approve', args: [request.spender, tokenId] })
  if (order.execution !== 'forwarded-native' || !sameAddress(order.payer, request.payer) ||
      !sameAddress(order.target, nftApprovalFundingGateway) || !sameAddress(order.id, request.id) ||
      order.data !== expectedFunding || !sameAddress(approval.from, request.payer) ||
      !sameAddress(approval.to, request.collection) || approval.data !== expectedApproval ||
      !/^0x[0-9a-f]+$/i.test(approval.gas) || !/^0x[0-9a-f]+$/i.test(approval.maxFeePerGas) ||
      !/^0x[0-9a-f]+$/i.test(approval.maxPriorityFeePerGas) ||
      BigInt(approval.maxPriorityFeePerGas) > BigInt(approval.maxFeePerGas) ||
      BigInt(approval.gas) * BigInt(approval.maxFeePerGas) !== BigInt(order.value)) {
    throw new Error('The funding quote does not match the requested NFT approval.')
  }
  return { order, approval, tokenId }
}

export async function signNftApprovalGas(request, quote, signTypedData) {
  const { order } = verifyNftApprovalFunding(request, quote)
  return signSponsoredCall(order, quote.prepared, signTypedData, { chainId: 31611 })
}

export async function sendFundedNftApproval(provider, request, quote, receipt) {
  const { order, approval, tokenId } = verifyNftApprovalFunding(request, quote)
  const chain = await provider.request({ method: 'eth_chainId', params: [] })
  if (typeof chain !== 'string' || BigInt(chain) !== 31611n) throw new Error('Switch your wallet to Mezo Testnet.')
  if (receipt?.status !== 'success') throw new Error('Approval funding is still pending.')
  const funded = parseEventLogs({ abi: approvalFundingAbi, eventName: 'ApprovalGasFunded', logs: receipt.logs })
    .some(event => sameAddress(event.address, nftApprovalFundingGateway) && sameAddress(event.args.owner, request.payer) &&
      sameAddress(event.args.collection, request.collection) && sameAddress(event.args.spender, request.spender) &&
      event.args.tokenId === tokenId && event.args.amount === BigInt(order.value))
  if (!funded) throw new Error('The funding receipt does not match the requested approval.')
  return provider.request({ method: 'eth_sendTransaction', params: [{
    from: approval.from, to: approval.to, data: approval.data, gas: approval.gas,
    maxFeePerGas: approval.maxFeePerGas, maxPriorityFeePerGas: approval.maxPriorityFeePerGas, value: '0x0',
  }] })
}
