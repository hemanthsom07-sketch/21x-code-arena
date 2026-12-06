import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
const src = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const walk = (d: string): string[] => readdirSync(new URL('../' + d, import.meta.url), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name])

test('students can only sign in with an emailed code: no password path, no synthetic roll-number email, no activation flow', () => {
  const auth = src('src/lib/auth.tsx'), login = src('src/pages/Login.tsx')
  assert.ok(!/STUDENT_EMAIL_DOMAIN|students\.acm-event\.local|toEmail/.test(auth), 'synthetic student email must be gone')
  assert.equal((auth.match(/signInWithPassword/g) ?? []).length, 1, 'exactly one password sign-in: the admin one')
  const student = login.slice(login.indexOf('function StudentForm'), login.indexOf('function AdminForm'))
  assert.ok(!/type="password"|signIn\(/.test(student), 'the student form must not offer a password')
  assert.match(student, /requestOtp/); assert.match(student, /verifyOtp/)
  assert.match(auth, /type: 'email'/); assert.match(auth, /shouldCreateUser|otp-request/)
  for (const f of walk('src')) if (/\.(ts|tsx)$/.test(f)) assert.ok(!/['"`]\/activate['"`]|pages\/Activate/.test(src(f)), f + ' still points at the retired activation page')
  assert.ok(!existsSync(new URL('../supabase/functions/activate', import.meta.url)), 'the public activate function must be removed')
})
test('admin sign-in supports a second factor and a half-finished MFA sign-in is not treated as signed in', () => {
  const auth = src('src/lib/auth.tsx')
  assert.match(auth, /getAuthenticatorAssuranceLevel/); assert.match(auth, /mfa\.challenge/); assert.match(auth, /mfa\.verify/); assert.match(auth, /MFA_REQUIRED/)
  assert.match(auth, /if \(data\.session && await mfaPending\(\)\) \{ await supabase\.auth\.signOut\(\)/)
})
test('the otp-request function is public but every other function authenticates the caller itself', () => {
  const serve = src('supabase/functions/_shared/serve.ts')
  assert.match(serve, /if \(kind !== 'otp'\) \{[\s\S]*?auth\.getUser\(token\)/)
  assert.ok(existsSync(new URL('../supabase/functions/otp-request/index.ts', import.meta.url)))
  assert.match(serve, /shouldCreateUser|otpAuth\(admin, anon\)/)
})
test('no secret is hardcoded in source or example files', () => {
  const files = [...walk('src'), ...walk('supabase/functions'), ...walk('infra'), ...walk('scripts'), '.env.example'].filter(f => !/\.(png|jpg|svg|webp)$/.test(f))
  for (const f of files) { const t = src(f); assert.ok(!/eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{30,}/.test(t), f + ' contains a JWT-looking string'); assert.ok(!/(JUDGE_TOKEN|PISTON_TOKEN|SERVICE_ROLE_KEY)\s*=\s*[A-Fa-f0-9]{32,}/.test(t), f + ' contains a real-looking token') }
})
