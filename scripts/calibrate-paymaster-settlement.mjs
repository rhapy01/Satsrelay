import assert from 'node:assert/strict'
import { concatHex, createPublicClient, createWalletClient, encodeAbiParameters, erc20Abi, http, keccak256, padHex, parseAbiParameters, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { compileSponsoredPayment } from './compile-sponsored-payment.mjs'

const url = process.argv[2] ?? 'http://127.0.0.1:18764'
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
const transport = http(url, { timeout: 20_000 })
const client = createPublicClient({ transport })
const chainId = await client.getChainId()
assert.ok(chainId === 31611 || chainId === 31612, 'Use a local Mezo fork.')
const mezo = '0x7B7c000000000000000000000000000000000001'
const musd = chainId === 31611 ? '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503' : '0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186'
const entryPoint = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
const owner = privateKeyToAccount(generatePrivateKey())
const payer = privateKeyToAccount(generatePrivateKey())
const wallet = createWalletClient({ account: owner, transport })
const payerWallet = createWalletClient({ account: payer, transport })
for (const address of [owner.address, payer.address, entryPoint]) {
  await client.request({ method: 'anvil_setBalance', params: [address, toHex(10n ** 18n)] })
}
const receipt = async hash => {
  const result = await client.waitForTransactionReceipt({ hash, timeout: 30_000 })
  assert.equal(result.status, 'success', hash)
  return result
}
const { abi, bytecode } = await compileSponsoredPayment('SatsRelayTokenPaymaster')
const { contractAddress: paymaster } = await receipt(await wallet.deployContract({ abi, bytecode, args: [owner.address, mezo, musd], chain: null }))
const holders = process.argv.slice(3)
if (!holders.length) holders.push('0x7efb386675d75280D39Aae42964A6776DE0ee0bD', '0x9CBc1537d255768b431488305b1C7EFc2ac95022',
  '0xE639b9B1fb72C8ea2Fea246Ba0ad0ed7ddfB0E1C', '0x2E529ff21a21175F258DE697Bbd80ed03080d32a', '0x4d094eA480140e19f0e1488D31751b0dd7B757fa')
const quoteAbi = parseAbiParameters('(address token,uint128 maximumTokenCharge,uint128 maximumGasCost,uint128 settlementBudget,uint48 validUntil,bytes32 project)')
const digestAbi = parseAbiParameters('uint256,address,bytes32,(address token,uint128 maximumTokenCharge,uint128 maximumGasCost,uint128 settlementBudget,uint48 validUntil,bytes32 project)')
const opAbi = parseAbiParameters('address,uint256,bytes32,bytes32,bytes32,uint256,bytes32,bytes32')
const zeroWord = padHex('0x00', { size: 32 })
const gasFields = concatHex([padHex(toHex(180_000), { size: 16 }), padHex(toHex(80_000), { size: 16 })])
const project = keccak256('0x01')
const charge = 10n ** 17n
const nativeCost = 1_000_000_000n
const results = []
const impersonate = async (address, action) => {
  await client.request({ method: 'anvil_setBalance', params: [address, toHex(10n ** 18n)] })
  await client.request({ method: 'anvil_impersonateAccount', params: [address] })
  try { return await action(createWalletClient({ account: address, transport })) }
  finally { await client.request({ method: 'anvil_stopImpersonatingAccount', params: [address] }) }
}
for (const [symbol, token] of Object.entries({ MUSD: musd, MEZO: mezo })) {
  const balanceOf = address => client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] })
  const balances = await Promise.all(holders.map(address => balanceOf(address).catch(() => 0n)))
  const holder = holders[balances.findIndex(value => value >= charge)]
  if (!holder) { results.push({ symbol, skipped: "Fixture balance unavailable on this fork" }); continue }
  await impersonate(holder, async unlocked => receipt(await unlocked.writeContract({
    address: token, abi: erc20Abi, functionName: 'transfer', args: [payer.address, charge], chain: null,
  })))
  await receipt(await payerWallet.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [paymaster, charge], chain: null }))
  const quote = { token, maximumTokenCharge: charge, maximumGasCost: nativeCost, settlementBudget: nativeCost,
    validUntil: Number((await client.getBlock()).timestamp) + 120, project }
  const operation = keccak256(encodeAbiParameters(opAbi, [
    payer.address, 0n, keccak256('0x'), keccak256('0x'), zeroWord, 0n, zeroWord, gasFields,
  ]))
  const signature = await owner.sign({ hash: keccak256(encodeAbiParameters(digestAbi, [BigInt(chainId), paymaster, operation, quote])) })
  const op = { sender: payer.address, nonce: 0n, initCode: '0x', callData: '0x', accountGasLimits: zeroWord,
    preVerificationGas: 0n, gasFees: zeroWord, paymasterAndData: concatHex([paymaster, gasFields, encodeAbiParameters(quoteAbi, [quote]), signature]), signature: '0x' }
  const opHash = keccak256(token)
  await impersonate(entryPoint, async unlocked => receipt(await unlocked.writeContract({
    address: paymaster, abi, functionName: 'validatePaymasterUserOp', args: [op, opHash, nativeCost], chain: null,
  })))
  assert.equal(await balanceOf(payer.address), 0n)
  const gas = await client.estimateContractGas({ account: owner.address, address: paymaster, abi,
    functionName: 'settle', args: [opHash, nativeCost / 2n] })
  const { gasUsed } = await receipt(await wallet.writeContract({
    address: paymaster, abi, functionName: 'settle', args: [opHash, nativeCost / 2n], gas, chain: null,
  }))
  const paid = await balanceOf(payer.address)
  const claimable = await client.readContract({ address: paymaster, abi, functionName: 'credit', args: [payer.address, token] })
  assert.equal(paid + claimable, charge / 4n)
  assert.equal(await client.readContract({ address: paymaster, abi, functionName: 'credit', args: [owner.address, token] }), charge * 3n / 4n)
  results.push({ symbol, mode: paid ? 'automatic-refund' : 'claimable-refund', gasUsed: Number(gasUsed), executionGasLimit: Number(gas) })
}
assert.ok(results.some(result => result.gasUsed), "No token settlement was measured.")
console.log(JSON.stringify({ chainId, results }, null, 2))
