// Sponsor helpers (pure, unit-tested). Logos live in the public Supabase Storage bucket `sponsor-logos`.
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const   // SVG is deliberately NOT allowed
export const MAX_LOGO_BYTES = 200 * 1024
export const LOGO_MAX_SIDE = 256

/** Only https links are ever rendered as links (never javascript:, data:, or plain http). Returns the normalised URL or null. */
export function safeHttpsUrl(v: string | null | undefined): string | null {
  if (!v) return null
  const s = v.trim()
  if (!/^https:\/\/[^\s]{3,300}$/i.test(s)) return null
  try { const u = new URL(s); return u.protocol === 'https:' && !!u.hostname.includes('.') ? u.toString() : null } catch { return null }
}
export function validateSponsor(s: { name: string; website: string; sort_order?: number }): string[] {
  const e: string[] = []
  const name = s.name.trim()
  if (name.length < 2 || name.length > 80) e.push('Name must be 2-80 characters.')
  if (s.website.trim() && !safeHttpsUrl(s.website)) e.push('Website must be a full https:// link (for example https://example.com).')
  if (s.sort_order !== undefined && (!Number.isInteger(s.sort_order) || s.sort_order < -1000 || s.sort_order > 1000)) e.push('Order must be a whole number from -1000 to 1000.')
  return e
}
export function validateLogoFile(f: { type: string; size: number }): string | null {
  if (!(LOGO_TYPES as readonly string[]).includes(f.type)) return 'Logo must be a PNG, JPEG or WebP image (SVG is not allowed).'
  if (f.size > 10 * 1024 * 1024) return 'Image is too large to process (10 MB max).'
  return null
}
export const logoPath = (id: string) => `${id}.webp`
/** Public URL of a stored logo, built from the Supabase project URL. */
export const logoUrl = (base: string, path: string | null | undefined): string | null =>
  path && /^[a-z0-9][a-z0-9._-]{2,199}$/.test(path) && !path.includes('..') ? `${base.replace(/\/+$/, '')}/storage/v1/object/public/sponsor-logos/${path}` : null
/** Scales to fit LOGO_MAX_SIDE keeping the aspect ratio (never enlarges). */
export function fitSize(w: number, h: number, max = LOGO_MAX_SIDE): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: max, h: max }
  const k = Math.min(1, max / Math.max(w, h)); return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}
/** Browser only: re-encodes any accepted image as a small WebP (<= 256 px) so each page load stays tiny on the free data allowance. */
export async function toLogoBlob(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file)
  const { w, h } = fitSize(bmp.width, bmp.height)
  const c = document.createElement('canvas'); c.width = w; c.height = h
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  for (const q of [0.9, 0.75, 0.6]) {
    const b: Blob | null = await new Promise(r => c.toBlob(r, 'image/webp', q))
    if (b && b.size <= MAX_LOGO_BYTES) return b
  }
  throw new Error('Could not shrink the image below 200 KB. Use a simpler logo.')
}
