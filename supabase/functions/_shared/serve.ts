// Deno entry wiring (needs the Supabase runtime; the logic it calls is unit-tested). Secrets come from Edge Function env only.
// Deployed with --no-verify-jwt: every function except `otp-request` authenticates the caller ITSELF below (auth.getUser on the
// bearer token, so an anon key or garbage token gets 401), and `otp-request` is public by design (students have no session yet)
// and is protected by Turnstile + per-email / per-IP / daily limits, and answers identically for unknown emails.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { adapterFromEnv } from './engine.ts'
import { handleRun, handleSubmit } from './core.ts'
import { handleLeaderboard } from './leaderboard.ts'
import { handleOtpRequest, verifyTurnstile } from './otp.ts'
import { handleActivate } from './activate.ts'
import { activateDb, lbDb, otpAuth, otpDb, supabaseDb } from './supabaseDb.ts'
import { bearerToken, corsHeaders, readJsonLimited } from './http.ts'

export type Kind = 'run' | 'submit' | 'leaderboard' | 'otp' | 'activate'

export function makeServer(kind: Kind) {
  return async (req: Request): Promise<Response> => {
    const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'), Deno.env.get('REQUIRE_ALLOWED_ORIGINS') === 'true')
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    if (req.method !== 'POST') return json({ ok: false, code: 'method_not_allowed', message: 'POST only.' }, 405)
    const onError = (e: unknown) => console.error(kind, 'error:', (e as Error)?.message)   // message only: never log bodies, passwords or tokens
    try {
      const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
      let uid = ''
      if (kind !== 'otp') {
        const token = bearerToken(req.headers)
        const { data, error } = token ? await admin.auth.getUser(token) : { data: null, error: new Error('no token') }
        if (error || !data?.user) return json({ ok: false, code: 'unauthorized', message: 'Please sign in again.' }, 401)
        uid = data.user.id
        if (kind === 'activate') {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('role')
    .eq('id', uid)
    .single()

  if (profileError || profile?.role !== 'admin') {
    return json({ ok: false, code: 'forbidden', message: 'Admin access required.' }, 403)
  }
}
      }
      const parsed = await readJsonLimited(req)
      if (!parsed.ok) return json({ ok: false, code: parsed.reason, message: parsed.reason === 'too_large' ? 'Request too large.' : 'Invalid request.' }, parsed.reason === 'too_large' ? 413 : 400)
      let reply
      if (kind === 'activate') {
  const rosterId = typeof parsed.body?.roster_id === 'string' ? parsed.body.roster_id : ''

  if (!rosterId) {
    return json({ ok: false, code: 'bad_request', message: 'Missing participant ID.' }, 400)
  }

  const { data: roster, error: rosterError } = await admin
    .from('roster')
    .select('id, roll_number, full_name, email, status, user_id')
    .eq('id', rosterId)
    .single()

  if (rosterError || !roster) {
    return json({ ok: false, code: 'not_found', message: 'Participant not found.' }, 404)
  }

  if (roster.status === 'disabled') {
    return json({ ok: false, code: 'disabled', message: 'Participant is disabled.' }, 400)
  }

  if (roster.user_id) {
    return json({ ok: false, code: 'already_active', message: 'Participant already has an account.' }, 400)
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: roster.email,
    email_confirm: true,
    password: crypto.randomUUID() + crypto.randomUUID(),
    user_metadata: {
      full_name: roster.full_name,
      roll_number: roster.roll_number,
    },
  })

  if (createError || !created.user) {
    return json({ ok: false, code: 'create_failed', message: createError?.message ?? 'Could not create user.' }, 400)
  }

  const { error: linkError } = await admin.rpc('link_roster_user', {
    p_roster: roster.id,
    p_user: created.user.id,
  })

  if (linkError) {
    await admin.auth.admin.deleteUser(created.user.id)
    return json({ ok: false, code: 'link_failed', message: linkError.message }, 400)
  }

  reply = {
    status: 200,
    body: { ok: true, message: 'Participant activated.' },
  }
}
else if (kind === 'otp') {
        const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false } })
        const ip = (req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim() || 'unknown'
        const secret = Deno.env.get('TURNSTILE_SECRET')
        reply = await handleOtpRequest({ db: otpDb(admin), auth: otpAuth(admin, anon), onError, dailyBudget: Number(Deno.env.get('OTP_DAILY_BUDGET') ?? '280'),
          captcha: secret ? (t, i) => verifyTurnstile(secret, t, i) : undefined, requireCaptcha: Deno.env.get('REQUIRE_CAPTCHA') === 'true' }, parsed.body, ip)
      }
      else if (kind === 'leaderboard') reply = await handleLeaderboard({ db: lbDb(admin), cacheTtlMs: Number(Deno.env.get('LEADERBOARD_CACHE_SECONDS') ?? '10') * 1000 }, uid, parsed.body)
      else {
        let adapter = null
        try { adapter = adapterFromEnv(k => Deno.env.get(k)) } catch (e) { console.error('judge config:', (e as Error).message) }
        const deps = { adapter, db: supabaseDb(admin), onError }
        reply = kind === 'run' ? await handleRun(deps, uid, parsed.body) : await handleSubmit(deps, uid, parsed.body)
      }
      return json(reply.body, reply.status)
    } catch (e) {
      onError(e)
      return json({ ok: false, code: 'internal', message: 'Something went wrong on the server.' }, 500)
    }
  }
}
