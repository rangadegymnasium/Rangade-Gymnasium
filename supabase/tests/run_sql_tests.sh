#!/usr/bin/env bash
# Applies the production migrations to a disposable local PostgreSQL database
# and runs the SQL/RLS test suite. Requires a running local PostgreSQL.
set -euo pipefail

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

"${PSQL[@]}" -f "$ROOT/supabase/tests/00_auth_stub.sql"

for migration in "$ROOT"/supabase/migrations/*.sql; do
  echo "applying $(basename "$migration")"
  "${PSQL[@]}" -f "$migration"
done

for test in "$ROOT"/supabase/tests/[0-9][0-9]_*.sql; do
  case "$test" in
    */00_auth_stub.sql) continue ;;
  esac
  echo "running $(basename "$test")"
  "${PSQL[@]}" -f "$test"
done

echo "SQL tests passed"
