import { createPublicClient, createWalletClient, http, isAddress, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { compileSponsoredPayment } from './compile-sponsored-payment.mjs'

const [chain, mezo, musd] = process.argv.slice(2)
const rpc = chain === '31611' ? 'https://rpc.test.mezo.org' :
  chain === '31612' ? (process.env.SATSPAY_MEZO_RPC_URL || 'https://mezo.drpc.org') : undefined
const ownerKey = process.env.ALL_PRIVATE_KEYS?.trim().replace(/^0x/i, '')
const signer = process.env.SATSRELAY_PAYMASTER_SIGNER_ADDRESS
if (!rpc || !isAddress(mezo ?? '') || !isAddress(musd ?? '') || !isAddress(signer ?? '') ||
    !ownerKey || !/^[a-f\d]{64}$/i.test(ownerKey)) {
  throw new Error('Supply the Mezo chain ID and both fee token addresses, plus deployer credentials and paymaster signer address.')
}
const transport = http(rpc)
const client = createPublicClient({ transport })
const entryPoint = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
if (await client.getChainId() !== Number(chain) || !await client.getCode({ address: entryPoint })) {
  throw new Error('Could not verify the network and EntryPoint.')
}
const { abi, bytecode } = await compileSponsoredPayment('SatsRelayTokenPaymaster')
const wallet = createWalletClient({ account: privateKeyToAccount(`0x${ownerKey}`), transport })
const hash = await wallet.deployContract({ abi, bytecode, args: [signer, mezo, musd], chain: null })
const receipt = await client.waitForTransactionReceipt({ hash })
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Paymaster deployment failed.')
const actualSigner = await client.readContract({
  address: receipt.contractAddress, abi: parseAbi(['function signer() view returns (address)']), functionName: 'signer',
})
if (actualSigner.toLowerCase() !== signer.toLowerCase()) throw new Error('Deployed signer mismatch.')
console.log(JSON.stringify({ chainId: Number(chain), hash, paymaster: receipt.contractAddress }))
