-- 0006: security hardening + free-tier protections (Step 1). Safe to re-run.
-- Run AFTER 0001-0005. Not executed by me (no Postgres available): verify with supabase/checks/security_checks.sql.

------------------------------------------------------------------ event_config: per-student daily caps (admin-editable)
alter table public.event_config add column if not exists daily_run_cap int not null default 40;
alter table public.event_config add column if not exists daily_submit_cap int not null default 25;
alter table public.event_config drop constraint if exists event_config_daily_caps_check;
alter table public.event_config add constraint event_config_daily_caps_check
  check (daily_run_cap between 1 and 1000 and daily_submit_cap between 1 and 1000);

------------------------------------------------------------------ generic rate limiter (service role only)
create table if not exists public.rate_limits (
  bucket text not null check (length(bucket) between 1 and 200),
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start));
alter table public.rate_limits enable row level security;   -- no policies: service role only
create index if not exists rate_limits_window_idx on public.rate_limits (window_start);

-- Fixed-window counter. Returns true when the hit is allowed, false when the bucket is already at p_max for this window.
create or replace function public.hit_rate_limit(p_bucket text, p_window_s int, p_max int) returns boolean
language plpgsql security definer set search_path = public as $$
declare ws timestamptz; n int;
begin
  if p_window_s is null or p_window_s < 1 or p_window_s > 172800 or p_max is null or p_max < 1 then raise exception 'bad_arguments'; end if;
  ws := to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s);
  insert into public.rate_limits as r (bucket, window_start, hits) values (p_bucket, ws, 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1 where r.hits < p_max
  returning r.hits into n;
  return n is not null;
end $$;

-- Start of the current calendar day in India (the event's timezone): daily caps reset at 00:00 IST.
create or replace function public.ist_day_start() returns timestamptz
language sql stable set search_path = public as $$
  select (date_trunc('day', now() at time zone 'Asia/Kolkata')) at time zone 'Asia/Kolkata'
$$;

-- Daily counter (resets at 00:00 IST). True = allowed.
create or replace function public.consume_daily(p_bucket text, p_max int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_max is null or p_max < 1 then raise exception 'bad_arguments'; end if;
  insert into public.rate_limits as r (bucket, window_start, hits) values (p_bucket, public.ist_day_start(), 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1 where r.hits < p_max
  returning r.hits into n;
  return n is not null;
end $$;

------------------------------------------------------------------ Run: per-student 3 s spacing (unchanged) + daily cap (new)
create or replace function public.touch_run(p_user uuid, p_min_ms int default 3000) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int; cap int; is_adm boolean;
begin
  insert into public.exec_rate (user_id, last_run_at) values (p_user, now())
  on conflict (user_id) do update set last_run_at = now()
    where public.exec_rate.last_run_at < now() - make_interval(secs => p_min_ms / 1000.0);
  get diagnostics n = row_count;
  if n = 0 then return false; end if;                     -- too fast: does not use up the daily quota
  select exists (select 1 from public.profiles where id = p_user and role = 'admin') into is_adm;
  if not is_adm then                                      -- admins test questions freely
    select daily_run_cap into cap from public.event_config where id = 1;
    if not public.consume_daily('run:' || p_user::text, coalesce(cap, 40)) then raise exception 'daily_limit'; end if;
  end if;
  return true;
end $$;

------------------------------------------------------------------ Submit: 32 KB source cap + daily cap (judge faults do not count)
create index if not exists submissions_user_created_idx on public.submissions (user_id, created_at desc);

create or replace function public.begin_submission(p_user uuid, p_question uuid, p_language text, p_code text, p_cooldown_s int default 10)
returns jsonb language plpgsql security definer set search_path = public as $$
declare acc jsonb; sid uuid; cap int; used int; is_adm boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  acc := public.check_question_access(p_user, p_question);
  if not (acc->'languages') ? p_language then raise exception 'language_not_allowed'; end if;
  if octet_length(p_code) > 32768 then raise exception 'too_large'; end if;
  if exists (select 1 from public.submissions where user_id = p_user and created_at > now() - make_interval(secs => p_cooldown_s)
             and coalesce(verdict, '') <> 'internal_error') then raise exception 'cooldown'; end if;
  select exists (select 1 from public.profiles where id = p_user and role = 'admin') into is_adm;
  if not is_adm then
    select daily_submit_cap into cap from public.event_config where id = 1;
    select count(*) into used from public.submissions
      where user_id = p_user and created_at >= public.ist_day_start() and coalesce(verdict, '') <> 'internal_error';
    if used >= coalesce(cap, 25) then raise exception 'daily_limit'; end if;
  end if;
  insert into public.submissions (user_id, question_id, language, code, status) values (p_user, p_question, p_language, p_code, 'queued') returning id into sid;
  return jsonb_build_object('id', sid, 'time_limit_ms', acc->'time_limit_ms', 'memory_limit_kb', acc->'memory_limit_kb');
end $$;

------------------------------------------------------------------ at most 15 test cases per question
create or replace function public.enforce_test_case_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.test_cases where question_id = new.question_id) >= 15 then
    raise exception 'too_many_test_cases: a question can have at most 15 test cases';
  end if;
  return new;
end $$;
drop trigger if exists test_cases_limit on public.test_cases;
create trigger test_cases_limit before insert on public.test_cases for each row execute function public.enforce_test_case_limit();

------------------------------------------------------------------ housekeeping (admin only): keeps the free 500 MB database small
create or replace function public.admin_housekeeping() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a int; b int;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  delete from public.rate_limits where window_start < now() - interval '2 days'; get diagnostics a = row_count;
  delete from public.judge_events where at < now() - interval '14 days'; get diagnostics b = row_count;
  return jsonb_build_object('rate_limits_deleted', a, 'judge_events_deleted', b);
end $$;

------------------------------------------------------------------ privileges (least privilege; RLS stays the main gate)
-- Nothing the browser does needs the anonymous role to touch tables.
revoke all on table public.profiles, public.challenges, public.questions, public.test_cases, public.submissions, public.question_results,
  public.roster, public.event_config, public.announcements, public.judge_events, public.exec_rate, public.rate_limits from anon;
-- Tables the browser never writes: only security-definer functions / the service role change them.
revoke insert, update, delete, truncate, references, trigger on table public.profiles, public.submissions, public.question_results,
  public.roster, public.judge_events from authenticated;
revoke all on table public.exec_rate, public.rate_limits from authenticated;
-- Admin-edited tables: admins write through RLS, but nobody gets TRUNCATE / REFERENCES / TRIGGER.
revoke truncate, references, trigger on table public.challenges, public.questions, public.test_cases, public.event_config, public.announcements from authenticated;

revoke all on function public.hit_rate_limit(text, int, int) from public, anon, authenticated;
revoke all on function public.consume_daily(text, int) from public, anon, authenticated;
revoke all on function public.ist_day_start() from public, anon, authenticated;
revoke all on function public.enforce_test_case_limit() from public, anon, authenticated;
revoke all on function public.touch_run(uuid, int) from public, anon, authenticated;
revoke all on function public.begin_submission(uuid, uuid, text, text, int) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, int, int) to service_role;
grant execute on function public.consume_daily(text, int) to service_role;
grant execute on function public.ist_day_start() to service_role;
grant execute on function public.touch_run(uuid, int) to service_role;
grant execute on function public.begin_submission(uuid, uuid, text, text, int) to service_role;
revoke all on function public.admin_housekeeping() from public, anon;
grant execute on function public.admin_housekeeping() to authenticated;   -- checks is_admin() inside
