// Pure maths for the capacity rehearsal (unit-tested): turns measured per-student-day usage into a projection for the whole event
// and compares it with the Supabase FREE plan allowances. The go-live rule agreed with the organizers: every limit must stay below 70%.
export const FREE_LIMITS = { edgeCalls: 500_000, egressBytes: 5 * 1024 ** 3, dbBytes: 500 * 1024 ** 2 }
export const GATE = 0.7
export interface PerStudentDay { edgeCalls: number; egressBytes: number; submissions: number; bytesPerSubmission: number }
export interface Projection { edgeCalls: number; egressBytes: number; dbBytes: number; edgePct: number; egressPct: number; dbPct: number; pass: boolean; worst: string }

export function projectUsage(day: PerStudentDay, students: number, days: number, limits = FREE_LIMITS, gate = GATE): Projection {
  const studentDays = students * days
  const edgeCalls = Math.round(day.edgeCalls * studentDays), egressBytes = Math.round(day.egressBytes * studentDays)
  const dbBytes = Math.round(day.submissions * day.bytesPerSubmission * studentDays)
  const edgePct = edgeCalls / limits.edgeCalls, egressPct = egressBytes / limits.egressBytes, dbPct = dbBytes / limits.dbBytes
  const worstPct = Math.max(edgePct, egressPct, dbPct)
  return { edgeCalls, egressBytes, dbBytes, edgePct, egressPct, dbPct, pass: worstPct < gate, worst: worstPct === edgePct ? 'Edge Function calls' : worstPct === egressPct ? 'egress' : 'database size' }
}
/** Average of measured response sizes per call type, scaled by how often a typical student triggers each in one day. */
export function dayFromMeasurements(m: Record<string, { bytes: number; edge: boolean }>, perDay: Record<string, number>): { edgeCalls: number; egressBytes: number } {
  let edgeCalls = 0, egressBytes = 0
  for (const [k, n] of Object.entries(perDay)) { const s = m[k]; if (!s) throw new Error(`No measurement for "${k}"`); egressBytes += s.bytes * n; if (s.edge) edgeCalls += n }
  return { edgeCalls, egressBytes }
}
