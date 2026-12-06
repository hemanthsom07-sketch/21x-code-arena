import test from 'node:test'
import assert from 'node:assert/strict'
import { handleOtpRequest, normalizeEmail, verifyTurnstile, GENERIC_OK, type OtpDb, type OtpAuth, type OtpDeps, type RosterEntry } from '../supabase/functions/_shared/otp.ts'

const entry = (o: Partial<RosterEntry> = {}): RosterEntry => ({ roster_id: 'r1', user_id: null, status: 'pending', full_name: 'Asha K', roll_number: 'CS001', ...o })
function setup(o: { roster?: RosterEntry | null; existingAuth?: string | null; limits?: Record<string, boolean>; daily?: boolean; create?: 'ok' | 'exists' | 'failed'; link?: 'ok' | 'fail'; send?: 'sent' | 'rate_limited' | 'failed'; captcha?: boolean | null; require?: boolean } = {}) {
  const log = { limits: [] as string[], created: [] as any[], deleted: [] as string[], linked: [] as any[], sent: [] as string[], daily: [] as string[], errors: [] as string[] }
  const db: OtpDb = {
    rosterByEmail: async () => (o.roster === undefined ? entry() : o.roster),
    findAuthUser: async () => o.existingAuth ?? null,
    link: async (r, u) => { if (o.link === 'fail') throw new Error('link failed'); log.linked.push([r, u]) },
    limit: async b => { log.limits.push(b); return o.limits?.[b.split(':').slice(0, 2).join(':')] ?? true },
    consumeDaily: async b => { log.daily.push(b); return o.daily ?? true },
  }
  const auth: OtpAuth = {
    createUser: async a => { log.created.push(a); return o.create === 'exists' || o.create === 'failed' ? { error: o.create } : { id: 'u-new' } },
    deleteUser: async id => { log.deleted.push(id) },
    sendOtp: async e => { log.sent.push(e); return o.send ?? 'sent' },
  }
  const deps: OtpDeps = { db, auth, randomPassword: () => 'RANDOM-PW', onError: e => log.errors.push(String((e as Error).message)) }
  if (o.captcha !== null && o.captcha !== undefined) deps.captcha = async () => o.captcha as boolean
  if (o.require) deps.requireCaptcha = true
  return { deps, log }
}
const ok = (r: any) => r.body.ok === true && r.body.message === GENERIC_OK

test('email normalisation: trims, lowercases, rejects junk and oversize', () => {
  assert.equal(normalizeEmail('  Asha.K@College.EDU '), 'asha.k@college.edu')
  for (const bad of ['', 'a', 'a@b', 'a b@c.com', '@c.com', 'a@.com', null, undefined, 42, 'x'.repeat(260) + '@a.com']) assert.equal(normalizeEmail(bad), null, String(bad))
})
test('first login: creates the auth user with a random password, links the roster, sends the code', async () => {
  const s = setup(); const r = await handleOtpRequest(s.deps, { email: 'Asha@College.edu' }, '1.2.3.4')
  assert.ok(ok(r)); assert.deepEqual(s.log.created, [{ email: 'asha@college.edu', password: 'RANDOM-PW', full_name: 'Asha K', roll_number: 'CS001' }])
  assert.deepEqual(s.log.linked, [['r1', 'u-new']]); assert.deepEqual(s.log.sent, ['asha@college.edu'])
})
test('returning student (already linked): no account work, just the code', async () => {
  const s = setup({ roster: entry({ user_id: 'u1', status: 'active' }) }); assert.ok(ok(await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')))
  assert.equal(s.log.created.length, 0); assert.equal(s.log.linked.length, 0); assert.equal(s.log.sent.length, 1)
})
test('an auth user that already exists is linked, not duplicated', async () => {
  const s = setup({ existingAuth: 'u-old' }); await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')
  assert.equal(s.log.created.length, 0); assert.deepEqual(s.log.linked, [['r1', 'u-old']]); assert.equal(s.log.sent.length, 1)
})
test('NO ENUMERATION: unknown email, disabled account, and a real one all get the identical reply; unknown/disabled send nothing', async () => {
  const known = await handleOtpRequest(setup().deps, { email: 'a@b.co' }, 'ip')
  for (const roster of [null, entry({ status: 'disabled', user_id: 'u1' })]) {
    const s = setup({ roster }); const r = await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')
    assert.deepEqual(r, known); assert.equal(s.log.sent.length, 0); assert.equal(s.log.created.length, 0); assert.equal(s.log.daily.length, 0, 'must not spend the email budget')
  }
})
test('a send failure or account-creation failure still shows the generic reply (logged for organizers), never a hint', async () => {
  for (const o of [{ send: 'failed' as const }, { send: 'rate_limited' as const }, { create: 'failed' as const }, { create: 'exists' as const }]) {
    const s = setup(o); assert.ok(ok(await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')), JSON.stringify(o)); assert.ok(s.log.errors.length >= 1, JSON.stringify(o))
  }
})
test('linking failure rolls back the freshly created auth user', async () => {
  const s = setup({ link: 'fail' }); assert.ok(ok(await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')))
  assert.deepEqual(s.log.deleted, ['u-new']); assert.equal(s.log.sent.length, 0)
  const keep = setup({ link: 'fail', existingAuth: 'u-old' }); await handleOtpRequest(keep.deps, { email: 'a@b.co' }, 'ip'); assert.deepEqual(keep.log.deleted, [], 'never delete a pre-existing user')
})
test('rate limits: per IP, per email (10 min and day) -> friendly refusal, nothing sent', async () => {
  for (const key of ['otp:ip', 'otp:email', 'otp:email-day']) {
    const s = setup({ limits: { [key]: false } }); const r = await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')
    assert.equal(r.body.code, 'rate_limited', key); assert.equal(s.log.sent.length, 0)
  }
})
test('the shared daily email budget protects the provider allowance (Brevo free = 300/day)', async () => {
  const s = setup({ daily: false }); const r = await handleOtpRequest(s.deps, { email: 'a@b.co' }, 'ip')
  assert.equal(r.body.code, 'busy'); assert.equal(s.log.sent.length, 0); assert.deepEqual(s.log.daily, ['otp:budget'])
})
test('Turnstile: wrong or missing token refused; required-but-unconfigured fails closed; skipped when not configured', async () => {
  assert.equal((await handleOtpRequest(setup({ captcha: false }).deps, { email: 'a@b.co', captcha_token: 'x' }, 'ip')).body.code, 'captcha_failed')
  assert.equal((await handleOtpRequest(setup({ captcha: true }).deps, { email: 'a@b.co' }, 'ip')).body.code, 'captcha_failed', 'missing token')
  assert.equal((await handleOtpRequest(setup({ require: true }).deps, { email: 'a@b.co', captcha_token: 'x' }, 'ip')).body.code, 'captcha_failed', 'required but not configured')
  assert.ok(ok(await handleOtpRequest(setup({ captcha: true }).deps, { email: 'a@b.co', captcha_token: 'x' }, 'ip')))
  assert.ok(ok(await handleOtpRequest(setup().deps, { email: 'a@b.co' }, 'ip')))
})
test('bad input: invalid email and non-object bodies', async () => {
  for (const b of [{ email: 'nope' }, {}, null, 'x', { email: 5 }]) assert.equal((await handleOtpRequest(setup().deps, b, 'ip')).body.code, 'bad_request')
})
test('verifyTurnstile: success flag, HTTP failure, malformed reply, forwards the IP', async () => {
  let seen: URLSearchParams | null = null
  const mk = (status: number, body: unknown) => (async (_u: string, init: any) => { seen = init.body; return new Response(JSON.stringify(body), { status }) }) as unknown as typeof fetch
  assert.equal(await verifyTurnstile('sec', 'tok', '9.9.9.9', mk(200, { success: true })), true); assert.equal(seen!.get('remoteip'), '9.9.9.9'); assert.equal(seen!.get('secret'), 'sec')
  assert.equal(await verifyTurnstile('s', 't', 'unknown', mk(200, { success: false })), false); assert.equal(seen!.get('remoteip'), null)
  assert.equal(await verifyTurnstile('s', 't', 'ip', mk(500, {})), false)
  assert.equal(await verifyTurnstile('s', 't', 'ip', (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch), false)
})
