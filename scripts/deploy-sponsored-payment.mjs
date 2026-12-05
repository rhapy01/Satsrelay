import { compileSponsoredPayment } from './compile-sponsored-payment.mjs'
import { createPublicClient, createWalletClient, http, keccak256 } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const rpc = process.env.SATSPAY_MEZO_RPC_URL ?? 'https://mezo-mainnet.boar.network'
const key = process.env.SPONSORED_PAYMENT_DEPLOYER_KEY
if (!/^0x[0-9a-f]{64}$/i.test(key ?? '')) throw new Error('Set SPONSORED_PAYMENT_DEPLOYER_KEY to a funded deployment wallet.')
const artifact = await compileSponsoredPayment()
const transport = http(rpc)
const client = createPublicClient({ transport })
if (await client.getChainId() !== 31612) throw new Error('Use Mezo chain ID 31612.')
const account = privateKeyToAccount(key)
const wallet = createWalletClient({ account, transport })
const hash = await wallet.deployContract({ ...artifact, chain: null })
console.log('Deployment transaction', hash)
const receipt = await client.waitForTransactionReceipt({ hash })
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Gateway deployment failed.')
const deployed = await client.getCode({ address: receipt.contractAddress })
if (deployed !== artifact.runtime) throw new Error('Gateway runtime does not match the build.')
console.log('SPONSORED_PAYMENT_GATEWAY_MAINNET=' + receipt.contractAddress)
console.log('Runtime hash', keccak256(artifact.runtime))
