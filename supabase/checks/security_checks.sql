-- Self-check for migration 0006 (security hardening + free-tier protections). NOT executed by me (no Postgres in my environment): run it yourself.
-- Paste into the Supabase SQL editor AFTER migrations 0001-0006. One transaction, ROLLED BACK at the end: no data is left behind.
-- Expected: a final notice "ALL 0006 CHECKS PASSED". A failure raises "CHECK FAILED: ..." naming the broken rule, or a Postgres error
-- (for example "permission denied") if the hardening broke something an ADMIN needs. Send me the exact message if anything fails.
begin;

create or replace function pg_temp.expect(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;

create or replace function pg_temp.raises(stmt text, expected text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlerrm like '%' || expected || '%' then return; end if;
    raise exception 'CHECK FAILED: [%] raised "%" but "%" was expected', stmt, sqlerrm, expected;
  end;
  raise exception 'CHECK FAILED: [%] did not raise "%"', stmt, expected;
end $$;

do $$
declare
  adm uuid := gen_random_uuid(); s1 uuid := gen_random_uuid(); ch uuid; q uuid; i int; n int; r boolean; res jsonb; res2 jsonb;
  b_rl boolean := false; b_cd boolean := false; b_tr boolean := false; b_bs boolean := false; b_hk boolean := false; b_pf boolean := false;
  b_dl boolean := false; b_tc boolean := false; b_rt boolean := false; b_an boolean := false;
begin
  insert into auth.users (id, email) values (adm, 'adm@sec.local'), (s1, 's1@sec.local');
  update public.profiles set role = 'admin', full_name = 'Sec Admin' where id = adm;
  update public.profiles set full_name = 'Sec Student', roll_number = 'SEC1' where id = s1;
  insert into public.challenges (day_number, title, is_unlocked) values (1, 'sec open', true) returning id into ch;
  insert into public.questions (challenge_id, title, statement, difficulty, points) values (ch, 'q', 's', 'easy', 100) returning id into q;

  ---------------------------------------------------------------- 15 test cases per question
  for i in 1..15 loop insert into public.test_cases (question_id, input, expected_output) values (q, i::text, i::text); end loop;
  perform pg_temp.raises(format('insert into public.test_cases (question_id, input, expected_output) values (%L, %L, %L)', q, 'x', 'y'), 'too_many_test_cases');

  ---------------------------------------------------------------- rate limiter helpers
  r := public.hit_rate_limit('sec:t', 60, 2); perform pg_temp.expect(r, 'hit 1 allowed');
  r := public.hit_rate_limit('sec:t', 60, 2); perform pg_temp.expect(r, 'hit 2 allowed');
  r := public.hit_rate_limit('sec:t', 60, 2); perform pg_temp.expect(not r, 'hit 3 in the same window is refused');
  r := public.consume_daily('sec:d', 2); perform pg_temp.expect(r, 'daily 1 allowed');
  r := public.consume_daily('sec:d', 2); perform pg_temp.expect(r, 'daily 2 allowed');
  r := public.consume_daily('sec:d', 2); perform pg_temp.expect(not r, 'daily 3 refused');
  perform pg_temp.raises('select public.hit_rate_limit(''x'', 0, 5)', 'bad_arguments');

  ---------------------------------------------------------------- daily Run cap (3 here) - students limited, admins exempt
  update public.event_config set daily_run_cap = 3, daily_submit_cap = 2 where id = 1;
  for i in 1..3 loop
    update public.exec_rate set last_run_at = now() - interval '1 hour' where user_id = s1;
    r := public.touch_run(s1, 3000); perform pg_temp.expect(r, 'run ' || i || ' within the daily cap is allowed');
  end loop;
  r := public.touch_run(s1, 3000); perform pg_temp.expect(not r, 'a too-fast run is refused (rate_limited), not counted as a daily-limit error');
  update public.exec_rate set last_run_at = now() - interval '1 hour' where user_id = s1;
  perform pg_temp.raises(format('select public.touch_run(%L, 3000)', s1), 'daily_limit');
  for i in 1..5 loop
    update public.exec_rate set last_run_at = now() - interval '1 hour' where user_id = adm;
    r := public.touch_run(adm, 3000); perform pg_temp.expect(r, 'admins can run without a daily cap');
  end loop;

  ---------------------------------------------------------------- daily Submit cap (2 here), 32 KB cap, judge faults refunded, admins exempt
  perform pg_temp.raises(format('select public.begin_submission(%L,%L,%L,%L,0)', adm, q, 'c', repeat('x', 32769)), 'too_large');
  res  := public.begin_submission(s1, q, 'c', 'int main(){}', 0);
  res2 := public.begin_submission(s1, q, 'c', 'int main(){}', 0);
  perform pg_temp.raises(format('select public.begin_submission(%L,%L,%L,%L,0)', s1, q, 'c', 'x'), 'daily_limit');
  update public.submissions set verdict = 'internal_error', status = 'judged' where id = (res->>'id')::uuid;
  res := public.begin_submission(s1, q, 'c', 'x', 0);                       -- allowed again: a judge fault does not use up the daily quota
  perform pg_temp.raises(format('select public.begin_submission(%L,%L,%L,%L,0)', s1, q, 'c', 'x'), 'daily_limit');
  for i in 1..4 loop perform public.begin_submission(adm, q, 'c', 'x', 0); end loop;   -- admins are not capped

  ---------------------------------------------------------------- a signed-in STUDENT cannot reach privileged functions or write protected tables
  perform set_config('request.jwt.claims', json_build_object('sub', s1, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.hit_rate_limit('x', 60, 5); exception when insufficient_privilege then b_rl := true; end;
  begin perform public.consume_daily('x', 5); exception when insufficient_privilege then b_cd := true; end;
  begin perform public.touch_run(s1, 3000); exception when insufficient_privilege then b_tr := true; end;
  begin perform public.begin_submission(s1, q, 'c', 'x', 0); exception when insufficient_privilege then b_bs := true; end;
  begin perform public.admin_housekeeping(); exception when others then b_hk := (sqlerrm like '%forbidden%'); end;
  begin update public.profiles set role = 'admin' where id = s1; exception when insufficient_privilege then b_pf := true; end;
  begin delete from public.submissions where user_id = s1; exception when insufficient_privilege then b_dl := true; end;
  begin truncate public.submissions; exception when insufficient_privilege then b_tc := true; end;
  begin perform 1 from public.rate_limits limit 1; exception when insufficient_privilege then b_rt := true; end;
  execute 'reset role';
  perform pg_temp.expect(b_rl, 'students cannot call hit_rate_limit');
  perform pg_temp.expect(b_cd, 'students cannot call consume_daily');
  perform pg_temp.expect(b_tr, 'students cannot call touch_run directly');
  perform pg_temp.expect(b_bs, 'students cannot call begin_submission directly');
  perform pg_temp.expect(b_hk, 'students cannot run admin_housekeeping');
  perform pg_temp.expect(b_pf, 'students cannot update profiles (no self-promotion)');
  perform pg_temp.expect(b_dl, 'students cannot delete submissions');
  perform pg_temp.expect(b_tc, 'students cannot truncate submissions');
  perform pg_temp.expect(b_rt, 'students cannot read rate_limits');

  ---------------------------------------------------------------- the anonymous role has no table access
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
  begin perform 1 from public.challenges limit 1; exception when insufficient_privilege then b_an := true; end;
  execute 'reset role';
  perform pg_temp.expect(b_an, 'anon cannot read challenges');

  ---------------------------------------------------------------- REGRESSION: an ADMIN session must still be able to do everything the admin screens do
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.announcements (title, published) values ('sec admin write', true);
  insert into public.challenges (day_number, title) values (2, 'admin created');
  insert into public.questions (challenge_id, title, statement, difficulty, points) values (ch, 'admin q', 's', 'easy', 10);
  update public.event_config set daily_run_cap = 40, daily_submit_cap = 25 where id = 1; get diagnostics n = row_count;
  res := public.admin_housekeeping();
  execute 'reset role';
  perform pg_temp.expect(n = 1, 'admin can update event_config');
  perform pg_temp.expect(res ? 'rate_limits_deleted', 'admin_housekeeping works for admins');

  raise notice 'ALL 0006 CHECKS PASSED';
end $$;

rollback;
