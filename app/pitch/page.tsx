import type { Metadata } from 'next'
import { PitchDeck } from '@/components/pitch-deck'
import './pitch.css'

export const metadata: Metadata = {
  title: 'SatsRelay Pitch Deck',
  description: 'SatsRelay pays the Mezo BTC network fee. Users pay the service fee in a supported token.',
  alternates: { canonical: '/pitch' },
}

export default function PitchPage() {
  return <PitchDeck />
}
