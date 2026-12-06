// Student email-OTP login, request side (public endpoint: students have no session yet). Framework-free and unit-tested.
// Flow: validate -> Turnstile -> rate limits -> roster lookup -> (first time) create the auth user -> ask Supabase Auth to email a one-time code.
// The code itself is generated, emailed and verified by Supabase Auth (the browser calls verifyOtp); this function never sees it.
// Privacy: the reply is IDENTICAL whether or not the email is on the roster, so it cannot be used to discover who participates.
import type { Reply } from './core.ts'

export interface RosterEntry { roster_id: string; user_id: string | null; status: 'pending' | 'active' | 'disabled'; full_name: string; roll_number: string }
export interface OtpDb {
  rosterByEmail(email: string): Promise<RosterEntry | null>
  findAuthUser(email: string): Promise<string | null>
  link(rosterId: string, userId: string): Promise<void>
  limit(bucket: string, windowSeconds: number, max: number): Promise<boolean>        // fixed window; true = allowed
  consumeDaily(bucket: string, max: number): Promise<boolean>                        // resets 00:00 IST; true = allowed
}
export interface OtpAuth {
  createUser(a: { email: string; password: string; full_name: string; roll_number: string }): Promise<{ id: string } | { error: 'exists' | 'failed' }>
  deleteUser(id: string): Promise<void>
  sendOtp(email: string): Promise<'sent' | 'rate_limited' | 'failed'>
}
export interface OtpDeps {
  db: OtpDb; auth: OtpAuth
  captcha?: (token: string, ip: string) => Promise<boolean>   // undefined = Turnstile not configured
  requireCaptcha?: boolean                                    // production: refuse when the token is missing
  dailyBudget?: number                                        // emails per day for the whole event (Brevo free = 300/day); default 280
  randomPassword?: () => string
  onError?: (e: unknown) => void
}
const fail = (code: string, message: string): Reply => ({ status: 200, body: { ok: false, code, message } })
export const GENERIC_OK = 'If this email is on the participant list, a 6-digit code is on its way. It can take a minute; check your spam folder too.'
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/

export const normalizeEmail = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const e = v.trim().toLowerCase()
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null
}
const defaultPassword = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, '0')).join('') }

export async function handleOtpRequest(deps: OtpDeps, body: any, ip: string): Promise<Reply> {
  const email = normalizeEmail(body?.email)
  if (!email) return fail('bad_request', 'Enter a valid email address.')

  if (deps.captcha || deps.requireCaptcha) {
    const token = typeof body?.captcha_token === 'string' ? body.captcha_token : ''
    if (!deps.captcha || !token || !(await deps.captcha(token, ip).catch(() => false))) return fail('captcha_failed', 'Please complete the verification and try again.')
  }

  // Limits protect the mailbox of real students (per email), the shared email allowance (per day), and the endpoint (per IP).
  // Per-IP is deliberately generous: a whole campus can sit behind one address.
  const ipOk = await deps.db.limit(`otp:ip:${ip}`, 600, 150)
const emailOk = ipOk && await deps.db.limit(`otp:email:${email}`, 600, 5) && await deps.db.limit(`otp:email-day:${email}`, 86400, 10)
  if (!ipOk || !emailOk) return fail('rate_limited', 'Too many attempts. Please wait a few minutes and try again.')

  const entry = await deps.db.rosterByEmail(email)
  if (!entry || entry.status === 'disabled') return { status: 200, body: { ok: true, message: GENERIC_OK } }   // same reply: nothing to learn

  if (!(await deps.db.consumeDaily('otp:budget', deps.dailyBudget ?? 280)))
    return fail('busy', 'Many students are signing in right now. Please try again in a little while, or tomorrow.')

  let userId = entry.user_id
  if (!userId) {
    userId = await deps.db.findAuthUser(email)       // an auth user may exist without a roster link (e.g. a half-finished earlier attempt)
    let created = false
    if (!userId) {
      const c = await deps.auth.createUser({ email, password: (deps.randomPassword ?? defaultPassword)(), full_name: entry.full_name, roll_number: entry.roll_number })
      if ('error' in c) { deps.onError?.(new Error('otp: createUser ' + c.error)); return { status: 200, body: { ok: true, message: GENERIC_OK } } }
      userId = c.id; created = true
    }
    try { await deps.db.link(entry.roster_id, userId) }
    catch (e) { deps.onError?.(e); if (created) { try { await deps.auth.deleteUser(userId) } catch (e2) { deps.onError?.(e2) } } return { status: 200, body: { ok: true, message: GENERIC_OK } } }
  }

  const sent = await deps.auth.sendOtp(email)
  if (sent !== 'sent') deps.onError?.(new Error('otp: sendOtp ' + sent))   // logged for the organizers; the student still sees the generic message and can retry
  return { status: 200, body: { ok: true, message: GENERIC_OK } }
}

/** Cloudflare Turnstile server-side verification (free). */
export async function verifyTurnstile(secret: string, token: string, ip: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const form = new URLSearchParams({ secret, response: token }); if (ip && ip !== 'unknown') form.set('remoteip', ip)
  const r = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(5000) })
  if (!r.ok) return false
  return (await r.json().catch(() => null))?.success === true
}
