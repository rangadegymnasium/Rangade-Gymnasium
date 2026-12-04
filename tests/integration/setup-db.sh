#!/usr/bin/env bash
# Creates a disposable local database for the real-backend integration tests:
# Supabase-compatible roles + auth stub (PostgREST flavour), the master
# migration, optional extra SQL sections, and the first owner.
#
#   RANGADE_IT_DB=rangade_it_x bash tests/integration/setup-db.sh
#
# Extra SQL (e.g. pending 11.x sections) can be applied after the master with
#   RANGADE_IT_EXTRA_SQL="/path/a.sql /path/b.sql"
# Never point this at the live project: it only talks to the local PG* server.
set -euo pipefail
export PGTZ=Asia/Kolkata
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="${RANGADE_IT_DB:?set RANGADE_IT_DB}"
AUTH_PW="${RANGADE_IT_AUTH_PASSWORD:-rangade_it_authenticator}"
PSQL=(psql -v ON_ERROR_STOP=1 -X -q -d "$DB")

dropdb --if-exists "$DB" >/dev/null 2>&1 || true
createdb "$DB"

"${PSQL[@]}" -v auth_pw="$AUTH_PW" <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
end $$;
alter role authenticator with login password :'auth_pw';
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

-- PostgREST (v10+) only sets request.jwt.claims (one JSON GUC). A custom GUC that
-- was set earlier on a pooled connection reads back as '' (not NULL), so every
-- source is nullif()'d before coalescing — unlike supabase/tests/run_sql_tests.sh.
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  ), '')::uuid;
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    'anon'
  );
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant select on auth.users to authenticated, service_role;
SQL

for migration in "$ROOT"/supabase/migrations/*.sql ${RANGADE_IT_EXTRA_SQL:-}; do
  echo "applying $(basename "$migration")"
  "${PSQL[@]}" -f "$migration" >/dev/null
done

# Supabase grants the API roles usage on public; the master relies on that.
"${PSQL[@]}" <<'SQL'
grant usage on schema public to anon, authenticated, service_role;
insert into auth.users (id, email, email_confirmed_at)
values ('a0000000-0000-4000-8000-000000000001', 'owner@it.test', now());
select bootstrap_first_owner('owner@it.test', jsonb_build_object(
  'legal_name', 'Integration Gym LLP', 'display_name', 'Integration Gym',
  'address_line1', '1 Test Road', 'city', 'Nalasopara', 'state', 'Maharashtra',
  'postal_code', '401209', 'phone', '+919800000001', 'email', 'gym@it.test',
  'owner_name', 'Integration Owner', 'invoice_prefix', 'RG'));
SQL
echo "database $DB ready"
