import { readFile } from 'node:fs/promises'
import solc from 'solc'
import { createPublicClient, encodeAbiParameters, http, parseAbi, parseAbiParameters } from 'viem'
import { defineChain } from 'viem'

const envFile = new URL('../.env', import.meta.url)
const localEnv = await readFile(envFile, 'utf8').catch(() => '')
for (const line of localEnv.split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
  if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2')
}

const networkName = process.argv[2] ?? 'testnet'
if (!['testnet', 'mainnet'].includes(networkName)) throw new Error('Choose either testnet or mainnet.')
const mainnet = networkName === 'mainnet'
const suffix = mainnet ? 'MAINNET' : 'TESTNET'
const chainId = mainnet ? 31612 : 31611
const rpcUrl = mainnet ? 'https://mezo-mainnet.boar.network' : 'https://rpc.test.mezo.org'
const explorerApi = mainnet ? 'https://api.explorer.mezo.org' : 'https://api.explorer.test.mezo.org'
const explorerUrl = mainnet ? 'https://explorer.mezo.org' : 'https://explorer.test.mezo.org'
const address = process.env[`DYNAMIC_DELEGATE_CONTRACT_ADDRESS_${suffix}`]
const mezoToken = process.env[`MEZO_TOKEN_ADDRESS_${suffix}`] ?? '0x7B7c000000000000000000000000000000000001'
const musdToken = process.env[`MUSD_TOKEN_ADDRESS_${suffix}`] ?? (mainnet ? '0xdd468a1ddc392dcdbef6db6e34e89aa338f9f186' : '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503')
if (!address) throw new Error(`Set DYNAMIC_DELEGATE_CONTRACT_ADDRESS_${suffix} in .env.`)

const chain = defineChain({
  id: chainId,
  name: mainnet ? 'Mezo Mainnet' : 'Mezo Testnet',
  nativeCurrency: { name: 'Bitcoin', symbol: 'BTC', decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
})
const client = createPublicClient({ chain, transport: http(rpcUrl) })
if (await client.getChainId() !== chainId) throw new Error(`RPC chain mismatch for ${networkName}.`)

const addressAbi = parseAbi([
  'function feeRecipient() view returns (address)',
  'function mezoToken() view returns (address)',
  'function musdToken() view returns (address)',
])
const [feeRecipient, configuredMezo, configuredMusd, code] = await Promise.all([
  client.readContract({ address, abi: addressAbi, functionName: 'feeRecipient' }),
  client.readContract({ address, abi: addressAbi, functionName: 'mezoToken' }),
  client.readContract({ address, abi: addressAbi, functionName: 'musdToken' }),
  client.getBytecode({ address }),
])
if (!code || code === '0x') throw new Error(`No contract code at ${address} on ${networkName}.`)
if (configuredMezo.toLowerCase() !== mezoToken.toLowerCase() || configuredMusd.toLowerCase() !== musdToken.toLowerCase()) {
  throw new Error(`Configured token addresses do not match the deployed contract on ${networkName}.`)
}

const source = await readFile(new URL('../contracts/GaslessTransferDelegate.sol', import.meta.url), 'utf8')
const input = {
  language: 'Solidity',
  sources: { 'GaslessTransferDelegate.sol': { content: source } },
  settings: {
    evmVersion: 'london',
    viaIR: true,
    optimizer: { enabled: true, runs: 300 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
}
const compiled = JSON.parse(solc.compile(JSON.stringify(input)))
const errors = (compiled.errors ?? []).filter((entry) => entry.severity === 'error')
if (errors.length) throw new Error(errors.map((entry) => entry.formattedMessage).join('\n'))
const artifact = compiled.contracts['GaslessTransferDelegate.sol'].GaslessTransferDelegate
const constructorArgs = encodeAbiParameters(parseAbiParameters('address,address,address'), [feeRecipient, configuredMezo, configuredMusd]).slice(2)
const addressResponse = await fetch(`${explorerApi}/api/v2/addresses/${address}`)
if (!addressResponse.ok) throw new Error(`Could not load deployment metadata for ${address} from ${networkName} explorer.`)
const addressInfo = await addressResponse.json()
if (!addressInfo.creation_transaction_hash) throw new Error(`Explorer has no deployment transaction for ${address}.`)
const deploymentResponse = await fetch(`${explorerApi}/api/v2/transactions/${addressInfo.creation_transaction_hash}`)
if (!deploymentResponse.ok) throw new Error(`Could not load deployment transaction for ${address} on ${networkName}.`)
const deploymentTransaction = await deploymentResponse.json()
const expectedCreationInput = `0x${artifact.evm.bytecode.object}${constructorArgs}`
if (deploymentTransaction.raw_input.toLowerCase() !== expectedCreationInput.toLowerCase()) {
  throw new Error(`Current source/compiler settings do not reproduce the deployed bytecode on ${networkName}; refusing to submit verification.`)
}

const compilerVersion = `v${solc.version().split('.Emscripten')[0]}`
const compilerConfigResponse = await fetch(`${explorerApi}/api/v2/smart-contracts/verification/config`)
if (!compilerConfigResponse.ok) throw new Error(`Could not load ${networkName} explorer verification settings.`)
const compilerConfig = await compilerConfigResponse.json()
if (!compilerConfig.solidity_compiler_versions.includes(compilerVersion)) throw new Error(`Explorer does not list compiler ${compilerVersion}.`)

const currentAddressResponse = await fetch(`${explorerApi}/api/v2/addresses/${address}`)
if (!currentAddressResponse.ok) throw new Error(`Could not check verification status for ${address} on ${networkName}.`)
const currentAddress = await currentAddressResponse.json()
if (currentAddress.is_verified) {
  console.info(`${networkName} contract is already verified: ${address}`)
  console.info(`Explorer: ${explorerUrl}/address/${address}?tab=contract`)
  process.exit(0)
}

const form = new FormData()
form.set('compiler_version', compilerVersion)
form.set('contract_name', 'GaslessTransferDelegate')
form.set('license_type', 'mit')
form.set('autodetect_constructor_args', 'false')
form.set('constructor_args', constructorArgs)
form.set('files[0]', new Blob([JSON.stringify(input)], { type: 'application/json' }), 'standard-input.json')

const response = await fetch(`${explorerApi}/api/v2/smart-contracts/${address}/verification/via/standard-input`, { method: 'POST', body: form })
const resultText = await response.text()
let result
try { result = JSON.parse(resultText) } catch { result = { message: resultText } }
if (!response.ok) throw new Error(`${networkName} verification request failed (${response.status}): ${JSON.stringify(result)}`)
console.info(`${networkName} verification submitted for ${address}.`)
console.info(JSON.stringify(result))
console.info(`Explorer: ${explorerUrl}/address/${address}?tab=contract`)
