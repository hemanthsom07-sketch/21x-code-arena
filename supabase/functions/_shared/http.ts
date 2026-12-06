// Pure request helpers (unit-tested). Used by serve.ts.
export function bearerToken(h: { get(name: string): string | null }): string | null {
  const m = /^Bearer\s+(\S{1,4096})$/i.exec((h.get('Authorization') ?? '').trim())
  return m ? m[1] : null
}

/** ALLOWED_ORIGINS unset or "*" => any origin (development). Otherwise only listed origins are echoed back.
 *  requireList=true (set REQUIRE_ALLOWED_ORIGINS=true in production) makes an unset/empty/"*" list FAIL CLOSED: no origin is allowed.
 *  Access-Control-Max-Age lets browsers cache the OPTIONS preflight, so each Run/Submit is one function call instead of two
 *  (matters for the Supabase free plan's invocation quota). */
export function corsHeaders(origin: string | null, allowed: string | undefined, requireList = false): Record<string, string> {
  const base = { 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '7200' }
  const list = (allowed ?? '').split(',').map(s => s.trim()).filter(Boolean)
  if (requireList && (!list.length || list.includes('*'))) return { ...base, Vary: 'Origin' }   // misconfigured production: block, never open
  if (!requireList && (!list.length || list.includes('*'))) return { ...base, 'Access-Control-Allow-Origin': '*' }
  if (origin && list.includes(origin)) return { ...base, 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
  return { ...base, Vary: 'Origin' }   // no ACAO header => the browser blocks the call
}

export const MAX_BODY_BYTES = 131072  // 128 KB: source (32 KB) + stdin (16 KB) + JSON overhead fit comfortably

export async function readJsonLimited(req: Request, maxBytes = MAX_BODY_BYTES): Promise<{ ok: true; body: unknown } | { ok: false; reason: 'too_large' | 'invalid_json' }> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > maxBytes) return { ok: false, reason: 'too_large' }
  const text = await req.text()
  if (new TextEncoder().encode(text).length > maxBytes) return { ok: false, reason: 'too_large' }
  try { return { ok: true, body: text ? JSON.parse(text) : null } } catch { return { ok: false, reason: 'invalid_json' } }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
