-- Self-check for migration 0007 (scoring v2). NOT executed by me (no Postgres in my environment): run it yourself.
-- Paste into the Supabase SQL editor AFTER migrations 0001-0007. One transaction, ROLLED BACK at the end.
-- Expected: the notice "ALL 0007 CHECKS PASSED". On failure: "CHECK FAILED: ..." or a Postgres error. Send me the exact text.
begin;

create or replace function pg_temp.expect(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;

create or replace function pg_temp.judged(u uuid, q uuid, v text, at timestamptz) returns void language plpgsql as $$
declare sid uuid := gen_random_uuid();
begin
  insert into public.submissions (id, user_id, question_id, language, code, status, created_at) values (sid, u, q, 'c', 'x', 'queued', at);
  update public.submissions set verdict = v, status = 'judged' where id = sid;
end $$;

do $$
declare
  adm uuid := gen_random_uuid(); a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); d uuid := gen_random_uuid();
  ch uuid; q uuid; i int; r record; res jsonb; n int; rel timestamptz := date_trunc('minute', now()) - interval '2 hours';
  t_before timestamptz;
begin
  insert into auth.users (id, email) values (adm, 'adm@sc.local'), (a, 'a@sc.local'), (b, 'b@sc.local'), (c, 'c@sc.local'), (d, 'd@sc.local');
  update public.profiles set role = 'admin', full_name = 'Sc Admin' where id = adm;
  update public.profiles set full_name = 'Asha', roll_number = 'SC1' where id = a;
  update public.profiles set full_name = 'Ben',  roll_number = 'SC2' where id = b;
  update public.profiles set full_name = 'Cy',   roll_number = 'SC3' where id = c;
  update public.profiles set full_name = 'Dee',  roll_number = 'SC4' where id = d;
  update public.event_config set wrong_penalty_points = 5, leaderboard_public = true, starts_at = null, ends_at = null, submissions_open = true where id = 1;
  -- a challenge released 2 hours ago by schedule
  insert into public.challenges (day_number, title, unlock_at) values (1, 'sc day', rel) returning id into ch;
  insert into public.questions (challenge_id, title, statement, difficulty, points) values (ch, 'q', 's', 'easy', 100) returning id into q;
  insert into public.test_cases (question_id, input, expected_output) values (q, '1', '2');

  ---------------------------------------------------------------- 1. wrong attempts cost 5 points each, floor 0
  perform pg_temp.judged(a, q, 'wrong_answer', rel + interval '10 min'); perform pg_temp.judged(a, q, 'runtime_error', rel + interval '11 min');
  perform pg_temp.judged(a, q, 'time_limit_exceeded', rel + interval '12 min'); perform pg_temp.judged(a, q, 'accepted', rel + interval '20 min');
  select * into r from public.question_results where user_id = a and question_id = q;
  perform pg_temp.expect(r.points_awarded = 85 and r.wrong_count = 3, 'asha: 100 - 3x5 = 85 (got ' || r.points_awarded || ' / ' || r.wrong_count || ')');
  perform pg_temp.judged(b, q, 'accepted', rel + interval '30 min');
  select * into r from public.question_results where user_id = b and question_id = q;
  perform pg_temp.expect(r.points_awarded = 100 and r.wrong_count = 0, 'ben: first try = full points');
  for i in 1..25 loop perform pg_temp.judged(c, q, 'wrong_answer', rel + interval '40 min' + (i || ' seconds')::interval); end loop;
  perform pg_temp.judged(c, q, 'compilation_error', rel + interval '41 min');                       -- never penalised
  perform pg_temp.judged(c, q, 'accepted', rel + interval '45 min');
  select * into r from public.question_results where user_id = c and question_id = q;
  perform pg_temp.expect(r.points_awarded = 0 and r.wrong_count = 25 and r.first_accepted_at is not null, 'cy: 25 wrong attempts floors at 0 and still counts as solved');
  perform pg_temp.judged(a, q, 'wrong_answer', rel + interval '50 min'); perform pg_temp.judged(a, q, 'accepted', rel + interval '51 min');
  select * into r from public.question_results where user_id = a and question_id = q;
  perform pg_temp.expect(r.points_awarded = 85 and r.wrong_count = 3, 'attempts AFTER the first acceptance change nothing');

  ---------------------------------------------------------------- 2. release time and elapsed seconds
  select * into r from public.question_results where user_id = b and question_id = q;
  perform pg_temp.expect(r.elapsed_seconds = 1800, 'ben elapsed = 30 min after the scheduled release (got ' || coalesce(r.elapsed_seconds::text, 'null') || ')');
  perform pg_temp.expect(r.solve_seconds = 1800, 'no timer row -> solve time falls back to the release time (cannot be gamed by skipping start_question)');

  ---------------------------------------------------------------- 3. per-student timer via start_question (server clock, idempotent)
  insert into public.question_starts (user_id, question_id, started_at) values (d, q, rel + interval '25 min');       -- stand-in for start_question at 25 min
  insert into public.question_starts (user_id, question_id, started_at) values (d, q, rel + interval '1 min') on conflict do nothing;
  select started_at into r from public.question_starts where user_id = d and question_id = q;
  perform pg_temp.expect(r.started_at = rel + interval '25 min', 'the FIRST open is kept; a later call never moves it');
  perform pg_temp.judged(d, q, 'accepted', rel + interval '35 min');
  select * into r from public.question_results where user_id = d and question_id = q;
  perform pg_temp.expect(r.elapsed_seconds = 2100 and r.solve_seconds = 600, 'dee: elapsed 35 min, solve time 10 min after opening (got ' || r.elapsed_seconds || '/' || r.solve_seconds || ')');

  ---------------------------------------------------------------- 4. Lock clears the stale manual-unlock stamp
  update public.challenges set is_unlocked = true, unlocked_at = rel - interval '5 hours', unlocked_by = adm where id = ch;
  update public.challenges set is_unlocked = false where id = ch;
  select * into r from public.challenges where id = ch;
  perform pg_temp.expect(r.unlocked_at is null and r.unlocked_by is null, 'locking forgets the old manual unlock time');
  perform pg_temp.expect(public.challenge_release_at(rel - interval '5 hours', rel, now()) = rel - interval '5 hours', 'release = earliest of manual unlock and schedule');
  perform pg_temp.expect(public.challenge_release_at(null, rel, now()) = rel, 'scheduled-only release');

  ---------------------------------------------------------------- 5. recompute reproduces the trigger's facts
  select count(*) into n from public.question_results where user_id in (a, b, c, d);
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.recompute_results();
  execute 'reset role';
  select * into r from public.question_results where user_id = a and question_id = q;
  perform pg_temp.expect(r.points_awarded = 85 and r.wrong_count = 3 and r.elapsed_seconds = 1200, 'recompute: asha 85 pts, 3 wrong, 20 min');
  select * into r from public.question_results where user_id = c and question_id = q;
  perform pg_temp.expect(r.points_awarded = 0 and r.wrong_count = 25, 'recompute: cy floors at 0');
  select * into r from public.question_results where user_id = d and question_id = q;
  perform pg_temp.expect(r.solve_seconds = 600, 'recompute keeps the per-student timer');
  select count(*) into i from public.question_results where user_id in (a, b, c, d);
  perform pg_temp.expect(i = n, 'recompute: same number of rows');

  ---------------------------------------------------------------- 6. standings_facts + snapshot flow
  select * into r from public.standings_facts(null) where user_id = a;
  perform pg_temp.expect(r.solved = 1 and r.points = 85 and r.wrong_count = 3 and r.elapsed_seconds = 1200, 'standings_facts: asha');
  perform pg_temp.expect(public.claim_snapshot_refresh(30, false) is not null, 'claim runs');
  perform pg_temp.expect(public.claim_snapshot_refresh(30, false) = false, 'a second claim right away is refused (not dirty / too recent)');
  perform public.mark_snapshot_dirty();
  perform pg_temp.expect(public.claim_snapshot_refresh(3600, false) = false, 'dirty but younger than the minimum age: refused');
  perform pg_temp.expect(public.claim_snapshot_refresh(0, true) = true, 'force always claims');
  n := public.replace_snapshot(jsonb_build_array(
    jsonb_build_object('user_id', b, 'rank', 1, 'full_name', 'Ben', 'department', 'CSE', 'solved', 1, 'points', 100, 'wrong_count', 0, 'elapsed_seconds', 1800, 'solve_seconds', 1800, 'last_accept', now()),
    jsonb_build_object('user_id', a, 'rank', 2, 'full_name', 'Asha', 'department', null, 'solved', 1, 'points', 85, 'wrong_count', 3, 'elapsed_seconds', 1200, 'solve_seconds', 1200, 'last_accept', now())));
  perform pg_temp.expect(n = 2, 'replace_snapshot stored 2 rows');

  ---------------------------------------------------------------- 7. students read the board through get_leaderboard(): own flag, no ids / roll numbers; hidden when switched off
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  res := public.get_leaderboard(100);
  execute 'reset role';
  perform pg_temp.expect(jsonb_array_length(res->'rows') = 2 and (res->>'total_ranked')::int = 2, 'two ranked rows');
  perform pg_temp.expect((res->'rows'->0->>'name') = 'Ben' and (res->'rows'->1->>'is_me')::boolean = true, 'ordered by rank; asha is flagged is_me');
  perform pg_temp.expect((res->'me'->>'rank')::int = 2, 'me = rank 2');
  perform pg_temp.expect(position('user_id' in res::text) = 0 and position('roll_number' in res::text) = 0 and position('SC1' in res::text) = 0, 'no user ids or roll numbers in the student payload');
  update public.event_config set leaderboard_public = false where id = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.get_leaderboard(100); raise exception 'CHECK FAILED: a student could read the board while it was switched off';
  exception when others then if sqlerrm not like '%hidden%' then raise; end if; end;
  execute 'reset role';
  update public.event_config set leaderboard_public = true where id = 1;

  ---------------------------------------------------------------- 8. students cannot touch the snapshot machinery or write timers
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.replace_snapshot('[]'::jsonb); raise exception 'CHECK FAILED: student could call replace_snapshot';
  exception when insufficient_privilege then null; end;
  begin perform public.claim_snapshot_refresh(0, true); raise exception 'CHECK FAILED: student could call claim_snapshot_refresh';
  exception when insufficient_privilege then null; end;
  begin insert into public.question_starts (user_id, question_id, started_at) values (b, q, now()); raise exception 'CHECK FAILED: student wrote question_starts';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.leaderboard_snapshot limit 1; raise exception 'CHECK FAILED: student read the raw snapshot table';
  exception when insufficient_privilege then null; end;
  execute 'reset role';

  raise notice 'ALL 0007 CHECKS PASSED';
end $$;

rollback;
