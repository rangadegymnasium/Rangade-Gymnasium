#!/usr/bin/env bash
# Applies the master migration to a disposable local PostgreSQL database and
# runs the SQL/RLS assertions in rls_tests.sql.
#
#   RANGADE_TEST_DB=rangade_test_$(date +%s) bash supabase/tests/run_sql_tests.sh
#
# Requires a running local PostgreSQL (createdb/psql on PATH). Supabase-only
# parts of the master file (storage, pg_cron, pg_net, Vault) are guarded and
# skip themselves here. Set RANGADE_KEEP_TEST_DB=true to keep the database.
set -euo pipefail

# Test fixtures use current_date, while the app uses business_today() (Asia/Kolkata).
# Run every session in the gym's timezone so results don't depend on the host/CI
# clock (a UTC runner is a day behind IST between 00:00 and 05:30 IST).
export PGTZ=Asia/Kolkata

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="${RANGADE_TEST_DB:-rangade_test_$$}"
PSQL=(psql -v ON_ERROR_STOP=1 -X -q -d "$DB")

createdb "$DB"
cleanup() {
  if [[ "${RANGADE_KEEP_TEST_DB:-false}" != "true" ]]; then
    dropdb --if-exists "$DB"
  fi
}
trap cleanup EXIT

echo "installing Supabase auth stub"
"${PSQL[@]}" <<'SQL'
-- Local Supabase-compatible auth stub for migration/RLS testing.
-- This file is never deployed to production Supabase.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit;
  end if;
end $$;

grant anon, authenticated, service_role to authenticator;

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  encrypted_password text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Mirrors Supabase's auth.uid(): reads the sub claim of the request JWT.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ),
    ''
  )::uuid;
$$;

-- Mirrors Supabase's auth.role().
create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    'anon'
  );
$$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant select on auth.users to authenticated, service_role;

-- Helper used only by tests to impersonate a user. Tests call this inside a
-- transaction, then set the role to authenticated or service_role.
create schema if not exists test;
grant usage on schema test to anon, authenticated, service_role;

create or replace function test.login(p_user_id uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end;
$$;

create or replace function test.login_service()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('role', 'service_role')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
end;
$$;

create or replace function test.logout()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
end;
$$;

grant execute on all functions in schema test to anon, authenticated, service_role;
SQL

for migration in "$ROOT"/supabase/migrations/*.sql; do
  echo "applying $(basename "$migration")"
  "${PSQL[@]}" -f "$migration"
done

echo "running rls_tests.sql"
"${PSQL[@]}" -f "$ROOT/supabase/tests/rls_tests.sql"

echo "SQL tests passed"
