import Link from 'next/link'
import Image from 'next/image'

export function Wordmark() {
  return <Link className="wordmark" href="/" aria-label="SatsRelay home">
    <Image className="wordmark-logo wordmark-logo-dark" src="/satsrelay-wordmark.png" alt="" width={2150} height={340} />
    <Image className="wordmark-logo wordmark-logo-light" src="/satsrelay-wordmark-light.png" alt="" width={2150} height={340} />
  </Link>
}
