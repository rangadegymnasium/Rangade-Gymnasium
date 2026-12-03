# Backup and recovery

## Backup plan

Use the Supabase project’s managed backups/PITR only after confirming the selected plan’s retention and recovery coverage. Record the owner for backup monitoring, retention duration, recovery objective and restoration approval. Keep a separate encrypted export for operational continuity if the business requires a copy outside the provider account.

Database backups must include the application schema/data, functions, extensions and migration history. Keep code and migrations in source control; do not put database passwords or dump files in this repository. The private Storage buckets (`member-photos`, `documents`) are **not** included in database backups; if they hold files, copy them separately (for example a scheduled export with the service key to encrypted storage). Health information is never stored in Storage.

## Recovery drill

1. Select a recent backup and a separate, non-production Supabase project.
2. Restore it without changing the production project.
3. The restored database already contains the schema; do **not** re-run the master migration on it (it targets empty projects). To rebuild from scratch instead, run `supabase/migrations/20261203000000_rangade_master.sql` on an empty project, then load data. Verify the gym tenant, admin login, member/membership counts, invoice balances, receipt sequences, audit history and notification outbox.
4. Confirm RLS prevents a member from reading another member’s records and staff cannot access financial/health data without their permission.
5. Keep messaging disabled in the restored environment: do not create the `rangade_dispatch_url` / `rangade_service_key` Vault secrets there (or run `select cron.unschedule('rangade-dispatch-notifications');`), and keep provider secrets unset. Check that no scheduled messages are dispatched to real recipients.
6. Record restore start/end, data point, checks, gaps and operator; get owner sign-off before a production recovery.

## Incident recovery

- If a provider outcome is ambiguous, do not blindly replay the outbox item. Check provider delivery status first; the system marks unknown outcomes for reconciliation.
- If credentials are exposed, rotate the service-role/provider secret in the provider and Supabase, then redeploy affected functions. Never rotate a client publishable key as a substitute for rotating a secret.
- After restoring, review `notification_outbox` and `provider_webhook_events` before enabling the scheduler. De-duplicate external sends against provider history.

## Not yet demonstrated

No Supabase project credentials or configured storage/backups were supplied, so a hosted backup and restore drill has not been run. Record actual backup retention and recovery objective with the project owner before production data is entered.
