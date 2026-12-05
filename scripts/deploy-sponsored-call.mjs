import {compileSponsoredPayment} from './compile-sponsored-payment.mjs'
import {createPublicClient,createWalletClient,http,keccak256} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
const artifact=await compileSponsoredPayment(process.argv.includes('--contract-wallet') ? 'SponsoredContractWalletForwarder' : process.argv.includes('--native-forwarder') ? 'SponsoredNativeForwarder' : process.argv.includes('--nft-transfer') ? 'SponsoredNftTransfer' : process.argv.includes('--multi-asset') ? 'SponsoredMultiAssetCall' : process.argv.includes('--permit-call') ? 'SponsoredPermitCall' : process.argv.includes('--smart-account') ? 'SponsoredSmartAccountFactory' : process.argv.includes('--forwarder') ? 'SponsoredCallForwarder' : 'SponsoredCallGateway')
const account=privateKeyToAccount('0x'+process.env.ALL_PRIVATE_KEYS.trim().replace(/^0x/i,''))
console.log('Runtime',keccak256(artifact.runtime))
await Promise.all([[31611,'https://rpc.test.mezo.org'],[31612,process.env.SATSPAY_MEZO_RPC_URL||'https://mezo-mainnet.boar.network']].map(async ([id,url])=>{
 const transport=http(url),client=createPublicClient({transport})
 if(await client.getChainId()!==id)throw Error('Wrong chain')
 const wallet=createWalletClient({account,transport})
 const hash=await wallet.deployContract({abi:artifact.abi,bytecode:artifact.bytecode,chain:null})
 console.log(id,'transaction',hash)
 const receipt=await client.waitForTransactionReceipt({hash})
 if(receipt.status!=='success'||await client.getCode({address:receipt.contractAddress})!==artifact.runtime)throw Error('Unverified gateway')
 console.log(id,'gateway',receipt.contractAddress)
}))
