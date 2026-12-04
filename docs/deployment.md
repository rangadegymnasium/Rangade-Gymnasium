# Deployment guide

## 1. Create and migrate the Supabase project

The whole database (extensions, types, tables, helpers, RPC functions, RLS policies and grants, private Storage buckets, pg_cron jobs, per-gym defaults and the first-owner bootstrap function) lives in **one file**:

`supabase/migrations/20261203000000_rangade_master.sql`

It is written for an **empty** project and is not re-runnable on a populated database (types and tables are created without `IF NOT EXISTS`). Back up and restore into a fresh project rather than re-running it.

1. Create a Supabase project in the intended region (Mumbai, `ap-south-1`, keeps data in India) and store the database password in the team secret manager.
2. **Before running the script**, enable these extensions under Database → Extensions: `pg_cron` and `pg_net`. (`pgcrypto` and Vault are enabled by default.) If you skip this, the script still succeeds; the cron section prints `pg_cron not installed` and you can re-run only section 8 later.
3. Apply the master file using **one** of these routes:

   **Route A: SQL Editor (no CLI needed)**
   1. Open Dashboard → SQL Editor → New query.
   2. Paste the full contents of `20261203000000_rangade_master.sql` and click **Run**. It runs as one transaction: either everything is created or nothing is.
   3. Expect two kinds of NOTICE only if an extension is missing (`storage schema not present`, `pg_cron not installed`). Any ERROR means nothing was applied; fix the cause and run again on the still-empty project.

   **Route B: Supabase CLI**
   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push            # applies the single master migration
   supabase migration list     # shows 20261203000000 as applied locally and remotely
   ```
   If the project previously received the old split migrations (`20260101000100` … `20261121001400`), do not push the master on top of them. Restore into a new empty project, or mark history explicitly with `supabase migration repair --status reverted <old versions>` and `supabase migration repair --status applied 20261203000000` only after confirming the remote schema already matches.

4. Check the result in SQL Editor:
   ```sql
   select count(*) from pg_proc where pronamespace = 'public'::regnamespace;   -- about 225 functions
   select jobname, schedule from cron.job order by jobname;                     -- 3 rangade-* jobs
   select id, public from storage.buckets where id in ('member-photos', 'documents');  -- both public = false
   ```
   Jobs run in UTC: status refresh 18:35 UTC (00:05 IST), reminder scheduling 04:00 UTC (09:30 IST), dispatch every 15 minutes.
5. Configure Auth: Site URL and redirect URLs for the production app, including `/reset-password` and `/activate-account`. Keep public sign-up **disabled**: the gym admin invites staff and member accounts.
6. Optional (Auth Hooks are plan-dependent): under Authentication → Hooks, set the **Password verification attempt** hook to the Postgres function `public.hook_password_verification_attempt`. Without it, failed sign-ins are still recorded by the app through `auth_login_failure_record` (capped and email-hashed).

## 2. Create the first gym owner

No gym row is created by the migration: the first owner bootstraps it with the gym's real details (no placeholder GSTIN or business data is invented).

1. Authentication → Users → **Add user** → create the owner with their real email and a strong password, and tick *Auto confirm*.
2. In SQL Editor, run (replace every value with the gym's real details):
   ```sql
   select public.bootstrap_first_owner(
     'owner@example.com',
     jsonb_build_object(
       'owner_name',    'Owner full name',
       'legal_name',    'Registered legal name',
       'display_name',  'Rangade Gymnasium',
       'address_line1', 'Street address',
       'address_line2', null,
       'city',          'City',
       'state',         'State',
       'postal_code',   '400001',
       'phone',         '+919800000000',
       'email',         'gym-contact@example.com',
       'invoice_prefix','RG'
     )
   );
   ```
   It returns the new gym id. It refuses to run once any admin exists and cannot be called through the API (it is revoked from `anon`, `authenticated` and `service_role`). The `gyms` insert trigger seeds the 7 default reminder rules and **inactive** message templates for the gym.
3. Sign in as the owner and complete Settings: contact details, payment modes, privacy notice version, reminder rules and template copy. GST stays off: the app only lets you enable it after the CA confirmation box is ticked and a valid 15-character GSTIN is entered.

## 2a. Storage

The script creates two **private** buckets, `member-photos` and `documents`. Object paths are `{gym_id}/{member_id}/{file}`; policies keep every object inside the caller's gym folder. Photos: admin and staff read, a member reads only their own folder, only admins upload/replace/delete. Documents (invoices, receipts, exports): admins read, a member reads only their own folder, only admins upload. Files are served through short-lived signed URLs, never public links.

## 2b. Scheduled jobs (pg_cron + pg_net + Vault)

Status refresh and reminder scheduling run entirely inside Postgres. Dispatch needs to call the `dispatch-notifications` Edge Function, so store its URL and the secret key in Vault (SQL Editor, once):

```sql
select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co/functions/v1/dispatch-notifications', 'rangade_dispatch_url');
select vault.create_secret('YOUR_SECRET_OR_SERVICE_ROLE_KEY', 'rangade_service_key');
```

Until both secrets exist the dispatch job returns without calling anything; it also skips the HTTP call when nothing is due. The cron wrappers are not executable by any API role. Rotate the key by updating the Vault secret (`vault.update_secret`).

## 3. Configure Edge Function secrets

Set the application and provider values from `.env.example` in Supabase Edge Function Secrets or a secured deployment environment. Supabase injects `SUPABASE_URL` and the new `SUPABASE_SECRET_KEYS` map into hosted functions; this project prefers the named `default` secret key and falls back to the legacy `SUPABASE_SERVICE_ROLE_KEY`. Do not try to add Supabase-reserved `SUPABASE_*` variables in Dashboard secrets. Never prefix server keys with `VITE_`.

Deploy the functions:

```sh
supabase functions deploy admin-user
supabase functions deploy dispatch-notifications
supabase functions deploy integration-status
supabase functions deploy verify-whatsapp-template
supabase functions deploy provider-webhook
```

Use the production `APP_PUBLIC_URL` for invitation and password recovery redirects. Set `APP_TIMEZONE=Asia/Kolkata`. Keep `MESSAGING_MODE=disabled`, `WHATSAPP_ENABLED=false` and `RESEND_ENABLED=false` until the owner signs off on copy, consent and recipient policies.

## 4. Configure messaging only after approval

### WhatsApp Cloud API

Create the Meta Business and WhatsApp Cloud API configuration, set a long-lived server-side access token, phone number ID, business account ID, app secret and a high-entropy webhook verify token. Register the callback URL:

`https://YOUR_PROJECT_REF.supabase.co/functions/v1/provider-webhook`

Use the verify token from Edge secrets and subscribe to message status updates. The callback validates Meta’s `X-Hub-Signature-256` HMAC before storing delivery events. Create and approve provider templates, add the exact provider template name and locale in Admin → Notifications, then use “Check provider approval”. Message sends use the configured Graph API version and approved template endpoint. [Meta’s WhatsApp overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/) documents the template send endpoint.

For a provider-approved test, set `MESSAGING_MODE=test`, enable the relevant provider and set test recipient phone/email variables. The dispatcher routes every test message to that fixed test recipient. Review delivery status before considering a move to live mode.

### Email with Resend

Verify the sending domain in Resend, configure `RESEND_FROM_EMAIL`, API key and webhook signing secret. Register:

`https://YOUR_PROJECT_REF.supabase.co/functions/v1/provider-webhook?provider=resend`

Subscribe to delivered, bounced and complained events. The endpoint verifies the raw request body and Svix signature before updating delivery state. Resend documents its webhook signing-secret verification and raw-body requirement in its [webhook API notes](https://resend.com/changelog/managing-webhooks-via-api).

### Scheduled reminder worker

pg_cron (section 2b) runs the scheduler at 09:30 IST and dispatch every 15 minutes; no external scheduler is needed. If pg_cron is unavailable, an external scheduler can POST `{"schedule": true}` to `dispatch-notifications` every 15 minutes with an `apikey: <Supabase secret key>` header; the handler runs the idempotent reminder scheduler only for that service-role call, then claims and dispatches due outbox rows. Keep the key in the scheduler's encrypted secret store, never in a URL, browser or repository. The Admin "Run scheduler" and "Dispatch due" actions use the signed-in admin session.

Template copy may use these variables, all filled server-side by `notification_dispatch_context` (TSD 10.4): `{{member_name}}`, `{{member_code}}`, `{{gym_name}}`, `{{gym_phone}}`, `{{gym_email}}`, `{{gym_address}}`, `{{plan_name}}`, `{{due_date}}`, `{{expiry_date}}`, `{{balance}}`, `{{amount_paid}}`, `{{payment_mode}}`, `{{invoice_no}}`, `{{invoice_total}}`, `{{receipt_no}}`, `{{invoice_link}}` (needs `settings.portal_url`), `{{renewal_contact}}` (`settings.renewal_contact`, else gym phone). An unknown placeholder blocks the send instead of delivering a gap.

## 5. Deploy the web app

Build with production public variables:

```sh
npm ci
npm run typecheck
npm test
npm run build
```

### Vercel (current host)

- **Root Directory = `apps/web`.** Vercel then reads `apps/web/vercel.json` (the effective config: `outputDirectory: "dist"`, SPA rewrite, security headers, cache headers). The repo-root `vercel.json` is kept equivalent for a project whose Root Directory is the repo root; change both together.
- The build script also copies `dist/index.html` to `dist/404.html` as a config-free SPA fallback for deep links.
- The SPA rewrite skips `/assets/`: a hashed chunk that no longer exists returns 404 instead of `index.html`. Otherwise an old open tab would receive HTML for a missing chunk with the one-year `immutable` cache header of `/assets/*`. Check after a deploy: `curl -sI https://YOUR_DOMAIN/assets/missing.js` → 404, `curl -sI https://YOUR_DOMAIN/member/payments` → 200. `apps/web/src/app/platform-config.test.ts` guards both `vercel.json` files (rewrite, cache and security headers, files identical).
- Public variables come from `apps/web/.env.production` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_ENV=production`). Variables with the same name set in Vercel → Settings → Environment Variables override the file. Optional: `VITE_SENTRY_DSN` (error reporting, see below), `VITE_IDLE_TIMEOUT_ADMIN_MINUTES`, `VITE_IDLE_TIMEOUT_MOBILE_MINUTES`. Never put a secret/service-role key in any `VITE_` variable: the app refuses to start if it detects one.
- If the Supabase variables are missing or still placeholders, the production app shows a "not set up yet" configuration page instead of a broken sign-in.

### Security headers

Both `vercel.json` files send: `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb disabled), `Cross-Origin-Opener-Policy: same-origin`.

The CSP allows only same-origin scripts (no `unsafe-eval`, no inline scripts; JSON-LD data blocks are not executed and are unaffected), inline styles (Radix/sonner), images from self/`data:`/`blob:`/Supabase Storage signed URLs, API calls to `https://*.supabase.co` + `wss://*.supabase.co` (Auth, PostgREST RPC, Edge Functions, Realtime) and the Sentry ingest hosts, and `blob:` for generated PDFs. If you add a third-party origin (analytics, maps embed, payment SDK), add it to the matching directive in **both** files and re-run the CSP check:

```sh
VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_x \
  npm exec --workspace @rangade/web -- vite build --outDir /tmp/rg-dist --emptyOutDir
# serve /tmp/rg-dist with the vercel.json headers and open the public routes with the browser console open:
# any "Refused to ..." message is a CSP violation.
```

After a deploy, check headers with `curl -sI https://YOUR_DOMAIN/login`.

### Error reporting (optional)

Set `VITE_SENTRY_DSN` (Vercel env var, then redeploy) to send crash reports to Sentry. Without it no SDK is downloaded and nothing leaves the browser. Reports never include the user, request bodies, query strings, console/network breadcrumbs or ids: messages are scrubbed of emails, phone numbers, UTRs, UPI IDs, tokens and numbers before sending. Use an EU/US Sentry project with data scrubbing on and 30-day retention.

### Stale deploys

Hashed JS chunks of an old build disappear on deploy. An open tab that then opens a new screen reloads itself once to pick up the new version; every open tab and installed PWA also polls `/version.json` (every 10 minutes and whenever it returns to the foreground) and, when the live build differs from its own, blocks the screen with **Update required → Update now** until it reloads (`app/update-gate.tsx`).

## 6. Build Capacitor apps

The checked-in `capacitor.config.ts` sets the app name and bundle ID. The root `package.json` `version` (X.Y.Z) is the single app version:

```sh
npm version patch --no-git-tag-version   # bump the version
npm run version:native                   # android/version.properties + iOS MARKETING_VERSION/CURRENT_PROJECT_VERSION
npm run android:debug                    # build web, sync, ./gradlew assembleDebug (JDK 21)
npm run android:release                  # build web, sync, ./gradlew bundleRelease (signed .aab for Play)
npm run ios:sync                         # then archive in Xcode
```

versionCode/CFBundleVersion = `X*1000000 + Y*1000 + Z`, so every store upload needs a version bump.

**Android signing.** Create an upload key once (`keytool -genkeypair -v -keystore rangade-upload.jks -alias rangade-upload -keyalg RSA -keysize 4096 -validity 10000`), keep the `.jks` and both passwords in the owner's password manager plus an offline backup, copy `android/keystore.properties.example` to `android/keystore.properties` and fill it in. Both files are gitignored. In CI use `RG_KEYSTORE_FILE`, `RG_KEYSTORE_PASSWORD`, `RG_KEY_ALIAS`, `RG_KEY_PASSWORD`. Without them release builds are produced unsigned. Enrol in Play App Signing so Google holds the app signing key. Release builds use R8 (`minifyEnabled`, `shrinkResources`) with Capacitor keep rules in `android/app/proguard-rules.pro`; smoke-test a release build on a real device (sign-in, PDF share, back button, offline banner) before each upload.

**iOS.** Set the team and signing in Xcode. The plugins in use (App, Haptics, Keyboard, Network, Preferences, SplashScreen, StatusBar, Secure Storage) need no privacy usage strings; `ITSAppUsesNonExemptEncryption=false` is set (HTTPS only, default App Transport Security, no exceptions). `ios/App/App/PrivacyInfo.xcprivacy` is the app's privacy manifest (required by App Store Connect): it declares no tracking, the NSUserDefaults required-reason API (CA92.1, used by `@capacitor/preferences`) and the data the app collects; Capacitor core ships its own manifest. Update it if a plugin that uses another required-reason API is added. CI builds the app for the simulator without signing on every push to `main` (`ios` job); locally: `npm run ios:sync`, then `cd ios/App && xcodebuild -project App.xcodeproj -scheme App -sdk iphonesimulator -configuration Debug build CODE_SIGNING_ALLOWED=NO`. If a future screen adds a photo/camera picker, add `NSCameraUsageDescription` and `NSPhotoLibraryUsageDescription` first. The app requests no location, camera, contacts or push permission.

## Release checklist

- Confirm business policies in [the admin guide](admin-guide.md) and configure plans, tax, consent and reminder templates.
- Confirm the Auth redirect URLs and first-owner sign-in.
- Run the SQL harness locally (`RANGADE_TEST_DB=rangade_test_$(date +%s) bash supabase/tests/run_sql_tests.sh`: applies the master file to a throwaway Postgres and runs `supabase/tests/rls_tests.sql`). It is not a substitute for testing on a staging Supabase project.
- Run web unit/E2E tests and validate Android/iOS builds (CI does all of these on `main`; the release APK flow is in [releasing.md](releasing.md)).
- Verify provider test messages, webhook events, duplicate suppression and retries using approved sandbox/test recipients.
- Enable live providers only after those checks and written business approval.
- Schedule encrypted backups and complete a restore drill before onboarding production data.
- Work through [production-readiness.md](production-readiness.md) before launch.
