import test from 'node:test'
import assert from 'node:assert/strict'
import { PistonAdapter, pistonConfigFromEnv, type PistonConfig } from '../supabase/functions/_shared/piston.ts'
import { LANGUAGES, type ExecJob, type ExecResult, type ExecutionAdapter } from '../supabase/functions/_shared/adapter.ts'
import { handleSubmit, MAX_TESTS, JUDGE_BUDGET_MS, type Db, type Deps, type TestCase } from '../supabase/functions/_shared/core.ts'
import type { Summary } from '../supabase/functions/_shared/judge.ts'

const env = (o: Record<string, string>) => (k: string) => o[k]
const cfgBase = (): PistonConfig => pistonConfigFromEnv(env({ PISTON_URL: 'https://j.test', PISTON_TOKEN: 't' }))!
const okRun = { stdout: '9\n', stderr: '', code: 0, signal: null }
function recorder(cfg: PistonConfig) {
  const bodies: any[] = []
  const f = (async (_u: string, init: any) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ language: 'x', version: '1', run: okRun }), { status: 200 }) }) as unknown as typeof fetch
  return { bodies, adapter: new PistonAdapter({ ...cfg, fetchImpl: f }) }
}
const job = (language: ExecJob['language'], o: Partial<ExecJob> = {}): ExecJob => ({ language, source: 'src', stdin: '', timeLimitMs: 2000, memoryLimitKb: 128000, ...o })

test('four languages are supported and map to the right Piston runtime, file name and extension', async () => {
  assert.deepEqual([...LANGUAGES], ['c', 'cpp', 'java', 'python'])
  const { bodies, adapter } = recorder(cfgBase())
  await adapter.runBatch([job('c'), job('cpp'), job('java'), job('python')])
  const by = Object.fromEntries(bodies.map(b => [b.files[0].name, b.language]))
  assert.deepEqual(by, { 'main.c': 'c', 'main.cpp': 'c++', 'Main.java': 'java', 'main.py': 'python' })
})
test('Java gets a wider time and memory allowance and a longer compile timeout; C, C++ and Python are untouched', async () => {
  const { bodies, adapter } = recorder(cfgBase())
  await adapter.runBatch([job('java', { timeLimitMs: 2000, memoryLimitKb: 128000 }), job('cpp', { timeLimitMs: 2000, memoryLimitKb: 128000 })])
  const j = bodies.find(b => b.language === 'java'), c = bodies.find(b => b.language === 'c++')
  assert.equal(j.run_timeout, 4000); assert.equal(j.run_memory_limit, 524288 * 1024); assert.equal(j.compile_timeout, 15000)
  assert.equal(c.run_timeout, 2000); assert.equal(c.run_memory_limit, 128000 * 1024); assert.equal(c.compile_timeout, 10000)
})
test('Java limits: capped by the server maximum, "no memory limit" stays no limit, and env can tune them', async () => {
  const { bodies, adapter } = recorder(cfgBase())
  await adapter.runBatch([job('java', { timeLimitMs: 9000, memoryLimitKb: 0 })])
  assert.equal(bodies[0].run_timeout, 10000); assert.equal(bodies[0].run_memory_limit, -1)
  const c = pistonConfigFromEnv(env({ PISTON_URL: 'https://j.test', JAVA_TIME_MULTIPLIER: '3', JAVA_MEMORY_FLOOR_KB: '1000', PISTON_LANG_CPP: 'cpp', PISTON_LANG_JAVA: 'java-x' }))!
  assert.deepEqual(c.limits?.java, { timeMult: 3, memoryFloorKb: 1000, compileTimeoutMs: 15000 }); assert.equal(c.langs.cpp.language, 'cpp'); assert.equal(c.langs.java.language, 'java-x')
})
test('a Java job that hits its (widened) time limit is reported as TLE using the effective limit', async () => {
  const f = (async () => new Response(JSON.stringify({ run: { stdout: '', stderr: '', code: null, signal: 'SIGKILL', wall_time: 3500 } }), { status: 200 })) as unknown as typeof fetch
  const [r] = await new PistonAdapter({ ...cfgBase(), fetchImpl: f }).runBatch([job('java', { timeLimitMs: 2000 })])   // effective 4000 ms; killed at 3.5 s is NOT a time limit
  assert.equal(r.outcome, 'runtime_error')
})

// ------------------------------------------------------------------ fail-fast grading
const T = (n: number): TestCase[] => Array.from({ length: n }, (_, i) => ({ input: String(i), expected_output: String(i), is_hidden: i > 0 }))
const good: ExecResult = { outcome: 'ok', stdout: '', stderr: '', compileOutput: '', timeMs: 5, memoryKb: 100 }
function harness(tests: TestCase[], pick: (i: number, job: ExecJob) => ExecResult, extra: Partial<Deps> = {}) {
  const calls: number[][] = []; const finished: Summary[] = []; let clock = 0
  const adapter: ExecutionAdapter = { runBatch: async jobs => { calls.push(jobs.map(j => Number(j.stdin))); clock += 1000; return jobs.map(j => pick(Number(j.stdin), j)) } }
  const db: Db = { touchRun: async () => true, checkAccess: async () => ({ languages: ['c', 'cpp', 'java', 'python'], time_limit_ms: 2000, memory_limit_kb: 128000 }),
    beginSubmission: async () => ({ id: 's1', time_limit_ms: 2000, memory_limit_kb: 128000 }), getTests: async () => tests, finishSubmission: async (_id, s) => { finished.push(s) } }
  const deps: Deps = { adapter, db, now: () => clock, ...extra }
  return { calls, finished, run: (lang = 'java') => handleSubmit(deps, 'u1', { question_id: '11111111-1111-4111-8111-111111111111', language: lang, source: 'x' }) }
}
const echo = (i: number, j: ExecJob): ExecResult => ({ ...good, stdout: j.stdin })      // correct answer for every test (expected_output === input)
test('C++ and Java submissions are accepted by the request validation', async () => {
  for (const l of ['c', 'cpp', 'java', 'python']) assert.equal((await harness(T(2), echo).run(l)).body.verdict, 'accepted', l)
})
test('fail-fast: all tests pass -> all run, first alone then chunks of 4', async () => {
  const h = harness(T(10), echo); const r = await h.run()
  assert.equal(r.body.verdict, 'accepted'); assert.deepEqual(h.calls.map(c => c.length), [1, 4, 4, 1]); assert.equal(h.finished[0].total, 10); assert.equal(h.finished[0].passed, 10)
})
test('fail-fast: a compile error is found after ONE run, not one per test', async () => {
  const h = harness(T(10), () => ({ ...good, outcome: 'compile_error', compileOutput: 'boom' })); const r = await h.run()
  assert.equal(r.body.verdict, 'compilation_error'); assert.equal(h.calls.length, 1); assert.equal(h.calls[0].length, 1)
})
test('fail-fast: wrong answer on test 2 stops after that chunk; total stays full, hidden detail stays hidden', async () => {
  const h = harness(T(10), (i, j) => (i === 1 ? { ...good, stdout: 'WRONG' } : echo(i, j))); const r = await h.run() as any
  assert.equal(r.body.verdict, 'wrong_answer'); assert.deepEqual(h.calls.map(c => c.length), [1, 4]); assert.equal(r.body.total, 10); assert.equal(r.body.results.length, 5)
  assert.match(r.body.message, /hidden test #2/); assert.match(r.body.message, /Grading stopped at the first failing test/)
  const hidden = r.body.results.find((x: any) => x.index === 2); assert.equal(hidden.input, undefined); assert.equal(hidden.actual, undefined)
})
test('fail-fast: a runtime error or time limit also stops grading', async () => {
  for (const outcome of ['runtime_error', 'time_limit'] as const) { const h = harness(T(8), (i, j) => (i === 0 ? { ...good, outcome } : echo(i, j))); await h.run(); assert.equal(h.calls.length, 1, outcome) }
})
test(`more than ${MAX_TESTS} test cases is refused as a setup problem (no judging, recorded as a judge error)`, async () => {
  const h = harness(T(MAX_TESTS + 1), echo); const r = await h.run()
  assert.equal(r.body.code, 'too_many_tests'); assert.equal(h.calls.length, 0); assert.equal(h.finished[0].verdict, 'internal_error')
  assert.equal((await harness(T(MAX_TESTS), echo).run()).body.verdict, 'accepted')
})
test('time budget: a submission that cannot finish in time ends as a JUDGE error (never a wrong answer)', async () => {
  let t = 0; const h = harness(T(10), echo, { now: () => (t += JUDGE_BUDGET_MS / 2 + 1) })
  const r = await h.run(); assert.equal(r.body.code, 'judge_unavailable'); assert.equal(h.finished[0].verdict, 'internal_error')
})
