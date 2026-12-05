'use client'

import { useEffect, useState } from 'react'

type KeyInfo = { id: string; prefix: string; createdAt: number }

async function keysRequest(method: string, body?: object) {
  const response = await fetch('/api/v1/projects/keys', {
    method, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'API keys are unavailable.')
  return result
}

export function ProjectKeys() {
  const [keys, setKeys] = useState<KeyInfo[]>()
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    keysRequest('GET').then((data) => { if (active) setKeys(data) })
      .catch((exception: Error) => { if (active) setError(exception.message) })
    return () => { active = false }
  }, [])

  async function change(id?: string) {
    if (busy) return
    if (id && !window.confirm('Revoke this API key? Apps using it will lose access immediately.')) return
    setBusy(true)
    setError('')
    try {
      if (id) {
        await keysRequest('DELETE', { id })
        setKeys((current) => current?.filter((item) => item.id !== id))
        setSecret('')
      } else {
        const result = await keysRequest('POST')
        setSecret(result.projectKey)
        setCopied(false)
        setKeys((current) => [result.item, ...(current ?? [])])
      }
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : 'Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
    } catch {
      setError('Select and copy the key manually.')
    }
  }

  return <section className="project-panel project-api-keys">
    <h2>API keys</h2>
    <p>Create an API key for your server-side integration. Keep it secret; the full key is shown once.</p>
    <button className="project-button" type="button" onClick={() => void change()} disabled={busy || !keys || !!secret}>
      {busy ? 'Working…' : 'Generate API key'}
    </button>
    {secret && <div className="project-key-reveal">
      <p>Save this API key securely. It is shown once.</p>
      <input className="text-input" aria-label="New API key" value={secret} readOnly onFocus={(event) => event.target.select()} />
      <button className="project-button" type="button" onClick={copy}>{copied ? 'Copied' : 'Copy key'}</button>
      <button className="project-button" type="button" onClick={() => setSecret('')}>Done</button>
    </div>}
    {keys?.length === 0 && <p>No API keys yet.</p>}
    {keys && keys.length > 0 && <ul>{keys.map(({ id, prefix }) => <li key={id}>
      <code>{prefix}…</code><button className="project-button" type="button" disabled={busy} onClick={() => void change(id)}>Revoke</button>
    </li>)}</ul>}
    {error && <p className="status-message" role="alert">{error}</p>}
  </section>
}
