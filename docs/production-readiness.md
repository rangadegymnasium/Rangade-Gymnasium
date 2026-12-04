# Production readiness and launch checklist

Scope: one gym, 2,000–5,000 members, about 20 staff, one owner (super admin). Supabase project `quapwfsbeywznoyvuvqu` (Mumbai), web on Vercel, Android/iOS via Capacitor. Tick every box before inviting members; keep this file updated as the record of what was done and by whom.

Related: [deployment.md](deployment.md), [backup-recovery.md](backup-recovery.md), [monitoring-and-incidents.md](monitoring-and-incidents.md), [privacy-and-compliance.md](privacy-and-compliance.md).

## Status on 2026-12-04 (live project)

| Item | State | Action |
| --- | --- | --- |
| Custom SMTP for Auth emails | **Not set: built-in mailer (a few emails per hour)** | **Launch blocker.** Set up Resend SMTP (§2) before inviting staff or members in bulk; password resets also depend on it. |
| Leaked-password protection | Off | Turn on (§1) if the plan offers it. |
| Public sign-up | Disabled | Keep. |
| Minimum password length | 10 | Keep. |
| Refresh-token rotation | On | Keep. |
| Security advisors | Only expected findings (security-definer RPCs that check the caller's role themselves; three anon RPCs: `auth_login_failure_record`, `invoice_public_get`, `public_site_profile`) | Re-check after every SQL change. |
| Web headers (CSP, HSTS, frame, cache) | Verified with `curl -sI` on `/`, `/login`, `/sw.js`, `/assets/*` | Re-check after a header change. |

## Sizing for 2,000–5,000 members

Load model: up to 5,000 members × at most one check-in a day ≈ 150k attendance rows a month (under 2M a year); invoices and payments a few thousand a month; ~20 staff/admin sessions that poll a few small queries once a minute (UPI queue, WhatsApp queue). The browser and apps talk to Supabase only over HTTPS (PostgREST RPCs, Auth, Edge Functions; no Realtime), so the number of members does not translate into Postgres connections: PostgREST and Auth keep their own small pools.

- **Database plan:** Supabase **Pro** (or higher) is required: the Free plan pauses inactive projects and has no downloadable backups. The smallest Pro compute size is enough for this load; move up one compute size only if Reports → Database shows sustained high CPU or memory during the morning/evening rush, or the connection count approaches the limit for the size. Compute sizes, their connection limits and prices: <https://supabase.com/docs/guides/platform/compute-and-disk> and <https://supabase.com/pricing>.
- **Disk:** the data stays in the low gigabytes for years. Turn on disk-usage email alerts (Settings → Billing / Usage) and check the size quarterly with `select pg_size_pretty(pg_database_size(current_database()));`.
- **Backups:** daily backups come with Pro; the **PITR** add-on (restore to any second in the window) is recommended once real payments are recorded. Retention per plan: <https://supabase.com/docs/guides/platform/backups>. Storage files are not in database backups (see [backup-recovery.md](backup-recovery.md)).
- **Auth emails:** at 5,000 members, invitations and resets need a real SMTP provider (§2). Send member invitations in batches (§10) to stay inside the provider's and Supabase's per-hour email limits (Authentication → Rate Limits).
- **Web hosting:** static files and headers only (no server functions on Vercel). Vercel Hobby is for non-commercial use; a business app belongs on **Vercel Pro** or another static host that can send the same headers. Plans and limits: <https://vercel.com/pricing>, <https://vercel.com/docs/limits>.
- **Edge Functions:** used for admin user management, notification dispatch (every 15 minutes) and webhooks: far below plan quotas at this size (<https://supabase.com/docs/guides/functions/limits>).

## 1. Supabase Auth

- [ ] Authentication → URL Configuration: **Site URL** = `https://YOUR_DOMAIN`; Redirect URLs include `https://YOUR_DOMAIN/reset-password`, `https://YOUR_DOMAIN/activate-account` (and the Vercel preview pattern only if previews are used against production — prefer not).
- [ ] Public sign-ups **disabled** (staff and members are invited by the admin).
- [ ] Email confirmations on; secure email change on; minimum password length 10 (current setting; keep ≥ 10).
- [ ] **Leaked-password protection** on (Auth password settings, "prevent use of leaked passwords": rejects passwords found in HaveIBeenPwned). Supabase offers it on the Pro plan and above: <https://supabase.com/docs/guides/auth/password-security>.
- [ ] JWT expiry 3600 s (default) with refresh-token rotation and reuse detection on. Sessions end by inactivity in the app (admin 15 min, staff/member 30 min) and when the account is suspended (the app re-checks and signs out with a message).
- [ ] Rate limits (Auth → Rate Limits): keep defaults; lower "emails per hour" is fine for 2k members.
- [ ] Optional: Password verification attempt hook → `public.hook_password_verification_attempt` (plan-dependent).
- [ ] Admin account protection: the app has no in-app MFA screen yet, so the owner/admin accounts use a unique 16+ character password from a password manager, and the email inbox that receives their password resets has 2-step verification on (the inbox is the real second factor for a reset). Turn on **MFA for the Supabase and Vercel dashboards, GitHub, Resend and the domain registrar** for every person with access: those accounts can read or change everything. In-app TOTP for admins (<https://supabase.com/docs/guides/auth/auth-mfa>) is a product decision for the owner.

## 2. Auth emails through Resend (custom SMTP)

**Launch blocker (not done on the live project yet).** Supabase's built-in mailer is limited to a few emails per hour and is for testing only. Invitations, password resets and activation links must go through your own SMTP. Supabase guide: <https://supabase.com/docs/guides/auth/auth-smtp>; Resend guide: <https://resend.com/docs/send-with-supabase-smtp>. The owner creates the Resend account and API key; the key is pasted only into the Supabase SMTP form, never into the repository or a `VITE_*` variable.

- [ ] Resend: add and verify the sending domain (e.g. `mail.YOUR_DOMAIN`): SPF, DKIM (CNAMEs) and a DMARC record (`v=DMARC1; p=quarantine; rua=mailto:dmarc@YOUR_DOMAIN`).
- [ ] Create a Resend API key limited to **sending** on that domain.
- [ ] Supabase → Authentication → Emails → SMTP Settings: host `smtp.resend.com`, port `465`, user `resend`, password = the API key, sender `no-reply@mail.YOUR_DOMAIN`, sender name "Rangade Gymnasium".
- [ ] Edit the Invite, Reset password, Magic link and Change email templates: gym name, plain language, no marketing; links use `{{ .ConfirmationURL }}`.
- [ ] Authentication → Rate Limits: after SMTP is on, raise "emails sent per hour" to what the Resend plan allows (Resend limits: <https://resend.com/docs/api-reference/rate-limit>), so a batch of invitations is not cut off.
- [ ] Send a test invite and a reset to two real inboxes (Gmail + Outlook); confirm they arrive in the inbox, not spam.
- [ ] The same Resend account may serve app notifications (`RESEND_*` Edge Function secrets) only after the messaging approval in deployment.md §4.

## 3. Database, backups and data safety

- [ ] Supabase Pro plan; region `ap-south-1` (Mumbai) for data residency in India.
- [ ] Daily backups confirmed in Database → Backups; **PITR** add-on enabled (recommended once real payments are recorded: restores to any second within the retention window).
- [ ] Monthly logical export (`pg_dump` via `supabase db dump`) to encrypted storage owned by the gym (not a personal laptop), plus a copy of the private Storage buckets (`member-photos`, `documents`) — Storage is not in database backups.
- [ ] Restore drill done once into a throwaway project (see backup-recovery.md) and the time it took recorded: RPO ____ RTO ____.
- [ ] Database password and service/secret keys only in the owner's password manager; rotate if anyone with access leaves.
- [ ] Network restrictions / SSL enforcement on (Database → Settings) if the plan allows; no direct DB access for staff.
- [ ] v2 SQL delta applied by the maintainer after review; `supabase/tests/run_sql_tests.sh` passes in CI.

## 4. Web hosting (Vercel)

- [ ] Project Root Directory = `apps/web`; production branch `main`; build command from `apps/web/vercel.json`.
- [ ] Environment variables (Production): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (or rely on `apps/web/.env.production`), `VITE_APP_ENV=production`, optional `VITE_SENTRY_DSN`. **No** secret keys in `VITE_*`.
- [ ] Custom domain added (`YOUR_DOMAIN` and `www` redirect), HTTPS certificate issued, HSTS active (`curl -sI https://YOUR_DOMAIN/login | grep -i strict`).
- [ ] `curl -sI https://YOUR_DOMAIN/login` shows `content-security-policy`, `x-frame-options: DENY`, `permissions-policy`; a deep link such as `/member/payments` returns 200.
- [ ] Open the site with the browser console open: no "Refused to …" CSP messages on the landing page, login, reset password and a signed-in dashboard.
- [ ] Preview deployments protected (Vercel Authentication) so unreleased builds are not public.
- [ ] Supabase Auth Site URL / redirect URLs updated to the custom domain.

## 5. Monitoring and alerting

- [ ] **Uptime:** a free external monitor (for example UptimeRobot or Better Stack) every 5 min on three checks, alerts to the owner's phone and email (details in [monitoring-and-incidents.md](monitoring-and-incidents.md#2-what-to-monitor)): the web app `https://YOUR_DOMAIN/` (200), Supabase Auth `…/auth/v1/health` (200 with the `apikey` header), and the database through the API with `POST …/rest/v1/rpc/public_site_profile` (200; exercises PostgREST and Postgres).
- [ ] **Errors:** Sentry project (free tier is enough), DSN in `VITE_SENTRY_DSN`, alert rule "new issue" → email. Data scrubbing on, IP storage off, 30-day retention. The app already strips user identity, query strings, breadcrumbs other than navigation, and numbers/emails/UTRs/tokens from messages.
- [ ] **Scheduled jobs:** a weekly look at `cron.job_run_details` (or the admin Notifications screen) for failed `rangade-*` jobs; dispatch failures appear in the notification outbox.
- [ ] **Supabase:** Reports → API/Database; set a usage/spend cap and billing alerts; enable email alerts for disk usage > 80%.
- [ ] **Security advisors:** Supabase → Advisors (security + performance) shows no errors after every SQL change.
- [ ] CI (`.github/workflows/ci.yml`) green on `main` before every deploy; branch protection requires the `web`, `sql` and `e2e` jobs. CI also blocks on high/critical advisories in runtime dependencies (`npm audit --omit=dev`) and builds Android and iOS (simulator, unsigned) on `main`. Dependabot (`.github/dependabot.yml`) opens grouped weekly update PRs: merge them only when CI is green.
- [ ] **Log retention:** Supabase keeps API, Postgres, Auth and Edge Function logs for a plan-dependent number of days (<https://supabase.com/docs/guides/telemetry/logs>); Vercel keeps runtime logs briefly. When investigating an incident, export what you need on the same day. Sentry: set retention to 30 days.

## 6. Data retention and privacy (DPDP Act 2023)

- [ ] Privacy notice version published in Settings and shown at registration; consent captured for messaging.
- [ ] Retention decided and written down by the owner in [privacy-and-compliance.md §5](privacy-and-compliance.md#5-retention-schedule-ownercalawyer-to-confirm-every-period) (suggested, to be confirmed by the owner/CA): financial records (invoices, payments, receipts) **8 years** (Income-tax/GST requirement); attendance 2 years; health declarations for the membership period + 1 year, then deleted on request or by review; notification logs 1 year; audit log 3 years; error reports 30 days (Sentry).
- [ ] Privacy requests (access, correction, erasure) handled through Admin → Privacy requests within 30 days; erasure anonymises members while keeping invoices required by law.
- [ ] Health data: only admins/authorised staff, never in messages, exports, error reports or WhatsApp texts.
- [ ] Staff leaving: deactivate their account the same day (sessions are revoked).

## 7. Payments, invoices and messaging (v2)

- [ ] UPI: owner enters the VPA and payee name in Settings; one ₹1 test order paid and verified end to end; staff trained that **only admin verification** confirms a payment (check the UTR in the bank/UPI app first).
- [ ] Invoice numbering prefix and FY sequence confirmed; legacy invoices imported (dry run first, then commit; undo is available per batch).
- [ ] WhatsApp: mode chosen (own number click-to-send by default); template copy reviewed; opt-out respected. Cloud API only after Meta business verification.
- [ ] GST stays off until the CA confirms registration details.

## 8. App stores

**Google Play**
- [ ] Play Console developer account (organisation account needs a D-U-N-S number); app created with package `com.rangadegymnasium.app`.
- [ ] Upload key created and backed up; `android/keystore.properties` filled locally (never committed); Play App Signing enabled.
- [ ] Release process for the GitHub APK (tag `vX.Y.Z` → `.github/workflows/release.yml`): [releasing.md](releasing.md). For Play: `npm version X.Y.Z --no-git-tag-version && npm run android:release` → upload `android/app/build/outputs/bundle/release/app-release.aab` to Internal testing, test on 2–3 real phones (low-end Android included), then Production with staged rollout (20% → 100%).
- [ ] Store listing: privacy policy URL, Data safety form (collects name, email, phone, health info, payment info; encrypted in transit; deletion on request; no data sold or shared for ads), content rating, target audience 18+, app access instructions with a demo reviewer account (a dedicated test member, not a real person).

**Apple App Store**
- [ ] Apple Developer Program (organisation), bundle id `com.rangadegymnasium.app`, signing in Xcode.
- [ ] `npm run ios:sync`, archive in Xcode, upload, TestFlight internal test, then submit.
- [ ] The app ships `ios/App/App/PrivacyInfo.xcprivacy` (no tracking; NSUserDefaults reason CA92.1 for `@capacitor/preferences`; collected data: name, email, phone, health, purchase history, user id, all linked to the user for app functionality). The owner confirms it matches reality before the first upload.
- [ ] App Privacy questionnaire matching the Play Data safety form and the privacy manifest; export compliance answered by `ITSAppUsesNonExemptEncryption=false`; reviewer demo account and notes ("accounts are created by the gym; use this demo member").
- [ ] Note: Apple may reject apps that are only a website wrapper; the native shell (secure storage, offline handling, haptics, share sheet) and member-only features should be described in the review notes.

## 9. Incident contacts

Fill in and keep a printed copy at the front desk.

| Role | Name | Phone | Email |
| --- | --- | --- | --- |
| Owner / super admin (decides, approves restores) | | | |
| Technical maintainer (first responder) | | | |
| Backup technical contact | | | |
| Supabase support | — | — | Dashboard → Support (Pro plan) |
| Vercel support | — | — | vercel.com/help |
| Resend support | — | — | support@resend.com |
| CA (GST / invoice questions) | | | |

Incident steps: see [monitoring-and-incidents.md](monitoring-and-incidents.md). Personal-data breach: notify the Data Protection Board and affected members as required by the DPDP Act; the owner decides, the maintainer prepares facts (what, when, whose data, what was done).

## 10. Go-live day

- [ ] Final CI run green; production deploy done; headers and CSP verified on the custom domain.
- [ ] Owner signs in on web and phone; creates one test member, records a payment, downloads the invoice PDF, shares it on WhatsApp, then voids/cleans up per the admin guide.
- [ ] Staff accounts invited and each staff member signs in once at the desk.
- [ ] Backups confirmed for the day; uptime monitor green; Sentry receiving (trigger a test from a staging build, not production data).
- [ ] Members invited in batches of ~200/day (keeps auth email volume and front-desk questions manageable).
