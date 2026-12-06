# Changelog

## Final-event build, Steps 5-9: languages, OTP, Rule Book, Sponsors, operations
- **Languages:** C++ and Java (class Main) added (migration 0008); per-question switches + bulk enable; Java time/memory/compile allowances; **fail-fast** grading, 15-test cap, 100 s judge budget.
- **Student login:** emailed one-time code only (`otp-request` function, migration 0009); the public activation function, page and codes are removed. Admin MFA (authenticator) with an optional database-level enforcement switch.
- **Rule Book** page with live settings; **Sponsors** (migration 0010, public logo bucket with admin-only writes); **Schedule all**; free-plan health card + compaction (migration 0011).
- **Ops:** `infra/piston/azure/` (HTTPS judge), `install-runtimes.sh`, daily backup workflow, `capacity-rehearsal.ts`, `docs/DEPLOY.md`, `supabase/checks/release_checks.sql`.
- **Tests:** 179 unit tests.

## Final-event build, Step 4: scoring v2 (migration 0007)
- **Wrong attempts cost points:** 5 per penalised attempt before the first accepted answer (admin-editable), never below 0 per question. Replaces the old penalty-minutes model.
- **Per-student timer:** `start_question()` records the first time a student opens a question (server clock, idempotent); solve time falls back to the release time.
- **Ranking:** points, elapsed, solve time, fewer wrong attempts, earlier last accept. All timings in seconds.
- **Fair release time:** earliest of manual unlock and schedule; Lock clears the stale manual-unlock stamp.
- **Leaderboard snapshot:** students read `get_leaderboard()` (database call, no Edge Function) rebuilt after accepted answers (at most every 30 s) and on request; the stale-board fallback and admin force refresh use the `leaderboard` function. Dashboard rank and the board poll every 3 minutes.
- **Checks:** `supabase/checks/scoring_checks.sql` (new); 146 unit tests.

## Final-event build, Step 1: security foundation + free-tier protections (migration 0006)
- **New migration `0006_security_hardening.sql`** (run after 0005): per-student daily caps (40 runs, 25 submissions, reset 00:00 IST, admin-editable on the Event screen, admins exempt, judge faults refunded); 32 KB source cap; max 15 test cases per question (DB trigger + import/UI checks); `rate_limits` table with `hit_rate_limit()` / `consume_daily()` (service role only); `admin_housekeeping()`; least-privilege table grants (anon has none; the browser can no longer write submissions, results, roster, judge events or profiles).
- **Edge Functions**: CORS preflight is cached (`Access-Control-Max-Age`) so each Run/Submit costs one invocation; `REQUIRE_ALLOWED_ORIGINS=true` makes production fail closed if `ALLOWED_ORIGINS` is missing; friendly `daily_limit` reply; request body cap 128 KB.
- **Vercel**: `vercel.json` adds the SPA fallback (deep links such as /admin/login survive a refresh) and security headers; the Content-Security-Policy is **report-only** until it has been checked in a browser.
- **Security**: removed the committed judge token from `infra/piston/.env.example` (rotate any token that was ever used).
- **Checks**: `supabase/checks/security_checks.sql` (new) and an updated `competition_checks.sql`; 9 new unit tests (134 total).

# Earlier release: full-project integration and verification

## Fixed
- **Windows: every C compile failed silently** (7 failing tests). The test helper launched gcc by the name found on PATH. Tools installed by winget (e.g. WinLibs gcc) are symlinks in a `Links` folder; `gcc --version` works through the link but the compiler backend needs DLLs from the *real* install folder, which isn't on PATH, so gcc exited non-zero with no output and the helper reported it as `compilation_error`. The helper now resolves the compiler's real path, puts that folder first on PATH for compile and run, and keeps gcc's temp files in the per-job folder. *(Most probable cause; I could not reproduce it without Windows. If it persists, `npm run diagnose:toolchain` shows the exact failure.)*
- A compiler that exits non-zero with **no diagnostics** is now reported as a test-setup error (with the exit code), never as a student compile error. Compiler/launch failures are no longer swallowed.
- Cleanup of the job folder can no longer change a verdict or throw (Windows keeps just-run `.exe` files locked: retries + best effort). This was a plausible cause of the "verdict undefined" Piston test result.
- Piston end-to-end tests used a 5 s request timeout, too tight for cold Windows compiles; raised to 60 s for those tests only (the timeout behaviour itself still has its own test).
- **Piston adapter**: a question time limit above Piston's server maximum (10 s) made Piston reject every run with HTTP 400. The adapter now clamps to `PISTON_MAX_RUN_TIMEOUT_MS`; the admin form caps time limit at 10000 ms.
- **CSV import** rejected files saved by Excel as "CSV UTF-8" (byte-order mark broke the first header). BOM is now stripped (CSV and JSON).

## Added
- `npm test` (serial), `npm run verify:judge`, `npm run diagnose:toolchain`.
- Tests: C infinite loop (TLE), C runtime error via exit status, meaningful C compiler diagnostics, toolchain emulation of the suspected Windows condition, silent-compiler-failure reporting, run_timeout clamp, CSV/JSON import (previously untested). 37 -> 49 tests.
- Root `.env.example`; `PHASE3_FREE_JUDGE.md` (was missing from the ZIP) and a rewritten `README.md`.

## Removed / cleaned
- `supabase/tests/` (stale older copies of tests; not run by anything), `dist/`, `tsconfig.tsbuildinfo`, `.env` (contains your Supabase project values, so it is not in the ZIP).
