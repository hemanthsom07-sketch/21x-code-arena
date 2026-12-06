import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'

export type Role = 'student' | 'admin'
export interface Profile { id: string; full_name: string | null; role: Role; is_active: boolean }
export const MFA_REQUIRED = 'MFA_REQUIRED'
interface AuthState {
  session: Session | null; profile: Profile | null; loading: boolean
  /** Administrators only (email + password). Returns null on success, MFA_REQUIRED when a second factor is still needed, else an error message. */
  signIn: (email: string, password: string) => Promise<string | null>
  completeMfa: (code: string) => Promise<string | null>
  /** Students: ask for an emailed one-time code. Returns an error message, or null (the server reply is deliberately the same for every address). */
  requestOtp: (email: string, captchaToken?: string) => Promise<string | null>
  verifyOtp: (email: string, code: string) => Promise<string | null>
  signOut: () => Promise<void>
}
const Ctx = createContext<AuthState>(null!)
export const useAuth = () => useContext(Ctx)

async function loadProfile(uid: string): Promise<Profile | null> {
  const { data } = await supabase.from('profiles').select('*').eq('id', uid).single()
  return data ? ({ id: data.id, full_name: data.full_name, role: data.role, is_active: data.is_active !== false } as Profile) : null
}
/** True when this session still has to pass the second factor (the account has an authenticator but the session is only "aal1"). */
async function mfaPending(): Promise<boolean> {
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  return !!data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2'
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (data.session && await mfaPending()) { await supabase.auth.signOut(); setSession(null); setProfile(null); setLoading(false); return }   // half-finished admin sign-in
      setSession(data.session)
      setProfile(data.session ? await loadProfile(data.session.user.id) : null)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { setSession(s); if (!s) setProfile(null) })
    return () => sub.subscription.unsubscribe()
  }, [])

  const finish = async (uid: string, expected: Role): Promise<string | null> => {
    const p = await loadProfile(uid)
    // UX gate only. Real enforcement is RLS + server-side role checks in the database.
    if (!p || p.role !== expected) { await supabase.auth.signOut(); return expected === 'admin' ? 'This account is not an administrator.' : 'Please use the administrator login.' }
    if (p.role === 'student' && !p.is_active) { await supabase.auth.signOut(); return 'Your account is disabled. Please contact the organizers.' }
    setProfile(p); return null
  }

  const signIn: AuthState['signIn'] = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error || !data.user) return 'Invalid credentials.'
    if (await mfaPending()) return MFA_REQUIRED
    return finish(data.user.id, 'admin')
  }
  const completeMfa: AuthState['completeMfa'] = async code => {
    const { data: f } = await supabase.auth.mfa.listFactors()
    const factor = f?.totp?.find(x => x.status === 'verified')
    if (!factor) return 'No authenticator is set up for this account.'
    const ch = await supabase.auth.mfa.challenge({ factorId: factor.id })
    if (ch.error || !ch.data) return 'Could not start the verification. Try again.'
    const v = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: ch.data.id, code: code.replace(/\s/g, '') })
    if (v.error) return 'That code is not valid. Check your authenticator app and try again.'
    const { data } = await supabase.auth.getSession()
    return data.session ? finish(data.session.user.id, 'admin') : 'Please sign in again.'
  }

  const requestOtp: AuthState['requestOtp'] = async (email, captchaToken) => {
    const { data, error } = await supabase.functions.invoke('otp-request', { body: { email: email.trim(), captcha_token: captchaToken } })
    if (error || !data) return 'Could not reach the server. Check your connection and try again.'
    return data.ok ? null : String(data.message ?? 'Could not send the code. Please try again.')
  }
  const verifyOtp: AuthState['verifyOtp'] = async (email, code) => {
    const { data, error } = await supabase.auth.verifyOtp({ email: email.trim().toLowerCase(), token: code.replace(/\s/g, ''), type: 'email' })
    if (error || !data.user) return 'That code is wrong or has expired. Request a new one.'
    return finish(data.user.id, 'student')
  }
  const signOut = async () => { await supabase.auth.signOut(); setProfile(null) }

  return <Ctx.Provider value={{ session, profile, loading, signIn, completeMfa, requestOtp, verifyOtp, signOut }}>{children}</Ctx.Provider>
}
