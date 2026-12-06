-- Self-check for migrations 0008 (languages), 0009 (OTP + MFA switch), 0010 (rule book + sponsors), 0011 (housekeeping).
-- NOT executed by me (no Postgres in my environment): run it yourself. Paste into the Supabase SQL editor AFTER 0001-0011.
-- One transaction, ROLLED BACK at the end. Expected final notice: "ALL 0008-0011 CHECKS PASSED". On failure: "CHECK FAILED: ..." or a Postgres error: send it to me.
begin;

create or replace function pg_temp.expect(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.raises(stmt text, expected text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlerrm like '%' || expected || '%' or sqlstate = expected then return; end if;
    raise exception 'CHECK FAILED: [%] raised "%" (%) but "%" was expected', stmt, sqlerrm, sqlstate, expected;
  end;
  raise exception 'CHECK FAILED: [%] did not raise "%"', stmt, expected;
end $$;

do $$
declare
  adm uuid := gen_random_uuid(); s1 uuid := gen_random_uuid(); s2 uuid := gen_random_uuid(); ch uuid; qa uuid; qb uuid; rid1 uuid; rid2 uuid; res jsonb; n int; b boolean; r record;
begin
  insert into auth.users (id, email) values (adm, 'adm@rel.local'), (s1, 's1@rel.local'), (s2, 's2@rel.local');
  update public.profiles set role = 'admin', full_name = 'Rel Admin' where id = adm;
  insert into public.challenges (day_number, title, is_unlocked) values (1, 'rel open', true) returning id into ch;
  insert into public.questions (challenge_id, title, statement, difficulty, points, languages) values (ch, 'qa', 's', 'easy', 100, '{c,cpp,java,python}') returning id into qa;
  insert into public.questions (challenge_id, title, statement, difficulty, points) values (ch, 'qb', 's', 'easy', 100) returning id into qb;   -- default {c,python}
  insert into public.test_cases (question_id, input, expected_output) values (qa, '1', '1'), (qb, '1', '1');

  ---------------------------------------------------------------- 0008 languages
  perform pg_temp.raises(format('insert into public.questions (challenge_id, title, statement, difficulty, points, languages) values (%L, %L, %L, %L, 1, %L)', ch, 'bad', 's', 'easy', '{ruby}'), '23514');
  perform pg_temp.raises(format('insert into public.submissions (user_id, question_id, language, code, status) values (%L, %L, %L, %L, %L)', s1, qa, 'rust', 'x', 'queued'), '23514');
  res := public.begin_submission(s1, qa, 'java', 'public class Main{}', 0);  perform pg_temp.expect(res ? 'id', 'a Java submission is accepted where Java is enabled');
  res := public.begin_submission(s1, qa, 'cpp', 'int main(){}', 0);          perform pg_temp.expect(res ? 'id', 'a C++ submission is accepted where C++ is enabled');
  perform pg_temp.raises(format('select public.begin_submission(%L,%L,%L,%L,0)', s1, qb, 'java', 'x'), 'language_not_allowed');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  n := public.admin_set_language('cpp', true);   perform pg_temp.expect(n >= 1, 'bulk-enable C++ touched the questions that lacked it (' || n || ')');
  execute 'reset role';
  perform pg_temp.expect((select 'cpp' = any (languages) from public.questions where id = qb), 'qb now allows C++');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  n := public.admin_set_language('cpp', false);  perform pg_temp.expect(n >= 1, 'bulk-disable removed it again');
  n := public.admin_set_language('cpp', true);
  execute 'reset role';
  update public.questions set languages = '{c}' where id = qb;
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.admin_set_language('c', false);
  execute 'reset role';
  perform pg_temp.expect((select languages = '{c}' from public.questions where id = qb), 'disabling a language never leaves a question with none');
  perform set_config('request.jwt.claims', json_build_object('sub', s1, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.admin_set_language('java', true); raise exception 'CHECK FAILED: a student toggled a language';
  exception when others then if sqlerrm not like '%forbidden%' then raise; end if; end;
  execute 'reset role';

  ---------------------------------------------------------------- 0009 OTP helpers
  insert into public.roster (roll_number, full_name, email) values ('REL1', 'Rel One', 'Rel1@Rel.Local') returning id into rid1;
  insert into public.roster (roll_number, full_name, email, status) values ('REL2', 'Rel Two', 'rel2@rel.local', 'disabled') returning id into rid2;
  select * into r from public.roster_for_login('  REL1@rel.LOCAL ');
  perform pg_temp.expect(r.roster_id = rid1 and r.user_id is null and r.status = 'pending', 'roster_for_login is case-insensitive and shows the first-time state');
  perform pg_temp.expect(not exists (select 1 from public.roster_for_login('nobody@rel.local')), 'unknown email: no row');
  perform pg_temp.expect(public.find_auth_user('S1@REL.local') = s1, 'find_auth_user finds an existing auth user by email');
  perform public.link_roster_user(rid1, s2);
  select * into r from public.roster where id = rid1;
  perform pg_temp.expect(r.user_id = s2 and r.status = 'active' and r.activated_at is not null, 'link: roster is now active and linked');
  select * into r from public.profiles where id = s2;
  perform pg_temp.expect(r.full_name = 'Rel One' and r.roll_number = 'REL1' and r.is_active, 'link: profile filled from the roster');
  perform public.link_roster_user(rid1, s2);                                                   -- idempotent
  perform pg_temp.raises(format('select public.link_roster_user(%L, %L)', rid1, s1), 'already_linked');
  perform pg_temp.raises(format('select public.link_roster_user(%L, %L)', rid2, s1), 'disabled');
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.roster_for_login('x@y.zz'); raise exception 'CHECK FAILED: a student called roster_for_login'; exception when insufficient_privilege then null; end;
  begin perform public.link_roster_user(rid1, s2); raise exception 'CHECK FAILED: a student called link_roster_user'; exception when insufficient_privilege then null; end;
  begin perform public.find_auth_user('a@b.cc'); raise exception 'CHECK FAILED: a student called find_auth_user'; exception when insufficient_privilege then null; end;
  begin perform public.verify_activation('REL1', 'AAAAAAAAAA'); raise exception 'CHECK FAILED: a student called verify_activation'; exception when insufficient_privilege then null; end;
  begin perform public.admin_set_roster_email(rid2, 'new@rel.local'); raise exception 'CHECK FAILED: a student changed an email';
  exception when others then if sqlerrm not like '%forbidden%' then raise; end if; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.admin_set_roster_email(rid2, ' New2@Rel.Local ');
  execute 'reset role';
  perform pg_temp.expect((select email = 'new2@rel.local' from public.roster where id = rid2), 'admin fixed an unlinked email (normalised)');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.admin_set_roster_email(rid1, 'zzz@rel.local'); raise exception 'CHECK FAILED: changed the email of someone who has signed in';
  exception when others then if sqlerrm not like '%already_signed_in%' then raise; end if; end;
  begin perform public.admin_set_roster_email(rid2, 'not-an-email'); raise exception 'CHECK FAILED: invalid email accepted';
  exception when others then if sqlerrm not like '%invalid_email%' then raise; end if; end;
  execute 'reset role';

  ---------------------------------------------------------------- 0009 MFA switch (default OFF; ON => admin rights need aal2)
  perform pg_temp.expect((select require_admin_mfa = false from public.event_config where id = 1), 'MFA enforcement defaults OFF');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  b := public.is_admin(); execute 'reset role';
  perform pg_temp.expect(b, 'admin recognised with the switch off (password-only session)');
  update public.event_config set require_admin_mfa = true where id = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  execute 'set local role authenticated';
  b := public.is_admin(); execute 'reset role';
  perform pg_temp.expect(not b, 'switch ON: an aal1 (password-only) admin session has NO admin rights');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  execute 'set local role authenticated';
  b := public.is_admin(); execute 'reset role';
  perform pg_temp.expect(b, 'switch ON: an aal2 (code-verified) admin session works');
  perform set_config('request.jwt.claims', json_build_object('sub', s1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  execute 'set local role authenticated';
  b := public.is_admin(); execute 'reset role';
  perform pg_temp.expect(not b, 'a student is never an admin, even with aal2');
  update public.event_config set require_admin_mfa = false where id = 1;

  ---------------------------------------------------------------- 0010 sponsors + rule book
  perform pg_temp.raises('insert into public.sponsors (name, website) values (''Bad'', ''http://insecure.example.com'')', '23514');
  perform pg_temp.raises('insert into public.sponsors (name, website) values (''Bad'', ''javascript:alert(1)'')', '23514');
  perform pg_temp.raises('insert into public.sponsors (name, logo_path) values (''Bad'', ''../x.png'')', '23514');
  perform pg_temp.raises('insert into public.sponsors (name, logo_path) values (''Bad'', ''a/b.png'')', '23514');
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.sponsors (name, website, logo_path, sort_order) values ('Acme', 'https://acme.example.com', 'acme-1.webp', 1);
  insert into public.sponsors (name, is_visible) values ('Hidden Co', false);
  update public.event_config set rules = repeat('r', 15000) where id = 1;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.sponsors;
  perform pg_temp.expect(n = 1, 'a student sees only VISIBLE sponsors (saw ' || n || ')');
  begin insert into public.sponsors (name) values ('Student Co'); raise exception 'CHECK FAILED: a student created a sponsor'; exception when insufficient_privilege then null; end;
  begin update public.sponsors set name = 'Hacked'; get diagnostics n = row_count; if n > 0 then raise exception 'CHECK FAILED: a student edited a sponsor'; end if; exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform pg_temp.expect((select public and file_size_limit = 204800 and 'image/svg+xml' <> all (allowed_mime_types) from storage.buckets where id = 'sponsor-logos'), 'logo bucket: public read, 200 KB cap, no SVG');
  perform pg_temp.expect((select count(*) = 3 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'sponsor logos admin %'), 'three admin-only storage policies exist');
  perform pg_temp.raises('update public.event_config set rules = repeat(''r'', 20001) where id = 1', '23514');

  ---------------------------------------------------------------- 0011 housekeeping
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform pg_temp.expect(public.admin_db_size() > 0, 'admin_db_size works for admins');
  n := public.admin_compact_submissions(48); perform pg_temp.expect(n >= 0, 'compaction runs');
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.admin_db_size(); raise exception 'CHECK FAILED: a student read the database size'; exception when others then if sqlerrm not like '%forbidden%' then raise; end if; end;
  begin perform public.admin_compact_submissions(48); raise exception 'CHECK FAILED: a student compacted submissions'; exception when others then if sqlerrm not like '%forbidden%' then raise; end if; end;
  execute 'reset role';

  raise notice 'ALL 0008-0011 CHECKS PASSED';
end $$;

rollback;
