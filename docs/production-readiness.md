# Production readiness and launch checklist

Scope: one gym, about 2,000 members, a handful of staff, one owner (super admin). Supabase project `quapwfsbeywznoyvuvqu` (Mumbai), web on Vercel, Android/iOS via Capacitor. Tick every box before inviting members; keep this file updated as the record of what was done and by whom.

Related: [deployment.md](deployment.md), [backup-recovery.md](backup-recovery.md), [monitoring-and-incidents.md](monitoring-and-incidents.md), [privacy-and-compliance.md](privacy-and-compliance.md).

## Sizing (why the defaults are enough)

- 2,000 members × ~1 check-in a day ≈ 60k attendance rows a month; invoices/payments a few thousand a year. The database stays well under 1 GB for years: Supabase **Pro** (8 GB disk, daily backups, PITR add-on available) is ample. The Free plan pauses inactive projects and has no backups — do not run production on it.
- Peak load is the morning/evening rush (tens of requests per second at most). No read replicas, no connection pooler tuning needed beyond the default Supavisor.
- Vercel Hobby is for non-commercial use; a business app belongs on **Vercel Pro** (or another static host with the same headers).

## 1. Supabase Auth

- [ ] Authentication → URL Configuration: **Site URL** = `https://YOUR_DOMAIN`; Redirect URLs include `https://YOUR_DOMAIN/reset-password`, `https://YOUR_DOMAIN/activate-account` (and the Vercel preview pattern only if previews are used against production — prefer not).
- [ ] Public sign-ups **disabled** (staff and members are invited by the admin).
- [ ] Email confirmations on; secure email change on; minimum password length ≥ 8 with the leaked-password check (HIBP) enabled if the plan includes it.
- [ ] JWT expiry 3600 s (default) with refresh-token rotation and reuse detection on. Sessions end by inactivity in the app (admin 15 min, staff/member 30 min) and when the account is suspended (the app re-checks and signs out with a message).
- [ ] Rate limits (Auth → Rate Limits): keep defaults; lower "emails per hour" is fine for 2k members.
- [ ] Optional: Password verification attempt hook → `public.hook_password_verification_attempt` (plan-dependent).
- [ ] MFA (TOTP) for the owner account if offered in the UI; at minimum, a unique 16+ character password in a password manager.

## 2. Auth emails through Resend (custom SMTP)

Supabase's built-in mailer is limited to a few emails per hour and is for testing only. Invitations, password resets and activation links must go through your own SMTP.

- [ ] Resend: add and verify the sending domain (e.g. `mail.YOUR_DOMAIN`): SPF, DKIM (CNAMEs) and a DMARC record (`v=DMARC1; p=quarantine; rua=mailto:dmarc@YOUR_DOMAIN`).
- [ ] Create a Resend API key limited to **sending** on that domain.
- [ ] Supabase → Authentication → Emails → SMTP Settings: host `smtp.resend.com`, port `465`, user `resend`, password = the API key, sender `no-reply@mail.YOUR_DOMAIN`, sender name "Rangade Gymnasium".
- [ ] Edit the Invite, Reset password, Magic link and Change email templates: gym name, plain language, no marketing; links use `{{ .ConfirmationURL }}`.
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

- [ ] **Uptime:** a free external monitor (UptimeRobot / Better Stack) every 5 min on `https://YOUR_DOMAIN/login` (expect 200) and on `https://quapwfsbeywznoyvuvqu.supabase.co/auth/v1/health` (expect 200 with the `apikey` header = publishable key). Alerts to the owner's phone + email.
- [ ] **Errors:** Sentry project (free tier is enough), DSN in `VITE_SENTRY_DSN`, alert rule "new issue" → email. Data scrubbing on, IP storage off, 30-day retention. The app already strips user identity, query strings, breadcrumbs other than navigation, and numbers/emails/UTRs/tokens from messages.
- [ ] **Scheduled jobs:** a weekly look at `cron.job_run_details` (or the admin Notifications screen) for failed `rangade-*` jobs; dispatch failures appear in the notification outbox.
- [ ] **Supabase:** Reports → API/Database; set a usage/spend cap and billing alerts; enable email alerts for disk usage > 80%.
- [ ] **Security advisors:** Supabase → Advisors (security + performance) shows no errors after every SQL change.
- [ ] CI (`.github/workflows/ci.yml`) green on `main` before every deploy; branch protection requires it.

## 6. Data retention and privacy (DPDP Act 2023)

- [ ] Privacy notice version published in Settings and shown at registration; consent captured for messaging.
- [ ] Retention decided and written down by the owner (suggested): financial records (invoices, payments, receipts) **8 years** (Income-tax/GST requirement); attendance 2 years; health declarations for the membership period + 1 year, then deleted on request or by review; notification logs 1 year; audit log 3 years; error reports 30 days (Sentry).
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
- [ ] `npm version X.Y.Z --no-git-tag-version && npm run android:release` → upload `android/app/build/outputs/bundle/release/app-release.aab` to Internal testing, test on 2–3 real phones (low-end Android included), then Production with staged rollout (20% → 100%).
- [ ] Store listing: privacy policy URL, Data safety form (collects name, email, phone, health info, payment info; encrypted in transit; deletion on request; no data sold or shared for ads), content rating, target audience 18+, app access instructions with a demo reviewer account (a dedicated test member, not a real person).

**Apple App Store**
- [ ] Apple Developer Program (organisation), bundle id `com.rangadegymnasium.app`, signing in Xcode.
- [ ] `npm run ios:sync`, archive in Xcode, upload, TestFlight internal test, then submit.
- [ ] App Privacy questionnaire matching the Play Data safety form; export compliance answered by `ITSAppUsesNonExemptEncryption=false`; reviewer demo account and notes ("accounts are created by the gym; use this demo member").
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
