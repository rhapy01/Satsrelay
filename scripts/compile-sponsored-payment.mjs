import { readFile } from 'node:fs/promises'
import solc from 'solc'

export async function compileSponsoredPayment(contract = 'SponsoredPayment') {
  const name = contract + '.sol'
  const content = await readFile(new URL('../contracts/' + name, import.meta.url), 'utf8')
  const compilation = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources: { [name]: { content } },
    settings: {
      evmVersion: 'prague',
      viaIR: ['SponsoredPermitCall', 'SponsoredMultiAssetCall', 'SponsoredNftTransfer'].includes(contract),
      optimizer: { enabled: true, runs: 300 },
      metadata: { bytecodeHash: 'none' },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
    },
  })))
  const errors = compilation.errors?.filter((entry) => entry.severity === 'error') ?? []
  if (errors.length) throw new Error(errors.map((entry) => entry.formattedMessage).join('\n'))
  const { abi, evm } = compilation.contracts[name][contract]
  return { abi, bytecode: `0x${evm.bytecode.object}`, runtime: `0x${evm.deployedBytecode.object}` }
}
