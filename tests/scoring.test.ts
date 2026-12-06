import test from 'node:test'
import assert from 'node:assert/strict'
import { rankStandings, questionPoints, isPenalized, type Facts } from '../supabase/functions/_shared/scoring.ts'

const T = '2026-11-07T10:00:00Z'
const f = (id: string, name: string, o: Partial<Facts> = {}): Facts =>
  ({ user_id: id, full_name: name, department: 'CSE', roll_number: id.toUpperCase(), solved: 1, points: 100, wrong_count: 0, elapsed_seconds: 600, solve_seconds: 300, last_accept: T, first_accept: T, ...o })

test('penalised verdicts: wrong answer, runtime error, TLE; never compile errors or judge faults', () => {
  for (const v of ['wrong_answer', 'runtime_error', 'time_limit_exceeded']) assert.equal(isPenalized(v), true, v)
  for (const v of ['accepted', 'compilation_error', 'internal_error', null]) assert.equal(isPenalized(v), false, String(v))
})
test('each wrong attempt deducts 5 points, never below 0 for the question', () => {
  assert.equal(questionPoints(100, 0, 5), 100)
  assert.equal(questionPoints(100, 1, 5), 95)
  assert.equal(questionPoints(100, 3, 5), 85)
  assert.equal(questionPoints(100, 20, 5), 0)
  assert.equal(questionPoints(100, 25, 5), 0, 'floor at 0, never negative')
  assert.equal(questionPoints(100, -2, 5), 100, 'a negative count can never add points')
  assert.equal(questionPoints(100, 4, 0), 100, 'penalty 0 disables the deduction')
})
test('1. more points ranks first, whatever the times', () => {
  const r = rankStandings([f('a', 'A', { points: 95, elapsed_seconds: 1 }), f('b', 'B', { points: 100, elapsed_seconds: 99999, wrong_count: 9 })])
  assert.deepEqual(r.map(x => x.user_id), ['b', 'a']); assert.deepEqual(r.map(x => x.rank), [1, 2])
})
test('2. equal points: less time since release wins', () => {
  const r = rankStandings([f('a', 'A', { elapsed_seconds: 900 }), f('b', 'B', { elapsed_seconds: 899 })])
  assert.deepEqual(r.map(x => x.user_id), ['b', 'a'])
})
test('3. equal points and release time: less time since the student opened the question wins', () => {
  const r = rankStandings([f('a', 'A', { solve_seconds: 400 }), f('b', 'B', { solve_seconds: 120 })])
  assert.deepEqual(r.map(x => x.user_id), ['b', 'a'])
})
test('4. then fewer wrong attempts wins', () => {
  const r = rankStandings([f('a', 'A', { wrong_count: 2 }), f('b', 'B', { wrong_count: 1 })])
  assert.deepEqual(r.map(x => x.user_id), ['b', 'a'])
})
test('5. then earlier last accepted answer wins, and they do NOT share a rank', () => {
  const r = rankStandings([f('a', 'A', { last_accept: '2026-11-07T10:10:00Z' }), f('b', 'B', { last_accept: '2026-11-07T10:09:00Z' })])
  assert.deepEqual(r.map(x => [x.user_id, x.rank]), [['b', 1], ['a', 2]])
})
test('exact ties on all five keys share a rank (1,2,2,4) and are ordered by name then id', () => {
  const r = rankStandings([f('d', 'Zed', { points: 50 }), f('c', 'Cara'), f('b', 'Bob'), f('a', 'Top', { points: 500 })])
  assert.deepEqual(r.map(x => [x.full_name, x.rank]), [['Top', 1], ['Bob', 2], ['Cara', 2], ['Zed', 4]])
})
test('a student who solved something is ranked even with 0 points; nobody with no solve is ranked; empty input is fine', () => {
  assert.deepEqual(rankStandings([]), [])
  assert.equal(rankStandings([f('a', 'A', { solved: 0, points: 0 })]).length, 0)
  const r = rankStandings([f('a', 'A', { points: 0 }), f('b', 'B', { points: 5 })])
  assert.deepEqual(r.map(x => [x.user_id, x.rank]), [['b', 1], ['a', 2]])
})
test('worked example from the Rule Book: 100-point question, 3 wrong attempts then accepted', () => {
  const pts = questionPoints(100, 3, 5)           // 85
  const r = rankStandings([f('a', 'Asha', { points: pts, wrong_count: 3 }), f('b', 'Ben', { points: 100, wrong_count: 0 })])
  assert.deepEqual(r.map(x => [x.full_name, x.points]), [['Ben', 100], ['Asha', 85]])
})
test('ranking does not mutate its input and handles a null name', () => {
  const input = [f('b', 'B'), { ...f('a', 'A'), full_name: null }]
  const copy = JSON.stringify(input); const r = rankStandings(input)
  assert.equal(JSON.stringify(input), copy); assert.equal(r.length, 2)
})
