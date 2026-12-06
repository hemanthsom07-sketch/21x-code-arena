# Deploy and verify the complete platform (final-event build)

Order: **A** Supabase -> **B** judge VM -> **C** website -> **D** content -> **E** backups -> **F** end-to-end check -> **G** daily routine.
Do it first on STAGING (a separate free Supabase organization), then repeat on PRODUCTION (no earlier than 5 days before the event).
Nothing below is verified by me against live services: tick each "Check" yourself.

## A. Supabase project
1. New project (free plan), region close to students (South Asia/Mumbai). Save the database password.
2. SQL editor, run **in order, one at a time**: `supabase/migrations/0001` ... `0011`. Then run `supabase/checks/` scripts: `competition_checks.sql`, `security_checks.sql`, `scoring_checks.sql`, `release_checks.sql`.
   Check: every script ends with its "ALL ... PASSED" notice and no red error.
3. **Authentication -> Sign In / Providers**: Email enabled; **turn OFF "Allow new users to sign up"** (accounts are created only by the otp-request function).
4. **Authentication -> Emails**: custom SMTP (Brevo: host `smtp-relay.brevo.com`, port 587, your SMTP login and key, a verified sender address).
   Edit the **Magic Link** template so the email shows the code: put `{{ .Token }}` in the body (for example "Your 21X Code Arena code: {{ .Token }}"). Set OTP expiry to about 600 seconds.
   **Authentication -> Rate limits**: raise "emails sent" and "OTPs per hour" to about 100 each (campus traffic shares one IP).
5. Admins (2): Authentication -> Users -> Add user (email + strong password, auto-confirm). Then in the SQL editor:
   `update public.profiles set role = 'admin', full_name = 'Admin One' where id = (select id from auth.users where email = 'admin1@example.com');` (repeat for the second admin).
6. Edge Function secrets (Project Settings -> Edge Functions -> Secrets, or `npx supabase secrets set --env-file supabase/functions/.env`; start from `supabase/functions/.env.example`):
   `JUDGE_ENGINE=piston`, `PISTON_URL=https://<your-vm>.southindia.cloudapp.azure.com`, `PISTON_TOKEN=<JUDGE_TOKEN from the VM>`,
   `ALLOWED_ORIGINS=https://21x-code-arena.vercel.app`, `REQUIRE_ALLOWED_ORIGINS=true`, and (optional but recommended) `TURNSTILE_SECRET`, `REQUIRE_CAPTCHA=true`.
7. Deploy the four functions (the quick-tunnel URL is no longer needed):
   `npx supabase login && npx supabase link --project-ref <REF> && npx supabase functions deploy run submit leaderboard otp-request --no-verify-jwt`

## B. Judge VM (Azure)
1. On the VM, in `infra/piston/azure/`: `cp .env.example .env`; set `JUDGE_TOKEN` (`openssl rand -hex 32`) and `JUDGE_HOST` (the VM's `...cloudapp.azure.com` name).
2. `sudo docker compose up -d`, then `./install-runtimes.sh` (installs gcc for C and C++, Java and Python; takes a few minutes).
3. Check from your PC: `PISTON_URL=https://<host> PISTON_TOKEN=<token> npm run verify:judge -- --bench` must print PASS for C, C++, Java and Python, the isolation checks, and a jobs/second figure.
   Also check that `curl https://<host>/api/v2/runtimes` returns 403 (the proxy allows only the signed execute request).
4. Keep the VM stopped (`az vm deallocate`) when not testing to save credit; it must be running 24/7 during the event.

## C. Website (Vercel)
Project -> Settings -> Environment Variables (Production): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (publishable key), optional `VITE_TURNSTILE_SITE_KEY`. Redeploy.
Check: open `/admin/login` directly and refresh `/leaderboard` (no 404). `vercel.json` ships a report-only security policy; look for blocked-resource warnings in the browser console once, then it can be made enforcing.

## D. Content
1. Admin -> **Participants**: import the roster (Excel -> Save as CSV UTF-8; columns `roll_number, full_name, email`; optional `department, year`).
2. Admin -> **Event**: name, start/end, points lost per wrong attempt (5), daily limits (40 runs, 25 submissions), leaderboard visible, **rules text**.
3. Admin -> **Challenges**: create Day 1..20, then **Schedule all** (first question time + 24 h steps). Open each challenge -> add the question and at most 15 test cases (some hidden), or import a CSV/JSON. Use **Enable C++ / Java** to switch the new languages on for every question.
4. Admin -> **Security**: each admin sets up an authenticator. When both have, tick **Require MFA for administrators** in Event settings.
5. Admin -> **Sponsors** (optional): add name, https website, logo.

## E. Backups (free plan has none)
1. Private GitHub repository. Run `supabase/backup_role.sql` once (choose a password). Create an age key: `age-keygen -o backup.key` (keep `backup.key` OFFLINE; publish only the public key).
2. Repository secrets: `BACKUP_DB_URL` (the session-pooler connection string for `backup_ro`, IPv4) and `BACKUP_AGE_PUBLIC_KEY`. Run the workflow once ("Actions -> database-backup -> Run workflow").
3. **Restore drill (do it on staging before launch):** download the artifact, then
   `age -d -i backup.key backup-*.sql.gz.age | gunzip | psql "<STAGING connection string>"` into an empty staging database (after running migrations 0001-0011 is NOT needed: the dump contains the schema).
   Check: you can sign in as an admin and see challenges, participants and submissions.

## F. End-to-end check (tick each)
- [ ] Student A (a real roster email): "Email me a code" -> code arrives (check spam) -> enters -> dashboard. Unknown email gets the same on-screen message and no email.
- [ ] Admin sign-in with password and authenticator code. A student cannot open `/admin`.
- [ ] Day 1 unlocks at its scheduled time without anyone clicking (set a test challenge 2 minutes ahead).
- [ ] Open a question, **Run** with sample input in each enabled language (C, C++, Java `Main`, Python). **Submit** a correct solution -> Accepted; leaderboard shows it within about a minute.
- [ ] A wrong submission then a correct one: points = question points minus 5. Compile error is not penalised.
- [ ] A student hits 25 submissions -> friendly daily-limit message. 16th test case is refused in the admin UI.
- [ ] Rule Book page shows the live numbers. Sponsors section is hidden with none, appears after adding one, disappears after removing it.
- [ ] Stop the judge VM: Submit shows a judge error and is NOT counted as a wrong attempt. Start it again.
- [ ] Backup workflow green; restore drill done.
- [ ] `scripts/capacity-rehearsal.ts` on STAGING prints PASS (every projected limit under 70%).

## G. Daily routine during the event
Check Supabase **Settings -> Usage** three times a day (50% / 75% / 90% thresholds), the Monitoring page (judge errors, stuck submissions, database size), and that the backup ran. Press **Compact old results** if the database passes 70%.
Levers if usage runs hot: lower the daily run limit in Event settings; the leaderboard page already refreshes only every 3 minutes.
