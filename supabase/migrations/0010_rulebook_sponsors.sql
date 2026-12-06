-- 0010: Rule Book text cap + Sponsors (Step 8). Safe to re-run. Run AFTER 0009.
-- Not executed by me (no Postgres): verify with supabase/checks/sponsors_checks.sql.

------------------------------------------------------------------ rule book: the admin-written rules text may be long
do $$
declare r record;
begin
  for r in select c.conname from pg_constraint c where c.conrelid = 'public.event_config'::regclass and c.contype = 'c'
             and pg_get_constraintdef(c.oid) like '%rules%' and c.conname <> 'event_config_rules_length'
  loop execute format('alter table public.event_config drop constraint %I', r.conname); end loop;
end $$;
alter table public.event_config drop constraint if exists event_config_rules_length;
alter table public.event_config add constraint event_config_rules_length check (length(rules) <= 20000);

------------------------------------------------------------------ sponsors (admin-managed; visible to signed-in participants only when visible)
create table if not exists public.sponsors (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 80),
  website text check (website is null or website ~* '^https://[^[:space:]]{3,300}$'),     -- https only: never javascript: or http:
  logo_path text check (logo_path is null or (logo_path ~ '^[a-z0-9][a-z0-9._-]{2,199}$' and logo_path !~ '\.\.')),   -- flat file names only: no slashes, no ..
  sort_order int not null default 0,
  is_visible boolean not null default true,
  created_at timestamptz not null default now());
alter table public.sponsors enable row level security;
drop policy if exists "admins manage sponsors" on public.sponsors;
create policy "admins manage sponsors" on public.sponsors for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists "participants read visible sponsors" on public.sponsors;
create policy "participants read visible sponsors" on public.sponsors for select to authenticated using (is_visible and public.is_active_user());
revoke all on table public.sponsors from anon;
revoke truncate, references, trigger on table public.sponsors from authenticated;

------------------------------------------------------------------ logo storage: public read (they are public images), admin-only write, small image types only
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sponsor-logos', 'sponsor-logos', true, 204800, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "sponsor logos admin insert" on storage.objects;
create policy "sponsor logos admin insert" on storage.objects for insert to authenticated with check (bucket_id = 'sponsor-logos' and public.is_admin());
drop policy if exists "sponsor logos admin update" on storage.objects;
create policy "sponsor logos admin update" on storage.objects for update to authenticated using (bucket_id = 'sponsor-logos' and public.is_admin()) with check (bucket_id = 'sponsor-logos' and public.is_admin());
drop policy if exists "sponsor logos admin delete" on storage.objects;
create policy "sponsor logos admin delete" on storage.objects for delete to authenticated using (bucket_id = 'sponsor-logos' and public.is_admin());
