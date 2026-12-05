import { PaymentError, paymentError } from '@/lib/payments'

export async function POST() {
  return paymentError(new PaymentError(410, 'Create a project with a password to manage your API keys.'))
}
