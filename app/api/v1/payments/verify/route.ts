import { getAddress, parseEventLogs, TransactionReceiptNotFoundError } from 'viem'
import { hexOfSize, parseOrder, paymentAbi, paymentClient, testnetPaymentClient, paymentError, PaymentError, paymentGateway } from '@/lib/payments'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams
    const hash = params.get('hash')
    if (!hexOfSize(hash, 32)) throw new PaymentError(400, 'Provide a transaction hash.')
    const chainId = Number(params.get('chainId') ?? 31612)
    if (chainId !== 31611 && chainId !== 31612) throw new PaymentError(400, 'Choose Mezo Mainnet or Testnet.')
    const client = chainId === 31611 ? testnetPaymentClient : paymentClient
    const order = parseOrder(Object.fromEntries(params), chainId)
    const gateway = await paymentGateway(chainId)
    const receipt = await client.getTransactionReceipt({ hash })
    if (receipt.status === 'reverted') return Response.json({ status: 'reverted' })

    const amount = BigInt(order.amount)
    const token = getAddress(order.token)
    const settled = receipt.to && getAddress(receipt.to) === gateway && getAddress(receipt.from) === order.sponsor &&
      parseEventLogs({ abi: paymentAbi, eventName: 'PaymentSettled', logs: receipt.logs }).some(({ address, args }) =>
        getAddress(address) === gateway && args.id.toLowerCase() === order.id.toLowerCase() &&
        getAddress(args.payer) === order.payer && getAddress(args.sponsor) === order.sponsor &&
        getAddress(args.token) === token && getAddress(args.recipient) === order.recipient && args.amount === amount,
      ) &&
      parseEventLogs({ abi: paymentAbi, eventName: 'Transfer', logs: receipt.logs }).some(({ address, args }) =>
        getAddress(address) === token && getAddress(args.from) === order.payer &&
        getAddress(args.to) === order.recipient && args.value === amount,
      )
    if (!settled) return Response.json({ status: 'mismatch' })

    const [tip, block] = await Promise.all([
      client.getBlockNumber({ cacheTime: 0 }),
      client.getBlock({ blockNumber: receipt.blockNumber }),
    ])
    const confirmations = tip - receipt.blockNumber + 1n
    if (block.hash !== receipt.blockHash || confirmations < 2n) return Response.json({ status: 'pending' })
    return Response.json({
      status: 'confirmed',
      chainId,
      hash: receipt.transactionHash,
      id: order.id,
      confirmations: confirmations.toString(),
      blockTimestamp: block.timestamp.toString(),
    })
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return Response.json({ status: 'pending' })
    return paymentError(error)
  }
}
