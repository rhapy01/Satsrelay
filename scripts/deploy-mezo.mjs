import { readFile, writeFile } from 'node:fs/promises'
import solc from 'solc'
import { createPublicClient, createWalletClient, http, isAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { defineChain } from 'viem'

const envFile = new URL('../.env', import.meta.url)
const localEnv = await readFile(envFile, 'utf8').catch(() => '')
for (const line of localEnv.split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
  if (!match || process.env[match[1]] !== undefined) continue
  process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2')
}

const networkName = process.argv[2] ?? 'testnet'
if (!['testnet', 'mainnet'].includes(networkName)) throw new Error('Choose either testnet or mainnet.')
const isMainnet = networkName === 'mainnet'
const suffix = isMainnet ? 'MAINNET' : 'TESTNET'
const chain = defineChain({
  id: isMainnet ? 31612 : 31611,
  name: isMainnet ? 'Mezo Mainnet' : 'Mezo Testnet',
  nativeCurrency: { name: 'Bitcoin', symbol: 'BTC', decimals: 18 },
  rpcUrls: { default: { http: [isMainnet ? 'https://mezo-mainnet.boar.network' : 'https://rpc.test.mezo.org'] } },
  blockExplorers: { default: { name: 'Mezo Explorer', url: isMainnet ? 'https://explorer.mezo.org' : 'https://explorer.test.mezo.org' } },
  testnet: !isMainnet,
})
const mezoToken = process.env[`MEZO_TOKEN_ADDRESS_${suffix}`] ?? '0x7B7c000000000000000000000000000000000001'
const musdToken = process.env[`MUSD_TOKEN_ADDRESS_${suffix}`] ?? (isMainnet ? '0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186' : '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503')
const sharedPrivateKey = process.env.ALL_PRIVATE_KEYS?.trim().replace(/^0x/i, '')
if (!sharedPrivateKey || !/^[0-9a-fA-F]{64}$/.test(sharedPrivateKey)) throw new Error('Set ALL_PRIVATE_KEYS in .env to one 32-byte EVM private key (with or without 0x).')
if (![mezoToken, musdToken].every((address) => isAddress(address)) || mezoToken.toLowerCase() === musdToken.toLowerCase()) {
  throw new Error('Token addresses are invalid or duplicated.')
}
if (isMainnet) console.warn('MAINNET DEPLOYMENT: this will spend real BTC and enable real-value transactions.')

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
const account = privateKeyToAccount(`0x${sharedPrivateKey}`)
const feeRecipient = account.address
const transport = http(chain.rpcUrls.default.http[0])
const publicClient = createPublicClient({ chain, transport })
const walletClient = createWalletClient({ account, chain, transport })
const chainId = await publicClient.getChainId()
if (chainId !== chain.id) throw new Error(`RPC chain mismatch: expected ${chain.id}, received ${chainId}.`)

console.info(`Deploying delegate from ${account.address} to ${chain.name} (${chainId}).`)
console.info(`Collected service fees will be sent to relayer ${feeRecipient}.`)
const hash = await walletClient.deployContract({
  account,
  chain,
  abi: artifact.abi,
  bytecode: `0x${artifact.evm.bytecode.object}`,
  args: [feeRecipient, mezoToken, musdToken],
})
console.info(`Deployment submitted: ${hash}`)
const receipt = await publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Delegate deployment did not produce a successful contract receipt.')
const deployedCode = await publicClient.getBytecode({ address: receipt.contractAddress })
if (!deployedCode || deployedCode === '0x') throw new Error('Deployment receipt succeeded but the contract has no bytecode.')
console.info(`Delegate deployed at ${receipt.contractAddress}`)
console.info(`Explorer: ${chain.blockExplorers.default.url}/address/${receipt.contractAddress}`)
const delegateEnvName = `DYNAMIC_DELEGATE_CONTRACT_ADDRESS_${suffix}`
const envLines = localEnv.split(/\r?\n/)
const delegateLineIndex = envLines.findIndex((line) => new RegExp(`^\\s*${delegateEnvName}\\s*=`).test(line))
if (delegateLineIndex >= 0) envLines[delegateLineIndex] = `${delegateEnvName}=${receipt.contractAddress}`
else envLines.push(`${delegateEnvName}=${receipt.contractAddress}`)
await writeFile(envFile, `${envLines.join('\n').replace(/\n*$/, '')}\n`, 'utf8')
console.info(`Saved ${delegateEnvName} to .env.`)
