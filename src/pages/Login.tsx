import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { MFA_REQUIRED, useAuth, type Role } from '../lib/auth'
import { isConfigured } from '../lib/supabase'
import { BrandHeader } from '../components/Brand'
import { branding } from '../lib/branding'

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined   // optional: the Cloudflare Turnstile widget is shown only when this is set
declare global { interface Window { turnstile?: { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset: (id?: string) => void } } }

function useTurnstile(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null); const idRef = useRef<string | null>(null); const [token, setToken] = useState('')
  useEffect(() => {
    if (!enabled || !SITE_KEY) return
    let cancelled = false
    const mount = () => {
      if (cancelled || !ref.current || !window.turnstile || idRef.current) return
      idRef.current = window.turnstile.render(ref.current, { sitekey: SITE_KEY, theme: 'dark', callback: (t: string) => setToken(t), 'expired-callback': () => setToken(''), 'error-callback': () => setToken('') })
    }
    if (window.turnstile) mount()
    else {
      let s = document.getElementById('cf-turnstile') as HTMLScriptElement | null
      if (!s) { s = document.createElement('script'); s.id = 'cf-turnstile'; s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.async = true; document.head.appendChild(s) }
      s.addEventListener('load', mount)
    }
    return () => { cancelled = true }
  }, [enabled])
  const reset = () => { setToken(''); if (idRef.current && window.turnstile) window.turnstile.reset(idRef.current) }
  return { ref, token, reset, needed: !!SITE_KEY }
}

export default function Login({ role }: { role: Role }) {
  const admin = role === 'admin'
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-cover bg-center p-4" style={{ backgroundImage: `url(${branding.campus})` }}>
      <div className="absolute inset-0 bg-gradient-to-br from-[#0a0e1c]/90 via-[#0a0e1c]/75 to-violet-950/80" />
      <div className="relative w-full max-w-sm space-y-4 rounded-2xl border border-white/15 bg-white/[0.07] p-7 shadow-2xl backdrop-blur-xl">
        <BrandHeader />
        <p className="text-xs text-cyan-300">{branding.tagline}</p>
        <h1 className="font-display text-lg font-bold">{admin ? 'Administrator sign in' : 'Student sign in'}</h1>
        {!isConfigured && <p className="rounded bg-amber-500/10 p-2 text-xs text-amber-300">Supabase isn't configured. Copy .env.example to .env.</p>}
        {admin ? <AdminForm /> : <StudentForm />}
        <p className="text-center text-xs text-slate-400">
          {admin ? <Link to="/login" className="underline">Student login</Link> : <Link to="/admin/login" className="underline">Administrator login</Link>}</p>
      </div>
    </div>
  )
}

function StudentForm() {
  const { requestOtp } = useAuth()
  const [email, setEmail] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const ts = useTurnstile(!info)

  async function send(e?: FormEvent) {
    e?.preventDefault()
    setBusy(true)
    setErr(null)
    setInfo(null)

    const msg = await requestOtp(email, ts.token || undefined)

    setBusy(false)
    ts.reset()

    if (msg) {
      setErr(msg)
      return
    }

    setInfo(
      'If this email is on the participant list, a sign-in link has been sent. Open the email and tap Sign in to enter the arena. Check your spam folder too.'
    )
  }

  return (
    <form onSubmit={send} className="space-y-4">
      <label className="block text-sm font-medium">
        College email address
        <input
          className="input mt-1"
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          required
          autoComplete="email"
          placeholder="the address on the participant list"
        />
      </label>

      {ts.needed && !info && <div ref={ts.ref} />}

      {err && <p role="alert" className="text-sm text-red-400">{err}</p>}

      {info && (
        <p className="rounded bg-cyan-500/10 p-3 text-sm text-cyan-200">
          {info}
        </p>
      )}

      <button
        className="btn-primary w-full"
        disabled={busy || (ts.needed && !ts.token)}
      >
        {busy ? 'Sending link…' : info ? 'Send a new sign-in link' : 'Email me a sign-in link'}
      </button>

      <p className="text-center text-xs text-slate-400">
        No password needed. Open the sign-in link sent to your email.
      </p>

      {info && (
        <button
          type="button"
          className="w-full text-center text-xs underline"
          onClick={() => {
            setInfo(null)
            setErr(null)
            setEmail('')
          }}
        >
          Use a different email
        </button>
      )}
    </form>
  )
}

function AdminForm() {
  const { signIn, completeMfa } = useAuth(); const nav = useNavigate()
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [code, setCode] = useState(''); const [needMfa, setNeedMfa] = useState(false)
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null)
    const msg = needMfa ? await completeMfa(code) : await signIn(email, pw); setBusy(false)
    if (msg === MFA_REQUIRED) { setNeedMfa(true); return }
    if (msg) setErr(msg); else nav('/admin')
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {!needMfa ? <>
        <label className="block text-sm font-medium">Email<input className="input mt-1" type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" /></label>
        <label className="block text-sm font-medium">Password<input className="input mt-1" type="password" value={pw} onChange={e => setPw(e.target.value)} required autoComplete="current-password" /></label></> :
        <label className="block text-sm font-medium">Authenticator code (6 digits)
          <input className="input mt-1 tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} required minLength={6} maxLength={6} autoFocus /></label>}
      {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : needMfa ? 'Verify' : 'Sign in'}</button>
    </form>)
}
