-- 0007: scoring v2 (Step 4). Safe to re-run. Run AFTER 0006. Not executed by me (no Postgres): verify with supabase/checks/scoring_checks.sql.
--  * every wrong attempt before the first accepted answer costs points (default 5), never below 0 per question
--  * per-student timer: starts the first time the student opens a question (server-side), falls back to the release time
--  * fair release time (fixes a stale "unlocked_at" after Lock + reschedule)
--  * leaderboard snapshot: students read a small precomputed table instead of calling an Edge Function (saves the free-plan quota)

------------------------------------------------------------------ config: points lost per wrong attempt
alter table public.event_config add column if not exists wrong_penalty_points int not null default 5;
alter table public.event_config drop constraint if exists event_config_wrong_penalty_points_check;
alter table public.event_config add constraint event_config_wrong_penalty_points_check check (wrong_penalty_points between 0 and 1000);

------------------------------------------------------------------ release time of a challenge (when its questions became available)
-- Earliest of: manual unlock time, scheduled unlock time. Fallbacks: event start, then creation time.
create or replace function public.challenge_release_at(p_unlocked_at timestamptz, p_unlock_at timestamptz, p_created timestamptz) returns timestamptz
language sql stable set search_path = public as $$
  select coalesce(least(p_unlocked_at, p_unlock_at), (select starts_at from public.event_config where id = 1), p_created)
$$;

-- Locking a challenge forgets the old manual-unlock stamp, so a later re-schedule is measured from the NEW release time.
create or replace function public.clear_stale_unlock() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.is_unlocked and not new.is_unlocked then new.unlocked_at := null; new.unlocked_by := null; end if;
  return new;
end $$;
drop trigger if exists challenges_clear_stale_unlock on public.challenges;
create trigger challenges_clear_stale_unlock before update of is_unlocked on public.challenges
  for each row execute function public.clear_stale_unlock();

------------------------------------------------------------------ trusted timing facts stored with each result (seconds)
alter table public.question_results add column if not exists elapsed_seconds int;   -- release -> first accepted
alter table public.question_results add column if not exists solve_seconds int;     -- student's first open of the question -> first accepted

------------------------------------------------------------------ per-student question timer
create table if not exists public.question_starts (
  user_id uuid not null references public.profiles(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  started_at timestamptz not null default now(),
  primary key (user_id, question_id));
alter table public.question_starts enable row level security;
drop policy if exists "read own starts" on public.question_starts;
create policy "read own starts" on public.question_starts for select using (user_id = auth.uid() or public.is_admin());
-- No insert/update policy: rows are created only by start_question() with the SERVER clock (the client can never set or change the time).

create or replace function public.start_question(p_question uuid) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'unauthorized'; end if;
  perform public.check_question_access(uid, p_question);     -- raises if locked / closed / disabled / event not started
  insert into public.question_starts (user_id, question_id) values (uid, p_question) on conflict do nothing;
end $$;

------------------------------------------------------------------ scoring trigger: points = max(0, question points - penalty x wrong attempts)
create or replace function public.apply_submission_result() returns trigger
language plpgsql security definer set search_path = public as $$
declare q public.questions; ch public.challenges; pen int; rel timestamptz; started timestamptz;
begin
  if new.verdict is null or new.verdict is not distinct from old.verdict then return new; end if;
  if new.verdict not in ('accepted', 'wrong_answer', 'runtime_error', 'time_limit_exceeded') then return new; end if;
  select * into q from public.questions where id = new.question_id;
  select * into ch from public.challenges where id = q.challenge_id;
  if ch.closes_at is not null and new.created_at > ch.closes_at then return new; end if;  -- defence in depth
  insert into public.question_results (user_id, question_id) values (new.user_id, new.question_id) on conflict do nothing;
  perform 1 from public.question_results where user_id = new.user_id and question_id = new.question_id for update;  -- serialises concurrent judging
  if new.verdict = 'accepted' then
    select wrong_penalty_points into pen from public.event_config where id = 1;
    rel := public.challenge_release_at(ch.unlocked_at, ch.unlock_at, ch.created_at);
    select started_at into started from public.question_starts where user_id = new.user_id and question_id = new.question_id;
    update public.question_results set
      first_accepted_at = new.created_at, first_accepted_submission = new.id,
      points_awarded = greatest(0, q.points - coalesce(pen, 5) * wrong_count),      -- wrong_count here = penalised attempts BEFORE this acceptance
      elapsed_seconds = greatest(0, floor(extract(epoch from (new.created_at - rel)))::int),
      solve_seconds = greatest(0, floor(extract(epoch from (new.created_at - greatest(coalesce(started, rel), rel))))::int)
    where user_id = new.user_id and question_id = new.question_id and first_accepted_at is null;
  else
    update public.question_results set wrong_count = wrong_count + 1
    where user_id = new.user_id and question_id = new.question_id and first_accepted_at is null;
  end if;
  return new;
end $$;

------------------------------------------------------------------ rebuild results from submissions (admin; use after changing points / penalty / unlock times)
create or replace function public.recompute_results() returns int
language plpgsql security definer set search_path = public as $$
declare n int; pen int;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  select coalesce(wrong_penalty_points, 5) into pen from public.event_config where id = 1;
  delete from public.question_results where true;
  insert into public.question_results (user_id, question_id, first_accepted_at, first_accepted_submission, points_awarded, wrong_count, elapsed_seconds, solve_seconds)
  select b.user_id, b.question_id, b.fa_at, b.fa_id,
         case when b.fa_id is not null then greatest(0, b.points - pen * b.wrong) else 0 end,
         b.wrong,
         case when b.fa_id is not null then greatest(0, floor(extract(epoch from (b.fa_at - b.rel)))::int) end,
         case when b.fa_id is not null then greatest(0, floor(extract(epoch from (b.fa_at - greatest(coalesce(qs.started_at, b.rel), b.rel))))::int) end
  from (
    select s.user_id, s.question_id, qr.points, qr.rel, fa.id as fa_id, fa.created_at as fa_at,
           count(*) filter (where s.verdict in ('wrong_answer', 'runtime_error', 'time_limit_exceeded') and (fa.created_at is null or s.created_at < fa.created_at)) as wrong
    from public.submissions s
    join (select q.id as qid, q.points, c.closes_at, public.challenge_release_at(c.unlocked_at, c.unlock_at, c.created_at) as rel
          from public.questions q join public.challenges c on c.id = q.challenge_id) qr on qr.qid = s.question_id
    left join lateral (select a.id, a.created_at from public.submissions a
                       where a.user_id = s.user_id and a.question_id = s.question_id and a.verdict = 'accepted'
                         and (qr.closes_at is null or a.created_at <= qr.closes_at) order by a.created_at limit 1) fa on true
    where s.verdict is not null and (qr.closes_at is null or s.created_at <= qr.closes_at)
    group by s.user_id, s.question_id, qr.points, qr.rel, fa.id, fa.created_at
    having fa.id is not null or count(*) filter (where s.verdict in ('wrong_answer', 'runtime_error', 'time_limit_exceeded')) > 0
  ) b
  left join public.question_starts qs on qs.user_id = b.user_id and qs.question_id = b.question_id;
  get diagnostics n = row_count;
  update public.leaderboard_meta set dirty = true where id = 1;
  return n;
end $$;

------------------------------------------------------------------ facts for ranking (service role only; ranking rules live in TypeScript)
drop function if exists public.standings_facts(uuid);
create function public.standings_facts(p_challenge uuid default null)
returns table (user_id uuid, full_name text, department text, roll_number text, solved int, points int, wrong_count int,
               elapsed_seconds int, solve_seconds int, last_accept timestamptz, first_accept timestamptz)
language sql stable security definer set search_path = public as $$
  select qr.user_id, p.full_name, p.department, p.roll_number, count(*)::int, sum(qr.points_awarded)::int, sum(qr.wrong_count)::int,
         sum(coalesce(qr.elapsed_seconds, 0))::int, sum(coalesce(qr.solve_seconds, 0))::int, max(qr.first_accepted_at), min(qr.first_accepted_at)
  from public.question_results qr
  join public.questions q on q.id = qr.question_id
  join public.challenges c on c.id = q.challenge_id
  join public.profiles p on p.id = qr.user_id
  where qr.first_accepted_at is not null and p.is_active and p.role = 'student' and (p_challenge is null or c.id = p_challenge)
  group by qr.user_id, p.full_name, p.department, p.roll_number
  order by qr.user_id
$$;

------------------------------------------------------------------ leaderboard snapshot (students read it via get_leaderboard(); it is NOT an Edge Function call)
create table if not exists public.leaderboard_snapshot (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  rank int not null, full_name text, department text, solved int not null, points int not null, wrong_count int not null,
  elapsed_seconds int not null, solve_seconds int not null, last_accept timestamptz);
alter table public.leaderboard_snapshot enable row level security;   -- no policies: read only through get_leaderboard()
create table if not exists public.leaderboard_meta (
  id int primary key check (id = 1), updated_at timestamptz not null default 'epoch', dirty boolean not null default true);
alter table public.leaderboard_meta enable row level security;       -- no policies
insert into public.leaderboard_meta (id) values (1) on conflict do nothing;

-- A newly accepted answer marks the snapshot dirty (wrong attempts alone do not change the standings).
create or replace function public.mark_leaderboard_dirty() returns trigger
language plpgsql security definer set search_path = public as $$
begin update public.leaderboard_meta set dirty = true where id = 1; return null; end $$;
drop trigger if exists question_results_dirty_ins on public.question_results;
create trigger question_results_dirty_ins after insert on public.question_results
  for each row when (new.first_accepted_at is not null) execute function public.mark_leaderboard_dirty();
drop trigger if exists question_results_dirty_upd on public.question_results;
create trigger question_results_dirty_upd after update of first_accepted_at, points_awarded on public.question_results
  for each row when (new.first_accepted_at is not null) execute function public.mark_leaderboard_dirty();

-- Atomically claims the right to rebuild the snapshot (so only ONE caller rebuilds, however many ask).
create or replace function public.claim_snapshot_refresh(p_min_age_s int, p_force boolean default false) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.leaderboard_meta set dirty = false, updated_at = now()
   where id = 1 and (p_force or (dirty and updated_at < now() - make_interval(secs => greatest(0, p_min_age_s))));
  get diagnostics n = row_count;
  return n > 0;
end $$;

create or replace function public.mark_snapshot_dirty() returns void
language sql security definer set search_path = public as $$ update public.leaderboard_meta set dirty = true where id = 1 $$;

create or replace function public.replace_snapshot(p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.leaderboard_snapshot where true;
  insert into public.leaderboard_snapshot (user_id, rank, full_name, department, solved, points, wrong_count, elapsed_seconds, solve_seconds, last_accept)
  select r.user_id, r.rank, r.full_name, r.department, r.solved, r.points, r.wrong_count, r.elapsed_seconds, r.solve_seconds, r.last_accept
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(user_id uuid, rank int, full_name text, department text, solved int, points int,
                                                              wrong_count int, elapsed_seconds int, solve_seconds int, last_accept timestamptz);
  get diagnostics n = row_count;
  return n;
end $$;

-- What students (and admins) call to read the board. No user ids or roll numbers of other people are ever returned.
create or replace function public.get_leaderboard(p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid(); adm boolean; pub boolean; lim int := least(200, greatest(1, coalesce(p_limit, 100)));
        v_rows jsonb; v_me jsonb; total int; meta public.leaderboard_meta;
begin
  if uid is null then raise exception 'unauthorized'; end if;
  adm := public.is_admin();
  if not adm and not public.is_active_user() then raise exception 'disabled'; end if;
  select leaderboard_public into pub from public.event_config where id = 1;
  if not adm and not coalesce(pub, false) then raise exception 'hidden'; end if;
  select * into meta from public.leaderboard_meta where id = 1;
  select count(*) into total from public.leaderboard_snapshot;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.rank, x.name), '[]'::jsonb) into v_rows from (
    select s.rank, coalesce(s.full_name, 'Unnamed') as name, s.department, s.solved, s.points, s.wrong_count, s.elapsed_seconds, s.solve_seconds,
           s.last_accept, (s.user_id = uid) as is_me
    from public.leaderboard_snapshot s order by s.rank, s.full_name, s.user_id limit lim) x;
  select to_jsonb(y) into v_me from (
    select s.rank, coalesce(s.full_name, 'Unnamed') as name, s.department, s.solved, s.points, s.wrong_count, s.elapsed_seconds, s.solve_seconds,
           s.last_accept, true as is_me
    from public.leaderboard_snapshot s where s.user_id = uid) y;
  return jsonb_build_object('rows', v_rows, 'me', v_me, 'total_ranked', total, 'updated_at', meta.updated_at, 'dirty', coalesce(meta.dirty, false));
end $$;

------------------------------------------------------------------ privileges
revoke all on table public.question_starts from anon;
revoke insert, update, delete, truncate, references, trigger on table public.question_starts from authenticated;
revoke all on table public.leaderboard_snapshot, public.leaderboard_meta from anon, authenticated;
revoke all on function public.challenge_release_at(timestamptz, timestamptz, timestamptz) from public, anon;
revoke all on function public.clear_stale_unlock() from public, anon, authenticated;
revoke all on function public.mark_leaderboard_dirty() from public, anon, authenticated;
revoke all on function public.claim_snapshot_refresh(int, boolean) from public, anon, authenticated;
revoke all on function public.mark_snapshot_dirty() from public, anon, authenticated;
revoke all on function public.replace_snapshot(jsonb) from public, anon, authenticated;
revoke all on function public.standings_facts(uuid) from public, anon, authenticated;
grant execute on function public.claim_snapshot_refresh(int, boolean) to service_role;
grant execute on function public.mark_snapshot_dirty() to service_role;
grant execute on function public.replace_snapshot(jsonb) to service_role;
grant execute on function public.standings_facts(uuid) to service_role;
revoke all on function public.start_question(uuid) from public, anon;
grant execute on function public.start_question(uuid) to authenticated;       -- uses auth.uid(); checks access itself
revoke all on function public.get_leaderboard(int) from public, anon;
grant execute on function public.get_leaderboard(int) to authenticated;       -- uses auth.uid(); checks active/admin and leaderboard_public itself
