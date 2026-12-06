import type { Reply } from './core.ts'
import { rankStandings, type Facts, type Standing } from './scoring.ts'
import { UUID_RE } from './http.ts'

export interface LbDb {
  getProfile(uid: string): Promise<{ role: 'student' | 'admin'; is_active: boolean } | null>
  getConfig(): Promise<{ leaderboard_public: boolean }>
  standingsFacts(challenge: string | null): Promise<Facts[]>
  /** Atomically claims the right to rebuild the snapshot (true for exactly one caller at a time). */
  claimSnapshotRefresh(minAgeSeconds: number, force: boolean): Promise<boolean>
  replaceSnapshot(rows: Record<string, unknown>[]): Promise<void>
  markSnapshotDirty(): Promise<void>
}
export type LbCache = Map<string, { at: number; facts: Facts[] }>
export interface LbDeps { db: LbDb; now?: () => number; cacheTtlMs?: number; cache?: LbCache }
const defaultCache: LbCache = new Map()
const fail = (code: string, message: string): Reply => ({ status: 200, body: { ok: false, code, message } })

/** Rebuilds the overall leaderboard snapshot that students read through get_leaderboard() (no Edge Function call per read).
 *  If anything fails the snapshot is marked dirty again so the next attempt retries. */
export async function refreshSnapshot(db: Pick<LbDb, 'standingsFacts' | 'replaceSnapshot' | 'markSnapshotDirty'>): Promise<number> {
  try {
    const ranked = rankStandings(await db.standingsFacts(null))
    await db.replaceSnapshot(ranked.map(s => ({ user_id: s.user_id, rank: s.rank, full_name: s.full_name, department: s.department, solved: s.solved,
      points: s.points, wrong_count: s.wrong_count, elapsed_seconds: s.elapsed_seconds, solve_seconds: s.solve_seconds, last_accept: s.last_accept })))
    return ranked.length
  } catch (e) { try { await db.markSnapshotDirty() } catch { /* ignore */ } throw e }
}
/** Rebuild only if new accepted answers arrived and the snapshot is at least `minAgeSeconds` old. */
export async function refreshSnapshotIfDue(db: LbDb, minAgeSeconds: number): Promise<boolean> {
  if (!(await db.claimSnapshotRefresh(minAgeSeconds, false))) return false
  await refreshSnapshot(db); return true
}

/** Used for: admin results + CSV export (with roll numbers), per-round boards, and snapshot refresh requests.
 *  The student's main board is read straight from the database (get_leaderboard), not through here.
 *  Access rules: signed-in + (active student | admin). Students never receive roll numbers, emails or user ids of others. */
export async function handleLeaderboard(deps: LbDeps, uid: string, body: any): Promise<Reply> {
  const now = (deps.now ?? Date.now)()
  const challenge = body?.challenge_id == null ? null : String(body.challenge_id)
  if (challenge !== null && !UUID_RE.test(challenge)) return fail('bad_request', 'Invalid request.')
  const limit = Math.min(500, Math.max(1, Number.isFinite(Number(body?.limit)) ? Math.floor(Number(body.limit)) : 100))
  const wantExport = body?.export === true

  const profile = await deps.db.getProfile(uid)
  if (!profile) return fail('forbidden', 'Not allowed.')
  const admin = profile.role === 'admin'
  if (!admin && !profile.is_active) return fail('disabled', 'Your account is disabled. Contact the organizers.')
  if (wantExport && !admin) return fail('forbidden', 'Not allowed.')

  if (body?.refresh === true || body?.force === true) {   // rebuild the snapshot: guarded by an atomic claim, so extra callers cost almost nothing
    if (body.force === true && !admin) return fail('forbidden', 'Not allowed.')
    const claimed = await deps.db.claimSnapshotRefresh(body.force === true ? 0 : 30, body.force === true)
    if (claimed) await refreshSnapshot(deps.db)
    return { status: 200, body: { ok: true, refreshed: claimed } }
  }

  const cfg = await deps.db.getConfig()
  if (!admin && !cfg.leaderboard_public) return fail('hidden', 'The leaderboard is hidden by the organizers right now.')

  const cache = deps.cache ?? defaultCache, ttl = deps.cacheTtlMs ?? 10_000, key = challenge ?? 'all'
  let hit = cache.get(key)
  if (!hit || now - hit.at >= ttl) { hit = { at: now, facts: await deps.db.standingsFacts(challenge) }; cache.set(key, hit) }
  const ranked = rankStandings(hit.facts)

  const shape = (s: Standing) => ({ rank: s.rank, name: s.full_name ?? 'Unnamed', department: s.department, solved: s.solved, points: s.points,
    wrong_count: s.wrong_count, elapsed_seconds: s.elapsed_seconds, solve_seconds: s.solve_seconds, last_accept: s.last_accept,
    is_me: s.user_id === uid, ...(admin ? { roll_number: s.roll_number } : {}) })
  const me = ranked.find(s => s.user_id === uid)
  return { status: 200, body: { ok: true, rows: (wantExport ? ranked : ranked.slice(0, limit)).map(shape), me: me ? shape(me) : null,
    total_ranked: ranked.length, updated_at: new Date(hit.at).toISOString() } }
}
