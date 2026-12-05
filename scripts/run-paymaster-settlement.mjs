import { readFile, rename, writeFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, http, isAddress, parseAbi, parseAbiItem, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const [chain, checkpointPath, firstBlock] = process.argv.slice(2)
const network = chain === '31611' ? 'TESTNET' : chain === '31612' ? 'MAINNET' : null
const paymaster = process.env[`SATSRELAY_${network}_TOKEN_PAYMASTER`]
const key = process.env.ALL_PRIVATE_KEYS?.trim().replace(/^0x/i, '')
if (!network || !checkpointPath || !/^\d+$/.test(firstBlock ?? '') ||
    !isAddress(paymaster ?? '') || !key || !/^[a-f\d]{64}$/i.test(key)) {
  throw new Error('Supply chain ID, checkpoint path, first block, paymaster address and owner credentials.')
}
const entryPoint = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
const rpc = network === 'TESTNET' ? 'https://rpc.test.mezo.org' :
  (process.env.SATSPAY_MEZO_RPC_URL || 'https://mezo.drpc.org')
const client = createPublicClient({ transport: http(rpc) })
const account = privateKeyToAccount(`0x${key}`)
const wallet = createWalletClient({ account, transport: http(rpc) })
if (await client.getChainId() !== Number(chain)) throw new Error('Unexpected RPC chain.')
const abi = parseAbi([
  'function owner() view returns (address)',
  'function reservations(bytes32 opHash) view returns (address payer, (address token, uint128 maximumTokenCharge, uint128 maximumGasCost, uint128 settlementBudget, uint48 validUntil, bytes32 project) quote)',
  'function settle(bytes32 opHash, uint256 actualGasCost)',
  'function releaseExpired(bytes32 opHash)',
])
const owner = await client.readContract({ address: paymaster, abi, functionName: 'owner' })
if (owner.toLowerCase() !== account.address.toLowerCase()) throw new Error('Settlement signer is not the paymaster owner.')
const event = parseAbiItem('event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)')
const identity = `${chain}:${paymaster.toLowerCase()}`
let checkpoint = { identity, next: firstBlock, lastHash: null }
try {
  checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
if (checkpoint.identity !== identity || !/^\d+$/.test(checkpoint.next)) throw new Error('Invalid settlement checkpoint.')
let from = BigInt(checkpoint.next)
if (checkpoint.lastHash && (await client.getBlock({ blockNumber: from - 1n })).hash !== checkpoint.lastHash) {
  throw new Error('A reorganization crossed the settlement checkpoint. Review the last confirmed batch.')
}
const tip = await client.getBlockNumber({ cacheTime: 0 })
const safe = tip - 11n
while (from <= safe) {
  const to = from + 127n < safe ? from + 127n : safe
  const logs = await client.getLogs({ address: entryPoint, event, args: { paymaster }, strict: true, fromBlock: from, toBlock: to })
  for (const log of logs) {
    const { userOpHash, sender, actualGasCost } = log.args
    const [payer, quote] = await client.readContract({ address: paymaster, abi, functionName: 'reservations', args: [userOpHash] })
    if (payer === zeroAddress) continue
    if (payer.toLowerCase() !== sender.toLowerCase()) throw new Error('EntryPoint payer does not match the reservation.')
    const now = (await client.getBlock()).timestamp
    const expired = now >= BigInt(quote.validUntil) + 86_400n
    const call = expired
      ? { functionName: 'releaseExpired', args: [userOpHash] }
      : { functionName: 'settle', args: [userOpHash, actualGasCost] }
    const { request } = await client.simulateContract({ account, address: paymaster, abi, ...call })
    const hash = await wallet.writeContract({ ...request, chain: null })
    const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 12 })
    if (receipt.status !== 'success') throw new Error('Settlement transaction reverted.')
    console.log(JSON.stringify({ userOpHash, hash, expired }))
  }
  const block = await client.getBlock({ blockNumber: to })
  from = to + 1n
  await writeFile(`${checkpointPath}.tmp`, JSON.stringify({ identity, next: from.toString(), lastHash: block.hash }))
  await rename(`${checkpointPath}.tmp`, checkpointPath)
}
