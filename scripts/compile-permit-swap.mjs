import { readFile } from 'node:fs/promises'
import solc from 'solc'

export async function compilePermitSwap(contract = 'PermitSwap', testnet = false) {
  const name = contract + '.sol'
  let content = await readFile(new URL('../contracts/' + name, import.meta.url), 'utf8')
  if (testnet) {
    const addresses = {
      '0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186': '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503',
      '0x37cDd11919ec3860eaD9efB8673d7476E5326225': '0x3112908bB72ce9c26a321Eeb22EC8e051F3b6E6a',
      '0x16A76d3cd3C1e3CE843C6680d6B37E9116b5C706': '0x9a1ff7FE3a0F69959A3fBa1F1e5ee18e1A9CD7E9',
      '0x83FE469C636C4081b87bA5b3Ae9991c6Ed104248': '0x4947243CC818b627A5D06d14C4eCe7398A23Ce1A',
      '0x04671C72Aab5AC02A03c1098314b1BB6B560c197': '0xe1a26db653708A2AD8F824E92Db9852410e33A59',
      '0xeB5a5d39dE4Ea42C2Aa6A57EcA2894376683bB8E': '0x629320719a6190bd145C277226fd45e7648F950A',
    }
    if (contract === 'PermitVault') content = content
      .replaceAll('0xb4D498029af77680cD1eF828b967f010d06C51CC', '0x6f461c68B2c5492C0F5CCEc5a264d692aA7A8e16')
      .replaceAll('0xE6F919e62c370Ef04EDF4cA5E2a901Ea1aa87085', '0x5fA3D34F6c1537A0393098F0e124064B66cE8E24')
      .replace('if (action.target != LENDING)', 'if (block.chainid == 31611 || action.target != LENDING)')
    if (contract === 'PermitSwap') content = content
      .replace('tokenIn != BTC && tokenOut != BTC', 'tokenIn != BTC && tokenOut != BTC && tokenIn != MEZO && tokenOut != MEZO')
      .replace('tokenIn != BTC, FACTORY', 'tokenIn != BTC && tokenIn != MEZO, FACTORY')
      .replace('tokenOut != BTC, FACTORY', 'tokenOut != BTC && tokenOut != MEZO, FACTORY')
      .replace('token == BTC || token == MUSD', 'token == BTC || token == MEZO || token == MUSD')
    for (const [mainnet, testnetAddress] of Object.entries(addresses)) content = content.replaceAll(mainnet, testnetAddress)
  }
  const output = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources: { [name]: { content } },
    settings: { evmVersion: 'prague', viaIR: true, optimizer: { enabled: true, runs: 300 },
      metadata: { bytecodeHash: 'none' }, outputSelection: { '*': { '*': ['abi','evm.bytecode.object','evm.deployedBytecode.object'] } } },
  })))
  const errors = output.errors?.filter((entry) => entry.severity === 'error') ?? []
  if (errors.length) throw new Error(errors.map((entry) => entry.formattedMessage).join('\n'))
  const { abi, evm } = output.contracts[name][contract]
  return { abi, bytecode: `0x${evm.bytecode.object}`, runtime: `0x${evm.deployedBytecode.object}` }
}

