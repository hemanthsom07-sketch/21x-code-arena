// CAPACITY REHEARSAL: run ONLY against your STAGING Supabase project (it creates and deletes temporary test users and submissions).
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... LOAD_QUESTION_ID=<uuid> LOAD_SOURCE_FILE=./solution.py LOAD_LANG=python \
//   node --experimental-strip-types --no-warnings scripts/capacity-rehearsal.ts [--users 40] [--students 300] [--days 20]
// What it does: creates N temporary students, has each do one realistic mini-session (sign in, dashboard, open the question, 3 runs, 2 submissions,
// read the leaderboard), MEASURES the size of every response, then projects the whole event against the Supabase FREE allowances.
// Gate: every projected limit must stay below 70%. The service-role key stays on your machine; never put it anywhere else.
import { readFileSync } from 'node:fs'
import { dayFromMeasurements, projectUsage, FREE_LIMITS, GATE } from './lib/usageProjection.ts'

const arg = (n: string, d: number) => { const i = process.argv.indexOf('--' + n); return i > 0 ? Number(process.argv[i + 1]) : d }
const env = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Missing ${k}. See the header of scripts/capacity-rehearsal.ts`); process.exit(2) } return v }
const url = env('SUPABASE_URL').replace(/\/+$/, ''), anon = env('SUPABASE_ANON_KEY'), service = env('SUPABASE_SERVICE_ROLE_KEY')
const question = env('LOAD_QUESTION_ID'), lang = process.env.LOAD_LANG ?? 'python', source = readFileSync(env('LOAD_SOURCE_FILE'), 'utf8')
const users = arg('users', 40), students = arg('students', 300), days = arg('days', 20)
if (users > 150) { console.error('Refusing more than 150 test users.'); process.exit(2) }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const stamp = Date.now()
type M = { bytes: number[]; edge: boolean }
const meas: Record<string, M> = {}
const rec = (k: string, edge: boolean, bytes: number) => { (meas[k] ??= { bytes: [], edge }).bytes.push(bytes) }
const j = async (r: Response, key: string, edge: boolean) => { const t = await r.text(); rec(key, edge, new TextEncoder().encode(t).length); try { return JSON.parse(t) } catch { return null } }
const admin = { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' }

async function createUser(i: number) {
  const email = `rehearsal${stamp}-${i}@rehearsal.test`, password = crypto.randomUUID() + 'Aa1!'
  const r = await fetch(`${url}/auth/v1/admin/users`, { method: 'POST', headers: admin, body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: `Rehearsal ${i}`, roll_number: `RH${stamp % 100000}${i}` } }) })
  const u: any = await r.json(); if (!r.ok) throw new Error('create user: ' + JSON.stringify(u)); return { id: u.id as string, email, password }
}
async function session(u: { email: string; password: string }) {
  const r = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })
  const d = await j(r, 'login', false); if (!d?.access_token) throw new Error('login failed'); return d.access_token as string
}
const rest = (tok: string, path: string, key: string) => fetch(`${url}/rest/v1/${path}`, { headers: { apikey: anon, Authorization: `Bearer ${tok}` } }).then(r => j(r, key, false))
const rpc = (tok: string, fn: string, body: unknown, key: string) => fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => j(r, key, false))
const edge = (tok: string, fn: string, body: unknown, key: string) => fetch(`${url}/functions/v1/${fn}`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => j(r, key, true))

async function oneStudent(tok: string, subBytes: number[]) {
  await rest(tok, 'challenges?select=id,day_number,title,is_unlocked,unlock_at,closes_at&order=day_number', 'dash_challenges')
  await rest(tok, 'questions?select=id,challenge_id,title,points,difficulty&limit=50', 'dash_questions')
  await rest(tok, 'question_results?select=*', 'dash_results')
  await rest(tok, 'event_config?select=name,starts_at,ends_at,submissions_open,rules,wrong_penalty_points&id=eq.1', 'dash_config')
  await rest(tok, 'announcements?select=*&order=created_at.desc&limit=5', 'dash_announcements')
  await rpc(tok, 'get_leaderboard', { p_limit: 1 }, 'dash_rank')
  await rest(tok, `questions?select=*&id=eq.${question}`, 'open_question')
  await rpc(tok, 'start_question', { p_question: question }, 'start_question')
  await rest(tok, `submissions?select=id,created_at,language,verdict,passed,total,time_ms&question_id=eq.${question}&order=created_at.desc&limit=10`, 'open_history')
  for (let i = 0; i < 3; i++) { await edge(tok, 'run', { question_id: question, language: lang, source, stdin: '1 2' }, 'run'); await sleep(3200) }
  for (let i = 0; i < 2; i++) { const r = await edge(tok, 'submit', { question_id: question, language: lang, source }, 'submit'); subBytes.push(source.length + JSON.stringify(r?.results ?? []).length); if (i === 0) await sleep(10500) }
  await rpc(tok, 'get_leaderboard', { p_limit: 100 }, 'board_100')
}

console.log(`Creating ${users} temporary students…`)
const created: { id: string; email: string; password: string }[] = []
for (let i = 0; i < users; i++) created.push(await createUser(i))
const subBytes: number[] = []
try {
  const toks = await Promise.all(created.map(session)); const t0 = Date.now()
  await Promise.all(toks.map((t, i) => sleep(i * 150).then(() => oneStudent(t, subBytes))))
  console.log(`Session finished in ${((Date.now() - t0) / 1000).toFixed(0)} s for ${toks.length} students.`)
} finally {
  console.log('Cleaning up temporary students…')
  for (const u of created) await fetch(`${url}/auth/v1/admin/users/${u.id}`, { method: 'DELETE', headers: admin })   // cascades profile and submissions
}
const avg = Object.fromEntries(Object.entries(meas).map(([k, m]) => [k, { bytes: m.bytes.reduce((a, b) => a + b, 0) / m.bytes.length, edge: m.edge }]))
// A deliberately HEAVY student day (assumption you can change here): 10 dashboard loads, 15 question opens, 40 runs, 25 submissions, 40 board reads, 3 history views.
const perDay: Record<string, number> = { login: 1, dash_challenges: 10, dash_questions: 10, dash_results: 10, dash_config: 10, dash_announcements: 10, dash_rank: 10, open_question: 15, start_question: 15, open_history: 15, run: 40, submit: 25, board_100: 40 }
const day = dayFromMeasurements(avg, perDay)
const bps = subBytes.length ? subBytes.reduce((a, b) => a + b, 0) / subBytes.length + 600 : 4000
const p = projectUsage({ ...day, edgeCalls: day.edgeCalls + 1, submissions: 25, bytesPerSubmission: bps }, students, days)   // +1: the cached CORS preflight
const pct = (x: number) => `${(x * 100).toFixed(0)}%`
console.log('\nMeasured average response sizes (bytes, uncompressed):'); for (const [k, v] of Object.entries(avg)) console.log(`  ${k.padEnd(20)} ${Math.round(v.bytes)}${v.edge ? '   (Edge Function call)' : ''}`)
console.log(`\nHEAVY student day: ${day.edgeCalls + 1} Edge Function calls, ${(day.egressBytes / 1024).toFixed(0)} KB egress, 25 submissions of ~${Math.round(bps)} bytes.`)
console.log(`Projection for ${students} students x ${days} days against the FREE plan:`)
console.log(`  Edge Function calls: ${p.edgeCalls.toLocaleString()} of ${FREE_LIMITS.edgeCalls.toLocaleString()}  (${pct(p.edgePct)})`)
console.log(`  Egress:              ${(p.egressBytes / 1024 ** 3).toFixed(2)} GB of 5 GB  (${pct(p.egressPct)})`)
console.log(`  Database growth:     ${(p.dbBytes / 1024 ** 2).toFixed(0)} MB of 500 MB  (${pct(p.dbPct)})  (before compaction)`)
console.log(p.pass ? `\nPASS: every limit is below ${pct(GATE)}.` : `\nFAIL: ${p.worst} reaches ${pct(Math.max(p.edgePct, p.egressPct, p.dbPct))}, above the ${pct(GATE)} gate. Reduce usage (lower caps, longer board refresh, compaction) and re-run.`)
console.log('Note: sizes are uncompressed (conservative). Also read the real numbers on the Supabase Usage page after this run.')
