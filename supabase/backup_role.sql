-- Read-only role for the daily backup job. Run once in the SQL editor as the project owner. Choose your own long random password.
create role backup_ro login password 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD' nosuperuser nocreatedb nocreaterole;
grant usage on schema public to backup_ro;
grant select on all tables in schema public to backup_ro;
alter default privileges in schema public grant select on tables to backup_ro;
-- If pg_dump reports row-level-security errors for some tables, also run:  alter role backup_ro bypassrls;
