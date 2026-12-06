import test from 'node:test'
import assert from 'node:assert/strict'
import { safeHttpsUrl, validateSponsor, validateLogoFile, logoUrl, fitSize, logoPath, MAX_LOGO_BYTES } from '../src/lib/sponsors.ts'
import { releaseTimes } from '../src/lib/schedule.ts'

test('sponsor links: only https is ever linked (no javascript:, data:, http:, bare text)', () => {
  assert.equal(safeHttpsUrl('https://example.com'), 'https://example.com/')
  assert.equal(safeHttpsUrl(' https://a.io/path?x=1 '), 'https://a.io/path?x=1')
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<b>', 'http://example.com', 'ftp://x.io', 'example.com', 'https://', 'https://localhost', 'https:// space.com', '', null, undefined, 'https://x.io/' + 'a'.repeat(400)])
    assert.equal(safeHttpsUrl(bad as string), null, String(bad))
})
test('sponsor form validation: name length, optional website, order range', () => {
  assert.deepEqual(validateSponsor({ name: 'Acme', website: '', sort_order: 0 }), [])
  assert.deepEqual(validateSponsor({ name: 'Acme', website: 'https://acme.com', sort_order: 5 }), [])
  assert.ok(validateSponsor({ name: ' A ', website: '' }).length); assert.ok(validateSponsor({ name: 'x'.repeat(81), website: '' }).length)
  assert.ok(validateSponsor({ name: 'Acme', website: 'http://acme.com' }).length); assert.ok(validateSponsor({ name: 'Acme', website: 'javascript:1' }).length)
  assert.ok(validateSponsor({ name: 'Acme', website: '', sort_order: 1.5 }).length); assert.ok(validateSponsor({ name: 'Acme', website: '', sort_order: 5000 }).length)
})
test('logo uploads: PNG/JPEG/WebP only (never SVG); sane size', () => {
  for (const t of ['image/png', 'image/jpeg', 'image/webp']) assert.equal(validateLogoFile({ type: t, size: 1000 }), null, t)
  for (const t of ['image/svg+xml', 'text/html', 'application/pdf', 'image/gif', '']) assert.ok(validateLogoFile({ type: t, size: 1000 }), t)
  assert.ok(validateLogoFile({ type: 'image/png', size: 11 * 1024 * 1024 })); assert.equal(MAX_LOGO_BYTES, 204800)
})
test('logo URL is built from the project URL and only for safe stored paths', () => {
  assert.equal(logoUrl('https://abc.supabase.co/', 'x-1.webp'), 'https://abc.supabase.co/storage/v1/object/public/sponsor-logos/x-1.webp')
  for (const bad of [null, undefined, '', '../etc/passwd', 'A B.png', 'x'.repeat(250), 'a']) assert.equal(logoUrl('https://abc.supabase.co', bad as string), null, String(bad))
  assert.match(logoPath('0b1e-1'), /^[a-z0-9._/-]+\.webp$/)
})
test('logo resize keeps the aspect ratio, never enlarges, and is always at least 1 px', () => {
  assert.deepEqual(fitSize(1024, 512), { w: 256, h: 128 }); assert.deepEqual(fitSize(100, 50), { w: 100, h: 50 })
  assert.deepEqual(fitSize(5000, 1), { w: 256, h: 1 }); assert.deepEqual(fitSize(0, 0), { w: 256, h: 256 })
})

test('Schedule all: day n opens at start + (n-1) x 24 h; custom interval; validation', () => {
  const m = releaseTimes('2026-11-06T18:30:00.000Z', [1, 2, 20])   // 2026-11-07 00:00 IST
  assert.equal(m.get(1), '2026-11-06T18:30:00.000Z'); assert.equal(m.get(2), '2026-11-07T18:30:00.000Z'); assert.equal(m.get(20), '2026-11-25T18:30:00.000Z')
  assert.equal(releaseTimes('2026-11-06T18:30:00.000Z', [3], 12).get(3), '2026-11-07T18:30:00.000Z')
  assert.throws(() => releaseTimes('nope', [1])); assert.throws(() => releaseTimes('2026-11-06T18:30:00Z', [0])); assert.throws(() => releaseTimes('2026-11-06T18:30:00Z', [1], 0)); assert.throws(() => releaseTimes('2026-11-06T18:30:00Z', [1.5]))
})
