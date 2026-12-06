import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { ErrorNote, InfoNote, Loading } from '../../components/ui'

type Factor = { id: string; status: string; friendly_name?: string | null }
export default function AdminSecurity() {
  const [factors, setFactors] = useState<Factor[] | null>(null); const [aal, setAal] = useState<string>('')
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null); const [code, setCode] = useState('')
  const [msg, setMsg] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null); const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const [f, a] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()])
    setFactors((f.data?.all ?? []).filter(x => (x as Factor & { factor_type?: string }).factor_type === 'totp') as Factor[]); setAal(a.data?.currentLevel ?? '')
  }, [])
  useEffect(() => { load() }, [load])
  const verified = factors?.some(f => f.status === 'verified') ?? false

  async function start() {
    setBusy(true); setMsg(null); setInfo(null)
    try {
      for (const f of factors ?? []) if (f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id })   // clear half-finished attempts
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `admin-${Date.now()}` })
      if (error || !data) throw new Error(error?.message ?? 'Could not start setup.')
      setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
    } catch (e) { setMsg((e as Error).message) } finally { setBusy(false) }
  }
  async function confirm(e: FormEvent) {
    e.preventDefault(); if (!enroll) return; setBusy(true); setMsg(null)
    const ch = await supabase.auth.mfa.challenge({ factorId: enroll.id })
    if (ch.error || !ch.data) { setBusy(false); return setMsg('Could not start the verification. Try again.') }
    const v = await supabase.auth.mfa.verify({ factorId: enroll.id, challengeId: ch.data.id, code: code.replace(/\s/g, '') })
    setBusy(false)
    if (v.error) return setMsg('That code is not valid. Check the app and try again.')
    setEnroll(null); setCode(''); setInfo('Authenticator enabled. From now on this account asks for a code after the password.'); load()
  }
  return <>
    <h1 className="font-display text-2xl font-bold">Account security</h1>
    <p className="text-sm text-slate-400">Two-step sign-in with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).</p>
    {msg && <div className="mt-3"><ErrorNote msg={msg} /></div>}{info && <div className="mt-3"><InfoNote>{info}</InfoNote></div>}
    {!factors ? <div className="mt-4"><Loading /></div> : <div className="card mt-4">
      <p className="text-sm">Status: {verified ? <b className="text-lime-300">Authenticator enabled</b> : <b className="text-amber-300">Not set up</b>}{aal && <span className="text-slate-400"> · this session: {aal === 'aal2' ? 'verified with a code' : 'password only'}</span>}</p>
      {!verified && !enroll && <button className="btn-primary mt-3" disabled={busy} onClick={start}>Set up authenticator</button>}
      {enroll && <form onSubmit={confirm} className="mt-3 space-y-3">
        <p className="text-sm">1. Scan this QR code with your authenticator app.</p>
        <img src={enroll.qr} alt="Authenticator QR code" className="h-44 w-44 rounded bg-white p-2" />
        <p className="text-xs text-slate-400">Cannot scan? Enter this key manually: <code className="select-all break-all">{enroll.secret}</code></p>
        <label className="block text-sm">2. Enter the 6-digit code it shows<input className="input mt-1 max-w-[12rem] tracking-[0.3em]" inputMode="numeric" value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} required minLength={6} maxLength={6} /></label>
        <div className="flex gap-2"><button className="btn-primary" disabled={busy || code.length !== 6}>Turn on</button><button type="button" className="btn-ghost" onClick={() => { setEnroll(null); setCode('') }}>Cancel</button></div></form>}
    </div>}
    <p className="mt-4 text-xs text-slate-500">When every administrator has set this up, switch on "Require MFA for administrators" in Event settings so a password alone can no longer reach admin data.</p>
  </>
}
