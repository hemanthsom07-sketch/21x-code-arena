import test from 'node:test'
import assert from 'node:assert/strict'
import { percentile, summarize, parseAccounts } from '../scripts/lib/loadStats.ts'

test('percentile (nearest-rank)', () => {
  const v = Array.from({ length: 100 }, (_, i) => i + 1)
  assert.equal(percentile(v, 50), 50); assert.equal(percentile(v, 95), 95); assert.equal(percentile(v, 100), 100); assert.equal(percentile(v, 0), 1); assert.equal(percentile([], 50), 0); assert.equal(percentile([7], 99), 7)
})
test('summarize: latency percentiles, outcome counts, throughput', () => {
  const s = summarize([{ ms: 100, outcome: 'accepted' }, { ms: 300, outcome: 'accepted' }, { ms: 200, outcome: 'cooldown' }, { ms: 900, outcome: 'network' }], 2000)
  assert.deepEqual(s.outcomes, { accepted: 2, cooldown: 1, network: 1 }); assert.equal(s.max, 900); assert.equal(s.p50, 200); assert.equal(s.requests, 4); assert.equal(s.throughputPerSec, 2)
  assert.equal(summarize([], 0).throughputPerSec, 0)
})
test('account list parsing ignores header, comments and blanks; passwords may contain commas', () => {
  assert.deepEqual(parseAccounts('roll,password\n# comment\n\nLT001,pass,word1\r\nLT002,abc\n,nopass\nonlyroll,'), [{ roll: 'LT001', password: 'pass,word1' }, { roll: 'LT002', password: 'abc' }])
})

import { projectUsage, dayFromMeasurements, FREE_LIMITS, GATE } from '../scripts/lib/usageProjection.ts'
test('usage projection: scales per student-day to the whole event and applies the 70% gate', () => {
  const light = projectUsage({ edgeCalls: 20, egressBytes: 400_000, submissions: 5, bytesPerSubmission: 3000 }, 300, 20)
  assert.equal(light.edgeCalls, 120_000); assert.equal(Math.round(light.egressBytes), 2_400_000_000); assert.equal(light.dbBytes, 90_000_000)
  assert.ok(light.pass); assert.equal(GATE, 0.7); assert.equal(light.worst, 'egress')
  const heavy = projectUsage({ edgeCalls: 90, egressBytes: 300_000, submissions: 25, bytesPerSubmission: 4000 }, 300, 20)   // 540k calls > free 500k
  assert.equal(heavy.pass, false); assert.ok(heavy.edgePct > 1 && heavy.dbPct > 1); assert.equal(heavy.worst, 'database size')   // 600 MB of submissions > 500 MB, even before compaction
  assert.equal(projectUsage({ edgeCalls: 1, egressBytes: 1, submissions: 1, bytesPerSubmission: 1 }, 1, 1).pass, true)
  assert.equal(FREE_LIMITS.edgeCalls, 500_000)
})
test('day-from-measurements counts only Edge Function responses as invocations and fails loudly on a missing measurement', () => {
  const m = { run: { bytes: 1000, edge: true }, board: { bytes: 5000, edge: false } }
  assert.deepEqual(dayFromMeasurements(m, { run: 10, board: 4 }), { edgeCalls: 10, egressBytes: 30_000 })
  assert.throws(() => dayFromMeasurements(m, { nope: 1 }), /nope/)
})
