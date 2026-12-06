// Ranking rules (single source of truth; documented in docs/SCORING_AND_RULES.md).
// The database records trusted FACTS (points after wrong-attempt deductions, timing in seconds); this module only orders them.
export const PENALIZED_VERDICTS = ['wrong_answer', 'runtime_error', 'time_limit_exceeded'] as const
/** Compilation errors and judge faults (internal_error) are never penalised. */
export const isPenalized = (verdict: string | null) => (PENALIZED_VERDICTS as readonly string[]).includes(verdict ?? '')

/** Points for one solved question: the question's points minus `penalty` for every penalised attempt before the first accepted one, never below 0.
 *  (The database applies this same rule in a trigger; this copy exists for tests and documentation.) */
export const questionPoints = (questionPoints: number, wrongBefore: number, penalty: number) => Math.max(0, questionPoints - penalty * Math.max(0, wrongBefore))

export interface Facts {
  user_id: string; full_name: string | null; department: string | null; roll_number: string | null
  solved: number
  points: number            // already net of wrong-attempt deductions
  wrong_count: number       // penalised attempts made before each first accepted answer (solved questions only)
  elapsed_seconds: number   // sum over solved questions: release of the question -> first accepted answer
  solve_seconds: number     // sum over solved questions: the student's first open of the question -> first accepted answer
  last_accept: string | null; first_accept: string | null
}
export interface Standing extends Facts { rank: number }

const ts = (s: string | null) => (s ? Date.parse(s) : Number.POSITIVE_INFINITY)

/** Order, best first:
 *   1. more points
 *   2. less time since release (elapsed)
 *   3. less time since the student first opened each question (solve time)
 *   4. fewer wrong attempts
 *   5. earlier last accepted answer
 *  then name and user id, so the ORDER is always deterministic. Rank uses competition ranking (1,2,2,4):
 *  only participants equal on all five keys share a rank. Anyone with at least one solved question is ranked. */
export function rankStandings(facts: Facts[]): Standing[] {
  const rows = facts.filter(f => f.solved > 0).map(f => ({ ...f, rank: 0 }))
  const cmp = (a: Standing, b: Standing) => b.points - a.points || a.elapsed_seconds - b.elapsed_seconds || a.solve_seconds - b.solve_seconds
    || a.wrong_count - b.wrong_count || ts(a.last_accept) - ts(b.last_accept)
  rows.sort((a, b) => cmp(a, b) || (a.full_name ?? '').localeCompare(b.full_name ?? '') || a.user_id.localeCompare(b.user_id))
  rows.forEach((r, i) => { r.rank = i > 0 && cmp(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1 })
  return rows
}
