import { createPublicClient, createWalletClient, http, isAddress, parseAbi, parseEventLogs } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const [chain, transactionHash, operationHash] = process.argv.slice(2)
const rpc = chain === '31611' ? 'https://rpc.test.mezo.org' :
  chain === '31612' ? (process.env.SATSPAY_MEZO_RPC_URL || 'https://mezo.drpc.org') : undefined
const paymaster = chain === '31611' ? process.env.SATSRELAY_TESTNET_TOKEN_PAYMASTER :
  process.env.SATSRELAY_MAINNET_TOKEN_PAYMASTER
const key = process.env.ALL_PRIVATE_KEYS?.trim().replace(/^0x/i, '')
const isHash = value => /^0x[a-f\d]{64}$/i.test(value ?? '')
if (!rpc || !isAddress(paymaster ?? '') || !key || !/^[a-f\d]{64}$/i.test(key) ||
    !isHash(transactionHash) || !isHash(operationHash)) {
  throw new Error('Supply chain ID, bundle transaction hash, UserOperation hash, and paymaster configuration.')
}
const entryPoint = '0x0000000071727de22e5e9d8baf0edac6f37da032'
const abi = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)',
  'function settle(bytes32 opHash,uint256 actualGasCost)',
])
const transport = http(rpc)
const client = createPublicClient({ transport })
if (await client.getChainId() !== Number(chain)) throw new Error('Unexpected chain ID.')
const receipt = await client.waitForTransactionReceipt({ hash: transactionHash, confirmations: 12, timeout: 120_000 })
if (receipt.status !== 'success') throw new Error('The bundle reverted.')
const events = parseEventLogs({ abi, eventName: 'UserOperationEvent',
  logs: receipt.logs.filter(log => log.address.toLowerCase() === entryPoint) })
const matching = events.filter(({ args }) => args.userOpHash.toLowerCase() === operationHash.toLowerCase() &&
  args.paymaster.toLowerCase() === paymaster.toLowerCase())
if (matching.length !== 1) throw new Error('Could not identify a unique paymaster debit in the bundle.')
const { actualGasCost } = matching[0].args
const account = privateKeyToAccount(`0x${key}`)
const wallet = createWalletClient({ account, transport })
const { request } = await client.simulateContract({
  account, address: paymaster, abi, functionName: 'settle', args: [operationHash, actualGasCost],
})
const hash = await wallet.writeContract({ ...request, chain: null })
const settlement = await client.waitForTransactionReceipt({ hash })
if (settlement.status !== 'success') throw new Error('Settlement reverted.')
console.log(JSON.stringify({ operationHash, actualGasCost: actualGasCost.toString(), settlement: hash }))
