'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { ProductHeader } from '@/components/product-shell'

export default function CreateProjectPage() {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/v1/projects/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...fields, action: 'create' }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'The project could not be created.')
      router.replace('/projects')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Try again shortly.')
      setPending(false)
    }
  }

  return <main className="app-shell finance-shell project-console">
    <ProductHeader />
    <section className="project-access" aria-labelledby="request-title">
      <div className="project-access-intro">
        <h1 id="request-title">Create your project</h1>
        <p>Choose a project handle and password. You’ll go straight to the console to manage sponsorship and create API keys when you need them.</p>
      </div>
      <form className="project-panel project-request-form" onSubmit={submit}>
        <h2>Project account</h2>
        <label className="field-label" htmlFor="project-name">Project name</label>
        <input className="text-input" id="project-name" name="name" minLength={2} maxLength={100} required />
        <label className="field-label" htmlFor="project-handle">Project handle</label>
        <input className="text-input" id="project-handle" name="login" autoComplete="username" minLength={3} maxLength={48}
          pattern="[a-z0-9][a-z0-9\-]{2,47}" placeholder="my-project" required />
        <p>Use lowercase letters, numbers, or hyphens. You’ll use this handle to sign in.</p>
        <label className="field-label" htmlFor="new-project-password">Password</label>
        <input className="text-input" id="new-project-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
        <p>Use at least 12 characters.</p>
        <details className="project-migration">
          <summary>Already have a project key from the old console?</summary>
          <label className="field-label" htmlFor="existing-project-key">Existing key for one-time migration</label>
          <input className="text-input" id="existing-project-key" name="existingKey" type="password" autoComplete="off" />
          <p>This carries over the project’s budget and sponsorship settings.</p>
        </details>
        <button className="submit-button" disabled={pending}>{pending ? 'Opening console…' : 'Create project'}</button>
        {error && <p className="status-message" role="alert">{error}</p>}
        <Link className="project-access-link" href="/projects">Already have a password? Sign in</Link>
      </form>
    </section>
  </main>
}
