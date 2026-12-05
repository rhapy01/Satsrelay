import { permanentRedirect } from 'next/navigation'

export default function LegacyDefiPage() {
  permanentRedirect('/swap')
}
