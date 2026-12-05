'use client'

import Link from 'next/link'
import { Menu, X } from 'lucide-react'
import { useRef, useState } from 'react'

export function MobileMenu() {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  return <div className="mobile-menu" onKeyDown={(event) => {
    if (event.key === 'Escape' && open) {
      setOpen(false)
      toggle.current?.focus()
    }
  }}>
    <button ref={toggle} type="button" aria-controls="mobile-navigation" aria-expanded={open}
      aria-label={open ? 'Close navigation' : 'Open navigation'} onClick={() => setOpen(!open)}>
      {open ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
    </button>
    <nav id="mobile-navigation" aria-label="Main navigation" hidden={!open}>
      <a href="#platform" onClick={() => setOpen(false)}>Platform</a>
      <Link href="/docs" onClick={() => setOpen(false)}>Docs</Link>
      <Link href="/swap" onClick={() => setOpen(false)}>Swap</Link>
      <Link href="/transfer" onClick={() => setOpen(false)}>Send tokens</Link>
    </nav>
  </div>
}
