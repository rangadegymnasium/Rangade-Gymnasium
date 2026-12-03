# Acceptance-test matrix

Maps every acceptance condition in **SOP §13**, **PRD §11.1 (AT-01..AT-11)**, **DSD §13** and **TSD §15.2** to the automated tests in this repository and to the manual steps still needed for sign-off (SOP §14: "test cases and test results for all acceptance criteria").

Legend — **Unit**: Vitest in `apps/web/src/**/*.test.ts(x)` (`npm test`). **SQL**: plain-Postgres harness in `supabase/tests/*.sql` (`bash supabase/tests/run_sql_tests.sh`). **E2E**: Playwright in `e2e/*.spec.ts` against the demo adapter (`npm run test:e2e`). **Manual**: must be run on a staging Supabase project with real providers in test mode; record date, tester and result in the sign-off log at the end.

> The E2E suite drives the **demo adapter**, which mirrors the API permission rules in the browser. It proves the screens and flows; it does **not** prove database security. Database/RLS enforcement is proven by the SQL tests and the manual staging checks.

## Matrix

| PRD | SOP 13 / DSD 13 / TSD 15.2 area | Pass condition (summary) | Unit | SQL | E2E | Manual on staging |
|---|---|---|---|---|---|---|
| AT-01 | Member registration | Unique member ID; required details + acknowledgement captured; possible duplicate flagged; no accidental duplicate active member | — | `01_rls_security.sql` (consent defaults off, per-channel choices); `02_backend_rules.sql` (consent rows carry wording/notice versions, duplicate override audited) | `registration.spec.ts` — existing mobile flagged and cannot continue without confirmation + reason; new member must acknowledge the privacy notice and gets an `RG-YYYY-NNNN` ID | Register 2 members concurrently from 2 browsers → distinct IDs; confirm privacy-notice version stored |
| AT-02 | Health privacy | Staff/Member without health permission cannot read another member's declaration; health text absent from lists, invoices, messages | — | `01_rls_security.sql` (member cannot read other member; direct reads denied); `02_backend_rules.sql` (restricted admin/staff without permission see no health; authorised reads logged; staff summary has no health/finance; portal summary has no health) | `privacy-access.spec.ts` — staff areas and member summary show no health text; staff API `health.list` denied; member sees only own declaration | Staff **with** health permission can view and the view is written to the health access log; check a reminder/invoice PDF contains no health text |
| AT-03 | Membership calculation | Expiry/status follows plan dates + approved freeze/extension/grace | `membership.test.ts` (periods, grace, freeze cap, invalid extension) | — | — | Owner-approved rule matrix (D-03) walked through on staging |
| AT-04 | Fee reminders (4-day) | Eligible member receives configured reminder; attempt/status logged; repeat cron run does not duplicate | `reminders.test.ts` (offset, IST send time, idempotency key, no re-queue) | `02_backend_rules.sql` (repeat scheduler run does not duplicate; key format; consent per channel) | `reminders.spec.ts` — Reminder centre lists outbox log with statuses | Set a test member due in 4 days, run scheduler twice → one outbox row; provider test message received |
| AT-05 | Payment suppresses reminders | Pending reminder cancelled for paid cycle; no duplicate | `reminders.test.ts` (settled balance suppresses) | `02_backend_rules.sql` (payment cancels pending fee reminders; re-check before dispatch) | — (covered indirectly by payment flow) | Queue reminder, record full payment, dispatch → item cancelled/suppressed |
| AT-06 | Failed send / retry | Failure logged; bounded retry; record and payment intact | `reminders.test.ts` (consent gating) | `02_backend_rules.sql` (transient failure backoff; permanent failure not retried; duplicate webhook ignored) | `reminders.spec.ts` — failed items visible in log | Invalid number / hard bounce → no infinite retry; transient error → backoff; webhook signature failure rejected; duplicate webhook processed once (TSD 15.2 Email/Retry) |
| AT-07 | Rejoining / opt-out | Expired follow-up scheduled; opted-out member gets no marketing | `reminders.test.ts` (rejoining needs distinct opt-in) | `01_rls_security.sql` (permissions default opt-out); `02_backend_rules.sql` (no rejoining without marketing permission; paused member skipped; one 7-day follow-up task, not duplicated) | — | Expired opted-out member: run scheduler → no rejoining item; opted-in member → item at +7 days |
| AT-08 | Staff attendance | Check-in/out timestamps; duplicate active check-in blocked (unless split shifts); correction requires reason; original retained | — | `02_backend_rules.sql` (late threshold, half day, split shift 2, correction records approving admin, monthly summary/absent days) | `attendance.spec.ts` — staff check-in then check-out; admin correction cannot be saved without a reason; with reason succeeds and audit shows it | Network-loss check on Android device (clear saved/not-saved message) |
| AT-09 | Invoice / receipt | Payment, balance and totals reconcile; unique FY number under concurrency; PDF download/share; finalised invoice not silently editable; cancel needs reason | `money.test.ts`, `invoice-number.test.ts` | `02_backend_rules.sql` (unique invoice numbers, credit note reduces balance, original total immutable, adjustments append-only, balance reconciles) | `finance.spec.ts` — record payment → receipt number + PDF download; invoice cancel blocked without reason | Concurrent invoice generation on staging → no duplicate number; share PDF from Android; GST config reviewed by CA |
| AT-09 | Payment safety (DSD 13) | Only reference metadata stored; disputed/reversed payment flagged | — | `02_backend_rules.sql` (dispute flag leaves payment/membership status unchanged; appears in review queue; resolution) | — | Inspect payment form fields; flag a payment as disputed → appears in admin review without changing membership |
| AT-10 | Role access / API security | Admin, Staff, Member only permitted screens/actions; API rejects direct calls | — | `01_rls_security.sql` (tenant isolation, RLS on every table, admin cannot cross gym); `02_backend_rules.sql` (suspended staff lose access, permission changes audited with reason, members cannot read other members' tasks/requests) | `role-guards.spec.ts` — signed-out redirect; member/staff blocked from admin; admin blocked from member portal; admin-only API calls rejected for staff/member | Call RPCs with a member JWT via REST → 401/403; suspend a staff user → session revoked on next request |
| — | Reports / exports (TSD 15.1 E2E) | Reports run; exports attributable to user | — | — | `reports.spec.ts` — run report and download CSV | Confirm export audit event names the admin |
| — | Audit/security (SOP 13) | Critical actions logged; disabled users lose access | — | `01_rls_security.sql`; `02_backend_rules.sql` (login failures audited and capped, role/permission changes audited) | `attendance.spec.ts` (audit after correction) | Deactivate staff → immediate sign-out; failed logins recorded in `auth_security_events` |
| — | PWA | Installable; SW never caches API/private data | — | — | `pwa.spec.ts` — manifest + icons served and linked; `sw.js` network-only for Supabase routes | Install on Android Chrome and iOS Safari; offline page shows when offline |
| AT-11 | Backup / recovery | Restore demonstrated in test env; runbook provided; Storage objects verified separately | — | — | — | Follow [backup-recovery.md](backup-recovery.md) restore drill; record timings |
| — | Mobile (TSD 15.1) | Capacitor login, keyboard, lifecycle, network loss, session expiry, native builds | `useIdleTimer.test.ts` (inactivity timeout) | — | — | Android emulator + device; iOS simulator if D-01 approves |

## How to run

```sh
npm test                                                     # unit
RANGADE_TEST_DB=rangade_test_$(date +%s) bash supabase/tests/run_sql_tests.sh   # SQL/RLS (local Postgres)
npx playwright install chromium && npm run test:e2e          # E2E (demo mode)
```

## Latest automated results (2026-12-03, demo mode, Chromium 1280×720)

| Suite | Result |
|---|---|
| Unit (`npm test`) | 87 passed |
| E2E (`npm run test:e2e`) | 22 passed (registration 2, privacy-access 4, finance 2, attendance 2, reminders 3, reports 2, role-guards 5, pwa 2) |

An earlier run failed two dialog flows because centred dialogs rendered off-screen on desktop (animation fill-mode overriding the centring transform in `components/dialog.tsx` / `tailwind.config.ts`); this was fixed by the UI owner and both flows now pass.

SQL suites (`01_rls_security.sql`, `02_backend_rules.sql`) were not re-run as part of this E2E pass; run them on a local Postgres before sign-off.

## Sign-off log (manual)

| Test | Environment | Date | Tester | Result | Evidence link |
|---|---|---|---|---|---|
| AT-01 … AT-11 | staging | | | | |
