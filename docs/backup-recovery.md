# Backup and recovery

What has to survive a disaster: the Postgres database (members, memberships, invoices, payments, attendance, audit log, settings), the private Storage buckets (`member-photos`, `documents`), the Edge Function secrets and Vault secrets, and the code (GitHub). Code and the single master migration live in Git; everything else is covered here.

Related: [production-readiness.md](production-readiness.md) §3, [monitoring-and-incidents.md](monitoring-and-incidents.md).

## 1. Backup layers

| Layer | What it covers | How | Who checks |
| --- | --- | --- | --- |
| Supabase daily backups (Pro plan and above) | Whole database (schema, data, roles, functions) | Automatic. Retention depends on the plan: <https://supabase.com/docs/guides/platform/backups> | Maintainer, daily glance at Database → Backups |
| PITR add-on (recommended once real payments are recorded) | Database to any second inside the retention window | Enable under Database → Backups → Point in time. Pricing per window size: <https://supabase.com/pricing> | Maintainer |
| Monthly logical export | Database, outside the Supabase account (protects against account loss or a deleted project) | `supabase db dump` (below), encrypted, stored on storage the **gym owns** | Maintainer, owner keeps the password |
| Monthly Storage copy | Files in `member-photos` and `documents` (**not** in database backups) | `supabase storage cp` (below), encrypted with the export | Maintainer |
| Secrets inventory | Edge Function secrets, Vault secrets (`rangade_dispatch_url`, `rangade_service_key`), Resend/WhatsApp keys, Android keystore | Names and where they live, in the owner's password manager; the values themselves only there | Owner |

Health information is never stored in Storage. Backup files contain personal and health data: keep them encrypted (for example `age` or a password-protected 7-Zip archive with AES-256), never in this repository, a personal laptop, chat, or email.

## 2. Monthly logical export (database + Storage)

Requirements: Supabase CLI (logged in with an account that can access the project), Docker running (the CLI uses it for `pg_dump`), the database password. CLI reference: <https://supabase.com/docs/reference/cli/supabase-db-dump>, <https://supabase.com/docs/reference/cli/supabase-storage-cp>.

```sh
supabase link --project-ref quapwfsbeywznoyvuvqu
d=rangade-backup-$(date +%Y%m%d); mkdir -p "$d"
supabase db dump --linked -f "$d/roles.sql" --role-only
supabase db dump --linked -f "$d/schema.sql"
supabase db dump --linked -f "$d/data.sql" --use-copy --data-only
supabase storage cp -r ss:///member-photos "$d/storage/member-photos"
supabase storage cp -r ss:///documents "$d/storage/documents"
tar czf "$d.tgz" "$d" && rm -rf "$d"
# encrypt "$d.tgz", copy it to the gym's encrypted storage, delete the unencrypted file
```

Record in the backup log: date, file name, size, row counts of `members`, `invoices`, `payments` (from the SQL Editor), and the operator. Keep 12 monthly exports (owner to confirm against the retention schedule in [privacy-and-compliance.md](privacy-and-compliance.md) §5; exports also contain data that was later erased on request, so old exports must be deleted on schedule).

## 3. Restore drill (quarterly, and before launch)

Goal: prove that a backup can be restored, and measure how long it takes (RTO) and how much data would be lost (RPO). Never restore over production for a drill.

1. Create a **new, separate** Supabase project (same region, `ap-south-1`) named `rangade-restore-YYYYMMDD`.
2. Restore into it using one of:
   - **Dashboard route:** Supabase's "restore to a new project" from a daily backup or PITR point, where the plan offers it (<https://supabase.com/docs/guides/platform/backups>).
   - **Export route:** from the monthly export, following <https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore>:
     ```sh
     psql "$RESTORE_DB_URL" --single-transaction -v ON_ERROR_STOP=1 \
       -f roles.sql -f schema.sql -c 'SET session_replication_role = replica' -f data.sql
     ```
     Then copy Storage back: `supabase link --project-ref <restore-ref>` and `supabase storage cp -r storage/member-photos ss:///member-photos` (same for `documents`). Bucket rows and policies come with `schema.sql`/`data.sql`; the files come from this copy.
   - The restored database already contains the schema: do **not** run the master migration on it (that file targets an empty project). To rebuild from nothing, run `supabase/migrations/20261203000000_rangade_master.sql` on an empty project first, then load only `data.sql`.
3. **Keep messaging off in the copy:** do not create the `rangade_dispatch_url` / `rangade_service_key` Vault secrets, leave provider secrets unset, and run `select cron.unschedule('rangade-dispatch-notifications');`. No reminder may reach a real member from a restored copy.
4. Verify (SQL Editor on the copy):
   ```sql
   select count(*) from members; select count(*) from invoices; select count(*) from payments;
   select max(created_at) from payments;                          -- the data point you restored to (RPO)
   select id, public from storage.buckets;                        -- both buckets present, public = false
   select jobname from cron.job order by jobname;
   ```
   Compare counts with the backup log. Sign in to the copy with a test admin (point a local build at it with `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` in `apps/web/.env.local`), open a member with a photo and an invoice PDF.
5. Check access rules still hold: a test member sees only their own records; staff without the health permission see no health data.
6. Record: start/end time (RTO), restored data point (RPO), checks done, gaps found, operator, owner sign-off. Then **delete the restore project** (it holds real personal data).

## 4. Production recovery (real incident)

1. The owner approves any restore of production (it rolls back every change made after the restore point, including payments recorded since).
2. Prefer a **forward fix** (correct the wrong rows with an audited admin action or a reviewed SQL statement) over a restore when only a few records are affected.
3. If a restore is needed: pause messaging first (`select cron.unschedule('rangade-dispatch-notifications');`), note the exact time of the last good state, restore with PITR (or the latest daily backup) following the Supabase guide, then:
   - review `notification_outbox` and `provider_webhook_events` before re-enabling the scheduler; de-duplicate against the provider's delivery history so members are not messaged twice;
   - re-enter, from paper receipts / bank statements / UPI history, any payments recorded after the restore point, and tell staff which window to re-check;
   - re-schedule dispatch (re-run the cron section of the master migration, or `cron.schedule` with the same job name and schedule).
4. If a provider outcome is ambiguous, do not blindly replay the outbox item: check provider delivery status first; the system marks unknown outcomes for reconciliation.
5. If credentials were exposed: rotate the secret/service-role key or provider secret in the provider and in Supabase (Edge Function secrets and the Vault secret `rangade_service_key`), then redeploy the affected functions. Rotating the publishable key is **not** a substitute.

## 5. Status

- Live project: confirm the plan, backup retention and whether PITR is on (Database → Backups), and write them here: plan ____, daily backup retention ____ days, PITR ____.
- Restore drill: not yet run against the live project. Last drill: ____ (RTO ____, RPO ____, operator ____).
