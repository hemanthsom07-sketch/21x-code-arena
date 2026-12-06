-- 0011: keep the free-plan database small (Step 7). Safe to re-run. Run AFTER 0010.

-- Database size in bytes (admin): the Supabase free plan allows 500 MB.
create or replace function public.admin_db_size() returns bigint
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return pg_database_size(current_database());
end $$;

-- Drops the stored per-test detail of SUPERSEDED, non-accepted submissions older than p_hours. Keeps code, verdict, score and the latest attempt.
create or replace function public.admin_compact_submissions(p_hours int default 48) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if p_hours is null or p_hours < 1 then raise exception 'bad_arguments'; end if;
  update public.submissions s set results = null
   where s.results is not null and s.verdict is distinct from 'accepted' and s.created_at < now() - make_interval(hours => p_hours)
     and exists (select 1 from public.submissions n2 where n2.user_id = s.user_id and n2.question_id = s.question_id and n2.created_at > s.created_at);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.admin_db_size() from public, anon;
revoke all on function public.admin_compact_submissions(int) from public, anon;
grant execute on function public.admin_db_size() to authenticated;                 -- check is_admin() inside
grant execute on function public.admin_compact_submissions(int) to authenticated;
