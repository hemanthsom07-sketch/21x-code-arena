-- 0009: student email-OTP login + admin MFA switch (Step 6). Safe to re-run. Run AFTER 0008.
-- Not executed by me (no Postgres): verify with supabase/checks/otp_checks.sql.
-- Students are matched by the email on the roster. The Edge Function `otp-request` creates their auth user on first login (random password nobody
-- knows, so password login is impossible) and asks Supabase Auth to email a one-time code. The old activation-code flow is retired in the UI.

------------------------------------------------------------------ helpers for the otp-request function (service role only)
create or replace function public.roster_for_login(p_email text) returns table (roster_id uuid, user_id uuid, status text, full_name text, roll_number text)
language sql stable security definer set search_path = public as $$
  select r.id, r.user_id, r.status, r.full_name, r.roll_number from public.roster r where lower(r.email) = lower(trim(p_email)) limit 1
$$;

create or replace function public.find_auth_user(p_email text) returns uuid
language sql stable security definer set search_path = public, auth as $$
  select u.id from auth.users u where lower(u.email) = lower(trim(p_email)) limit 1
$$;

-- Links a freshly created (or already existing) auth user to its roster row and fills the profile. Idempotent.
create or replace function public.link_roster_user(p_roster uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.roster;
begin
  select * into r from public.roster where id = p_roster for update;
  if not found then raise exception 'not_found'; end if;
  if r.status = 'disabled' then raise exception 'disabled'; end if;
  if r.user_id is not null and r.user_id <> p_user then raise exception 'already_linked'; end if;
  insert into public.profiles (id, full_name, roll_number, email, department, year, is_active, activated_at)
  values (p_user, r.full_name, r.roll_number, r.email, r.department, r.year, true, now())
  on conflict (id) do update set full_name = excluded.full_name, roll_number = excluded.roll_number, email = excluded.email,
    department = excluded.department, year = excluded.year, is_active = true, activated_at = coalesce(public.profiles.activated_at, now());
  update public.roster set user_id = p_user, status = 'active', activated_at = coalesce(activated_at, now()), code_hash = null, failed_attempts = 0, locked_until = null
   where id = p_roster;
end $$;

-- Admin: fix a typo in a participant's email BEFORE they have ever signed in (after that, the sign-in identity already exists).
create or replace function public.admin_set_roster_email(p_roster uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare mail text := lower(trim(p_email));
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_email'; end if;
  if exists (select 1 from public.roster where id = p_roster and user_id is not null) then raise exception 'already_signed_in'; end if;
  begin update public.roster set email = mail where id = p_roster and user_id is null;
  exception when unique_violation then raise exception 'duplicate_email'; end;
  if not found then raise exception 'not_found'; end if;
end $$;

------------------------------------------------------------------ admin MFA switch
-- When require_admin_mfa is on, admin rights need an MFA-verified session (JWT claim aal2). Default OFF so nobody is locked out before enrolling:
-- enrol every admin on /admin/security first, then switch it on in Event settings.
alter table public.event_config add column if not exists require_admin_mfa boolean not null default false;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
     and (not coalesce((select require_admin_mfa from public.event_config where id = 1), false)
          or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2');
$$;

------------------------------------------------------------------ privileges
revoke all on function public.roster_for_login(text) from public, anon, authenticated;
revoke all on function public.find_auth_user(text) from public, anon, authenticated;
revoke all on function public.link_roster_user(uuid, uuid) from public, anon, authenticated;
grant execute on function public.roster_for_login(text) to service_role;
grant execute on function public.find_auth_user(text) to service_role;
grant execute on function public.link_roster_user(uuid, uuid) to service_role;
revoke all on function public.admin_set_roster_email(uuid, text) from public, anon;
grant execute on function public.admin_set_roster_email(uuid, text) to authenticated;   -- checks is_admin() inside
-- The old activation entry points stay in the database but are no longer reachable by anyone except admins' own tools:
revoke all on function public.verify_activation(text, text) from public, anon, authenticated;
revoke all on function public.finish_activation(uuid, uuid) from public, anon, authenticated;
