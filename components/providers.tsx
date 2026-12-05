'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createConfig, http, WagmiProvider } from 'wagmi'
import { injected } from 'wagmi/connectors'
import { mezoMainnet, mezoTestnet } from '@/lib/mezo'

const config = createConfig({
  chains: [mezoTestnet, mezoMainnet],
  connectors: [injected()],
  transports: { [mezoTestnet.id]: http(), [mezoMainnet.id]: http() },
})

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient())
  return <WagmiProvider config={config}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></WagmiProvider>
}
