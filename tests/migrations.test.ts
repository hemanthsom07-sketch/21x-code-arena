import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// STATIC analysis of the SQL text. It does not execute SQL (see supabase/checks/competition_checks.sql for that), but it
// catches the mistakes that silently weaken security: a table without RLS, a privileged function left callable by students.
const dir = new URL('../supabase/migrations/', import.meta.url)
const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
const sql = Object.fromEntries(files.map(f => [f, readFileSync(new URL(f, dir), 'utf8')]))
const all = Object.values(sql).join('\n')
const tables = [...all.matchAll(/create table (?:if not exists )?public\.(\w+)/g)].map(m => m[1])

test('migrations are numbered consecutively', () => assert.deepEqual(files.map(f => f.slice(0, 4)), files.map((_, i) => String(i + 1).padStart(4, '0'))))
test('every table has row level security enabled', () => {
  assert.deepEqual([...tables].sort(), ['announcements', 'challenges', 'event_config', 'exec_rate', 'judge_events', 'leaderboard_meta', 'leaderboard_snapshot', 'profiles', 'question_results', 'question_starts', 'questions', 'rate_limits', 'roster', 'sponsors', 'submissions', 'test_cases'],
    'table list changed: review RLS for the new table, then update this list')
  for (const t of tables) assert.match(all, new RegExp(`alter table public\\.${t} enable row level security`), `RLS missing on ${t}`)
})
test('tables that must never be student-readable have no student policy', () => {
  for (const t of ['test_cases', 'roster', 'exec_rate', 'judge_events', 'rate_limits', 'leaderboard_snapshot', 'leaderboard_meta']) {
    const pol = [...all.matchAll(new RegExp(`create policy "[^"]+" on public\\.${t}[\\s\\S]*?;`, 'g'))].map(m => m[0])
    for (const p of pol) assert.match(p, /is_admin\(\)/, `${t}: policy not admin-gated: ${p.slice(0, 80)}`)
  }
})
test('students cannot write scoring facts or event config: no insert/update policy for them', () => {
  const sql5 = sql['0005_competition.sql']
  assert.ok(!/create policy [^;]*on public\.question_results for (insert|update|all)/.test(sql5))
  for (const m of sql5.matchAll(/create policy "[^"]+" on public\.event_config for (all|insert|update)[^;]*;/g)) assert.match(m[0], /is_admin\(\)/)
})
test('service-role-only functions are revoked from public/anon/authenticated', () => {
  const s = sql['0005_competition.sql']
  for (const f of ['verify_activation(text,text)', 'finish_activation(uuid,uuid)', 'standings_facts(uuid)']) assert.ok(s.includes(`'${f}'`), f)
  assert.match(s, /revoke all on function public\.%s from public, anon, authenticated/); assert.match(s, /grant execute on function public\.%s to service_role/)
  const s4 = sql['0004_submissions_verdict.sql']
  for (const f of ['check_question_access(uuid, uuid)', 'begin_submission(uuid, uuid, text, text, int)', 'touch_run(uuid, int)']) assert.ok(s4.includes(`revoke all on function public.${f} from public, anon, authenticated`), f)
})
test('every admin-callable RPC checks is_admin() inside its body', () => {
  const s = sql['0005_competition.sql']
  for (const fn of ['import_roster', 'generate_activation_codes', 'set_participant_active', 'recompute_results', 'admin_overview', 'admin_submissions', 'admin_question_stats', 'sweep_stuck_submissions']) {
    const m = new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\n(?:\\$\\$|end \\$\\$);`).exec(s)
    assert.ok(m, `${fn} not found`); assert.match(m![0], /is_admin\(\)/, `${fn} does not check is_admin()`)
  }
})
test('SECURITY DEFINER functions pin search_path', () => {
  for (const [f, text] of Object.entries(sql)) for (const m of text.matchAll(/create or replace function[\s\S]*?(?=\n\$\$|\nbegin|\nas \$\$| as \$\$)/g))
    if (/security definer/i.test(m[0])) assert.match(m[0], /set search_path/i, `${f}: ${m[0].slice(0, 70)}`)
})
test('deadline/disabled/pause checks exist in the access function used by run AND submit', () => {
  const s = sql['0005_competition.sql']; const body = /function public\.check_question_access[\s\S]*?end \$\$;/.exec(s)![0]
  for (const code of ['disabled', 'locked', 'closed', 'event_not_started', 'event_ended', 'submissions_closed']) assert.match(body, new RegExp(`raise exception '${code}'`), code)
  assert.match(/function public\.begin_submission[\s\S]*?end \$\$;/.exec(s)![0], /check_question_access/)
})
test('scoring trigger: only first acceptance scores; compile errors and judge faults are not penalised', () => {
  const t = /function public\.apply_submission_result[\s\S]*?end \$\$;/.exec(sql['0005_competition.sql'])![0]
  assert.match(t, /not in \('accepted', 'wrong_answer', 'runtime_error', 'time_limit_exceeded'\)/); assert.ok(!/compilation_error|internal_error/.test(t.replace(/--.*$/gm, '')))
  assert.match(t, /first_accepted_at is null/)
})

// ---------------------------------------------------------------- 0006 security hardening (static checks)
const m6 = sql['0006_security_hardening.sql']
test('0006: rate limiter helpers are service-role only', () => {
  assert.ok(m6, '0006_security_hardening.sql is missing')
  for (const f of ['hit_rate_limit(text, int, int)', 'consume_daily(text, int)', 'touch_run(uuid, int)', 'begin_submission(uuid, uuid, text, text, int)'])
    for (const re of [`revoke all on function public.${f} from public, anon, authenticated;`, `grant execute on function public.${f} to service_role;`]) assert.ok(m6.includes(re), re)
  assert.ok(!/grant execute on function public\.(hit_rate_limit|consume_daily|touch_run|begin_submission)[^;]*to (anon|authenticated)/.test(m6))
})
test('0006: daily caps are enforced server-side for runs and submissions, with admins exempt', () => {
  const run = /function public\.touch_run[\s\S]*?end \$\$;/.exec(m6)![0]; const sub = /function public\.begin_submission[\s\S]*?end \$\$;/.exec(m6)![0]
  assert.match(run, /raise exception 'daily_limit'/); assert.match(sub, /raise exception 'daily_limit'/)
  assert.match(run, /role = 'admin'/); assert.match(sub, /role = 'admin'/)
  assert.match(sub, /<> 'internal_error'/, 'judge faults must not use up a student\'s daily submissions')
  assert.match(sub, /check_question_access/); assert.match(sub, /octet_length\(p_code\) > 32768/); assert.match(sub, /raise exception 'cooldown'/)
  assert.match(m6, /daily_run_cap int not null default 40/); assert.match(m6, /daily_submit_cap int not null default 25/)
})
test('0006: at most 15 test cases per question (trigger)', () => {
  assert.match(m6, />= 15 then/); assert.match(m6, /before insert on public\.test_cases/)
})
test('0006: tables the browser must never write lose INSERT/UPDATE/DELETE; anon loses all table access', () => {
  assert.match(m6, /revoke all on table [^;]*public\.submissions[^;]* from anon;/)
  const w = /revoke insert, update, delete, truncate, references, trigger on table ([^;]*) from authenticated;/.exec(m6)
  assert.ok(w, 'write revoke missing'); for (const t of ['public.submissions', 'public.question_results', 'public.roster', 'public.judge_events', 'public.profiles']) assert.ok(w![1].includes(t), t)
  for (const t of ['public.challenges', 'public.questions', 'public.test_cases', 'public.event_config', 'public.announcements']) assert.ok(!w![1].includes(t), t + ' is admin-edited from the browser: do not revoke its writes')
})
test('0006: admin housekeeping checks is_admin()', () => {
  assert.match(/function public\.admin_housekeeping[\s\S]*?end \$\$;/.exec(m6)![0], /is_admin\(\)/)
})
test('vercel.json: SPA fallback + security headers', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  assert.deepEqual(v.rewrites, [{ source: '/(.*)', destination: '/index.html' }])
  const keys = v.headers.flatMap((h: any) => h.headers.map((x: any) => x.key))
  for (const k of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy', 'Content-Security-Policy-Report-Only']) assert.ok(keys.includes(k), k)
})

// ---------------------------------------------------------------- 0007 scoring v2 (static checks)
const m7 = sql['0007_scoring_v2.sql']
test('0007: wrong attempts deduct points with a floor of 0, in the trigger AND in recompute_results', () => {
  assert.ok(m7, '0007_scoring_v2.sql is missing')
  assert.match(m7, /wrong_penalty_points int not null default 5/)
  const trig = /function public\.apply_submission_result[\s\S]*?end \$\$;/.exec(m7)![0], rec = /function public\.recompute_results[\s\S]*?end \$\$;/.exec(m7)![0]
  assert.match(trig, /greatest\(0, q\.points - coalesce\(pen, 5\) \* wrong_count\)/); assert.match(rec, /greatest\(0, b\.points - pen \* b\.wrong\)/)
  assert.match(trig, /'accepted', 'wrong_answer', 'runtime_error', 'time_limit_exceeded'/, 'compile errors / judge faults still excluded')
  assert.match(rec, /is_admin\(\)/)
})
test('0007: timing uses the server clock; solve time falls back to release time; only the FIRST open counts', () => {
  const trig = /function public\.apply_submission_result[\s\S]*?end \$\$;/.exec(m7)![0]
  assert.match(trig, /greatest\(coalesce\(started, rel\), rel\)/); assert.match(m7, /on conflict do nothing;\s*end \$\$;/)
  assert.match(m7, /perform public\.check_question_access\(uid, p_question\)/, 'start_question must enforce the same access rules')
  assert.ok(!/create policy[^;]*on public\.question_starts for (insert|update|delete|all)/i.test(m7), 'students must not be able to write timers')
  assert.match(m7, /revoke insert, update, delete, truncate, references, trigger on table public\.question_starts from authenticated/)
})
test('0007: Lock forgets a stale manual unlock; release = earliest of manual unlock and schedule', () => {
  assert.match(m7, /new\.unlocked_at := null; new\.unlocked_by := null/); assert.match(m7, /least\(p_unlocked_at, p_unlock_at\)/)
})
test('0007: snapshot internals are service-role only; students read through get_leaderboard() which never returns ids or roll numbers', () => {
  for (const f of ['claim_snapshot_refresh(int, boolean)', 'mark_snapshot_dirty()', 'replace_snapshot(jsonb)', 'standings_facts(uuid)'])
    for (const re of [`revoke all on function public.${f} from public, anon, authenticated;`, `grant execute on function public.${f} to service_role;`]) assert.ok(m7.includes(re), re)
  assert.match(m7, /revoke all on table public\.leaderboard_snapshot, public\.leaderboard_meta from anon, authenticated;/)
  const g = /function public\.get_leaderboard[\s\S]*?end \$\$;/.exec(m7)![0]
  assert.match(g, /auth\.uid\(\)/); assert.match(g, /is_active_user\(\)/); assert.match(g, /leaderboard_public/); assert.ok(!/roll_number/.test(g), 'roll numbers must not be in the student payload')
  assert.ok(!/s\.user_id,/.test(g.replace(/\(s\.user_id = uid\)/g, '')), 'user ids must not be selected into the payload')
  assert.match(m7, /grant execute on function public\.get_leaderboard\(int\) to authenticated;/)
})
test('0007: only a newly accepted answer marks the snapshot dirty (wrong attempts alone do not)', () => {
  assert.match(m7, /after insert on public\.question_results\s+for each row when \(new\.first_accepted_at is not null\)/)
  assert.match(m7, /after update of first_accepted_at, points_awarded on public\.question_results\s+for each row when \(new\.first_accepted_at is not null\)/)
})

// ---------------------------------------------------------------- 0008 languages, 0009 OTP + MFA, 0010 rule book + sponsors, 0011 housekeeping (static checks)
const m8 = sql['0008_languages.sql'], m9 = sql['0009_otp_auth.sql'], m10 = sql['0010_rulebook_sponsors.sql'], m11 = sql['0011_housekeeping.sql']
test('0008: C++ and Java are allowed; old two-language constraints are dropped; bulk toggle is admin-only', () => {
  assert.ok(m8, '0008_languages.sql is missing')
  assert.match(m8, /array\['c', 'cpp', 'java', 'python'\]/); assert.match(m8, /language in \('c', 'cpp', 'java', 'python'\)/); assert.match(m8, /like '%python%'/)
  const f = /function public\.admin_set_language[\s\S]*?end \$\$;/.exec(m8)![0]
  assert.match(f, /is_admin\(\)/); assert.match(f, /cardinality\(array_remove\(languages, p_language\)\) >= 1/, 'disabling must never leave a question with no language')
  assert.match(m8, /grant execute on function public\.admin_set_language\(text, boolean\) to authenticated/)
})
test('0009: OTP helpers are service-role only; link is idempotent and refuses disabled/other-user links; activation entry points closed', () => {
  assert.ok(m9, '0009_otp_auth.sql is missing')
  for (const f of ['roster_for_login(text)', 'find_auth_user(text)', 'link_roster_user(uuid, uuid)'])
    for (const re of [`revoke all on function public.${f} from public, anon, authenticated;`, `grant execute on function public.${f} to service_role;`]) assert.ok(m9.includes(re), re)
  const link = /function public\.link_roster_user[\s\S]*?end \$\$;/.exec(m9)![0]
  assert.match(link, /raise exception 'disabled'/); assert.match(link, /raise exception 'already_linked'/); assert.match(link, /on conflict \(id\) do update/)
  assert.match(m9, /revoke all on function public\.verify_activation\(text, text\) from public, anon, authenticated;/); assert.match(m9, /revoke all on function public\.finish_activation\(uuid, uuid\) from public, anon, authenticated;/)
  assert.match(/function public\.admin_set_roster_email[\s\S]*?end \$\$;/.exec(m9)![0], /is_admin\(\)/)
})
test('0009: MFA enforcement is a switch that defaults OFF (nobody is locked out) and only tightens is_admin()', () => {
  assert.match(m9, /require_admin_mfa boolean not null default false/)
  const adm = /function public\.is_admin[\s\S]*?\$\$;/.exec(m9)![0]
  assert.match(adm, /role = 'admin'/); assert.match(adm, /'aal2'/); assert.match(adm, /security definer set search_path = public/)
})
test('0010: sponsors are RLS-protected, https-only, visible to participants only when visible; logo bucket is admin-write, image types only', () => {
  assert.ok(m10, '0010_rulebook_sponsors.sql is missing')
  assert.match(m10, /alter table public\.sponsors enable row level security/); assert.match(m10, /\^https:\/\//)
  assert.match(m10, /for select to authenticated using \(is_visible and public\.is_active_user\(\)\)/); assert.match(m10, /for all using \(public\.is_admin\(\)\) with check \(public\.is_admin\(\)\)/)
  assert.match(m10, /logo_path ~ '\^\[a-z0-9\]\[a-z0-9\._-\]\{2,199\}\$' and logo_path !~/, 'logo paths must be flat names (no slashes, no ..)'); assert.match(m10, /array\['image\/png', 'image\/jpeg', 'image\/webp'\]/); assert.ok(!/image\/svg/.test(m10), 'SVG must not be allowed')
  for (const op of ['insert', 'update', 'delete']) assert.match(m10, new RegExp(`for ${op} to authenticated[\\s\\S]*?public\\.is_admin\\(\\)`))
  assert.match(m10, /length\(rules\) <= 20000/)
})
test('0011: housekeeping functions are admin-only', () => {
  assert.ok(m11, '0011_housekeeping.sql is missing')
  for (const f of ['admin_db_size', 'admin_compact_submissions']) assert.match(new RegExp(`function public\\.${f}[\\s\\S]*?end \\$\\$;`).exec(m11)![0], /is_admin\(\)/, f)
  assert.match(m11, /verdict is distinct from 'accepted'/, 'accepted results must be kept'); assert.match(m11, /n2\.created_at > s\.created_at/, 'the latest attempt must be kept')
})
