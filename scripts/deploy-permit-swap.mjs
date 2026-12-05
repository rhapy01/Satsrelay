import { compilePermitSwap } from './compile-permit-swap.mjs'
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, encodeAbiParameters, stringToHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const testnet = process.argv.includes('--testnet')
const vault = process.argv.includes('--vault')
const { abi, bytecode, runtime } = await compilePermitSwap(vault ? 'PermitVault' : 'PermitSwap', testnet)
console.log('Runtime hash', keccak256(runtime))
if (process.argv.includes('--compile-only')) process.exit(0)
const key = process.env.ALL_PRIVATE_KEYS?.trim().replace(/^0x/i, '')
if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new Error('Set the existing deployment wallet key.')
const transport = http(testnet ? 'https://rpc.test.mezo.org' : process.env.SATSPAY_MEZO_RPC_URL ?? 'https://mezo-mainnet.boar.network')
const client = createPublicClient({ transport })
if (await client.getChainId() !== (testnet ? 31611 : 31612)) throw new Error('Wrong Mezo network.')
const wallet = createWalletClient({ account: privateKeyToAccount(`0x${key}`), transport })
const hash = await wallet.deployContract({ abi, bytecode, chain: null })
console.log('Deployment transaction', hash)
const receipt = await client.waitForTransactionReceipt({ hash })
if (receipt.status !== 'success' || !receipt.contractAddress || await client.getCode({ address: receipt.contractAddress }) !== runtime) throw new Error('Deployment could not be verified.')
if (vault) {
  const forwarder = testnet ? '0x5fA3D34F6c1537A0393098F0e124064B66cE8E24' : '0xE6F919e62c370Ef04EDF4cA5E2a901Ea1aa87085'
  const abi = parseAbi(['function domains(bytes32) view returns(bool)', 'function registerDomainSeparator(string,string)'])
  const name = 'SatsRelay Vault'
  const version = '1'
  const domain = keccak256(encodeAbiParameters(
    [{type:'bytes32'}, {type:'bytes32'}, {type:'bytes32'}, {type:'uint256'}, {type:'address'}],
    [...['EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',name,version].map((s) => keccak256(stringToHex(s))),BigInt(testnet ? 31611 : 31612),forwarder],
  ))
  if (!await client.readContract({ address: forwarder, abi, functionName: 'domains', args: [domain] })) {
    const registration = await wallet.writeContract({ address: forwarder, abi, functionName: 'registerDomainSeparator', args: [name, version], chain: null })
    if ((await client.waitForTransactionReceipt({ hash: registration })).status !== 'success') throw new Error('Vault signing domain registration failed.')
    console.log('Forwarder registry transaction',registration)
  }
}
console.log((testnet ? (vault ? 'PROJECT_PERMIT_VAULT_TESTNET=' : 'PROJECT_PERMIT_SWAP_TESTNET=') : vault ? 'PERMIT_VAULT_MAINNET=' : 'PERMIT_SWAP_ALL_ROUTES_MAINNET=') + receipt.contractAddress)
