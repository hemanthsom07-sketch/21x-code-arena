import { supabase } from './supabase'

export interface Fail { ok: false; code: string; message: string }
export interface LbRow { rank: number; name: string; department: string | null; solved: number; points: number; wrong_count: number; elapsed_seconds: number; solve_seconds: number; last_accept: string | null; is_me: boolean; roll_number?: string }
export interface LbOk { ok: true; rows: LbRow[]; me: LbRow | null; total_ranked: number; updated_at: string }

function failure(status?: number): Fail {
  if (status === 404) return { ok: false, code: 'not_deployed', message: 'This feature is not deployed yet. An organizer must deploy the Edge Functions (see PATCH_README.md).' }
  if (status === 401) return { ok: false, code: 'unauthorized', message: 'Your session expired. Please sign in again.' }
  if (status === undefined) return { ok: false, code: 'network', message: 'Could not reach the server. Check your connection and try again.' }
  return { ok: false, code: 'internal', message: 'The server had a problem. Please try again shortly.' }
}
async function call<T>(fn: string, body: object): Promise<T | Fail> {
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) return failure((error as { context?: Response }).context?.status)
  return data as T | Fail
}
export interface ActivateOk {
  ok: true
  message: string
  roll_number: string
}

export async function activateAccount(body: {
  roll_number: string
  code: string
  password: string
}): Promise<ActivateOk | Fail> {
  return call<ActivateOk>('activate', body)
}

/** 3725 -> "1h 02m", 125 -> "2m 05s", 40 -> "40s" */
export function fmtDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`
}

export interface LbQuery { challenge_id?: string | null; limit?: number; export?: boolean; snapshot?: boolean }
/** snapshot:true (the students' overall board) is read straight from the database: it does NOT use an Edge Function call, which keeps the
 *  free-plan quota for Run/Submit. Admin results, CSV export and per-round boards still use the Edge Function. */
export async function fetchLeaderboard(o: LbQuery): Promise<LbOk | Fail> {
  if (!o.snapshot || o.export || o.challenge_id) return call<LbOk>('leaderboard', o)
  const read = async (): Promise<{ ok: true; d: { rows: LbRow[]; me: LbRow | null; total_ranked: number; updated_at: string; dirty: boolean } } | Fail> => {
    const { data, error } = await supabase.rpc('get_leaderboard', { p_limit: o.limit ?? 100 })
    if (error) {
      const m = error.message ?? ''
      if (/hidden/.test(m)) return { ok: false, code: 'hidden', message: 'The leaderboard is hidden by the organizers right now.' }
      if (/disabled/.test(m)) return { ok: false, code: 'disabled', message: 'Your account is disabled. Contact the organizers.' }
      if (/unauthorized|JWT/i.test(m)) return failure(401)
      if (/Could not find the function|PGRST202/i.test(m + (error.code ?? ''))) return { ok: false, code: 'not_deployed', message: 'The leaderboard is not set up yet. An organizer must apply migration 0007.' }
      if (/fetch|network/i.test(m)) return failure(undefined)
      return failure(500)
    }
    return { ok: true, d: data as never }
  }
  let r = await read(); if (!r.ok) return r
  // New accepted answers are normally pushed into the snapshot by the submit function within seconds. If it is still stale after a minute
  // (for example because that rebuild failed), ask the server to rebuild it. An atomic claim makes extra requests nearly free.
  if (r.d.dirty && Date.now() - Date.parse(r.d.updated_at) > 60_000) { await call('leaderboard', { refresh: true }); const again = await read(); if (again.ok) r = again }
  return { ok: true, rows: r.d.rows, me: r.d.me, total_ranked: r.d.total_ranked, updated_at: r.d.updated_at }
}
