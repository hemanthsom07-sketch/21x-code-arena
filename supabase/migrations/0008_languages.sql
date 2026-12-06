-- 0008: C++ and Java (Step 5). Safe to re-run. Run AFTER 0007. Not executed by me (no Postgres): verify with supabase/checks/languages_checks.sql.
-- Existing questions keep {c,python}; admins enable the new languages per question (or in bulk with admin_set_language).

-- Drop the old two-language CHECK constraints whatever they were named, then add the widened ones.
do $$
declare r record;
begin
  for r in select c.conname, c.conrelid::regclass::text as tbl from pg_constraint c
           where c.contype = 'c' and c.conrelid in ('public.questions'::regclass, 'public.submissions'::regclass)
             and pg_get_constraintdef(c.oid) like '%python%' and c.conname not in ('questions_languages_allowed', 'submissions_language_allowed')
  loop execute format('alter table %s drop constraint %I', r.tbl, r.conname); end loop;
end $$;
alter table public.questions drop constraint if exists questions_languages_allowed;
alter table public.questions add constraint questions_languages_allowed check (languages <@ array['c', 'cpp', 'java', 'python']);
alter table public.submissions drop constraint if exists submissions_language_allowed;
alter table public.submissions add constraint submissions_language_allowed check (language in ('c', 'cpp', 'java', 'python'));

-- Bulk enable / disable one language on EVERY question (admin). Disabling never leaves a question with no language.
create or replace function public.admin_set_language(p_language text, p_enabled boolean) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if p_language not in ('c', 'cpp', 'java', 'python') then raise exception 'bad_language'; end if;
  if p_enabled then
    update public.questions set languages = array_append(languages, p_language) where not (p_language = any (languages));
  else
    update public.questions set languages = array_remove(languages, p_language)
     where p_language = any (languages) and cardinality(array_remove(languages, p_language)) >= 1;
  end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.admin_set_language(text, boolean) from public, anon;
grant execute on function public.admin_set_language(text, boolean) to authenticated;   -- checks is_admin() inside
