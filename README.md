<p align="center"><img src="apps/web/public/logo-192.webp" alt="Rangade Gymnasium logo" width="160" height="160"></p>

# Rangade Gymnasium

Role-based gym management for the gym owner (Admin), staff and members.

## Download

[![Download for Android (APK)](https://img.shields.io/badge/Download_for_Android-APK-F9C541?style=for-the-badge)](https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/latest/download/rangade-gymnasium.apk)
[![All releases](https://img.shields.io/badge/All-releases-555555?style=for-the-badge)](https://github.com/rangadegymnasium/Rangade-Gymnasium/releases)
[![Open web app](https://img.shields.io/badge/Open-web_app-1A1A1A?style=for-the-badge)](https://rangade-gymnasium.vercel.app)
[![iPhone / iPad: Add to Home Screen](https://img.shields.io/badge/iPhone_%2F_iPad-Add_to_Home_Screen-1A1A1A?style=for-the-badge)](#iphone-and-ipad)

### Scan to open

| Android — download the APK | iPhone / iPad — visit the website |
|---|---|
| [![Android app download QR code](docs/qrcodes/android-app-download.png)](https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/latest/download/rangade-gymnasium.apk) | [![iOS website QR code](docs/qrcodes/ios-website.png)](https://rangade-gymnasium.vercel.app) |
| Scan to download `rangade-gymnasium.apk` | Scan to open the web app in Safari |

| Platform | How to get it |
|---|---|
| **Android** (7.0+) | [Download the APK](https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/latest/download/rangade-gymnasium.apk) from the latest release. Google Play: coming soon. |
| **iPhone / iPad** | Install the web app: open [rangade-gymnasium.vercel.app](https://rangade-gymnasium.vercel.app) in **Safari → Share → Add to Home Screen**. App Store / TestFlight: coming soon (needs an Apple Developer account). |
| **Any browser** | [rangade-gymnasium.vercel.app](https://rangade-gymnasium.vercel.app) (installable as a PWA). |

### Installing the Android APK

1. Open the download link on the phone. When asked, allow your browser (or Files app) to **install unknown apps** (Settings → Apps → Special access → Install unknown apps).
2. If **Google Play Protect** says the app is unrecognised, tap **More details → Install anyway**. This appears because the app is not on Google Play yet.
3. Updates: download the newest APK and install it over the old one. A release marked **preview (debug-signed)** cannot update, or be updated by, another build: uninstall the old app first (sign in again afterwards; data stays on the server).

**Verify the download (optional).** Each release also has `rangade-gymnasium.apk.sha256`:

```sh
sha256sum -c rangade-gymnasium.apk.sha256           # Linux
shasum -a 256 -c rangade-gymnasium.apk.sha256       # macOS
```

On Windows compare the output of `certutil -hashfile rangade-gymnasium.apk SHA256` with the value in the `.sha256` file (also shown in the release notes).

### iPhone and iPad

Open the web app in **Safari**, tap **Share**, then **Add to Home Screen**. It opens full screen like an app. A native App Store / TestFlight build is coming once the gym's Apple Developer account is set up ([docs/releasing.md](docs/releasing.md)).

## Overview

- **Web app**: React 19 + TypeScript (strict) + Vite + Tailwind + TanStack Query, in `apps/web` (npm workspace `@rangade/web`), hosted on Vercel.
- **Backend**: Supabase — Auth, Postgres with Row Level Security, RPC functions, Edge Functions, private Storage, pg_cron.
- **Mobile**: the same web app packaged with Capacitor 8 (`android/` and `ios/` are committed). Android APKs are built by GitHub Actions on each version tag.
- **PWA**: installable web app for staff/members who do not use the native app.

The SOP, PRD, DSD and TSD PDFs in the repository root are the business and product references (SOP has priority).

## Capabilities

- Member registration with duplicate warning, privacy notice, separate consent choices, health declaration, plan and first payment.
- Membership plans and periods (freeze/extension/hold with reasons), manual payments, invoices/receipts with financial-year numbering, cancellation/adjustment and disputed/reversed payment flags, PDF download.
- Staff attendance (check-in/out, split-shift setting, late threshold, admin correction with reason and audit), staff tasks and operational member notes (no health/finance).
- Member self-service: own membership, payments, receipts, profile, communication preferences, health declaration, support and privacy requests.
- **UPI payments without a gateway**: a member (or the front desk) creates an order, the app shows a dynamic UPI QR for the exact amount, the payer enters the 12-digit UTR, and an admin with the verify permission checks it against the gym's UPI app/bank statement before the membership, invoice and receipt are created. Nothing counts as paid before verification.
- **Coupons**: percent or flat discounts with validity dates, minimum amount, maximum discount, total and per-member limits, plan restrictions and new/renewal scope. A coupon is redeemed only when a payment is verified; reversals free it.
- Reminder schedule (4/3-day, due, overdue, expiry, rejoining), idempotent outbox, opt-out enforcement, logs and retries. WhatsApp mode is a setting: **own WhatsApp** (default: staff open each queued message in the gym's own WhatsApp via `wa.me`, press Send, then mark it sent or skipped; eligibility is re-checked each time), WhatsApp Cloud API, or disabled. Email via Resend. Delivery webhooks for providers.
- **Invoice links**: share an invoice/receipt as a public link (`/i/:token`) that opens without signing in and shows only invoice fields, the member's name and ID. Tokens are random, stored hashed, expire after a configurable number of days and are rate limited.
- **Legacy data import**: CSV import of existing members, memberships, invoices and payments (templates, validation preview, duplicate checks, error report, batch undo), plus single-row "add existing" entry on the member page. Imported history uses no new FY invoice numbers, sends nothing to members, and past dates never trigger reminders.
- **Public landing page** at `/` with gym details, optional plan prices and app download buttons (store/APK links set in Admin → Settings → Website & apps). The native app and installed PWA go straight to sign-in.
- Reports and CSV/PDF exports, audit log, health-access log, login-failure audit, privacy request register.

No credentials are in this repository. Automatic provider messaging (Resend email, WhatsApp Cloud API) is **disabled** by default (`MESSAGING_MODE=disabled`); in the default own-WhatsApp mode a person sends every message. Policy values (prices, grace, reminder days, GST) are owner-configurable settings, not decisions made by the app.

## Vendored dependencies (offline install)

Every npm package the app needs (exact versions and hashes from `package-lock.json`) is kept in
`vendor/npm-cache/` (~150 MB), so the project still installs and builds if the npm registry, a package
or the internet is unavailable:

```sh
npm run install:offline        # npm ci --offline --cache ./vendor/npm-cache
```

After adding, removing or upgrading a dependency (including Dependabot updates), refresh the copy and
commit it with the lockfile:

```sh
npm install <package>          # or let Dependabot update package-lock.json
npm run vendor:npm             # rebuilds vendor/npm-cache from package-lock.json
git add package-lock.json vendor/npm-cache
```

Native binaries are kept for macOS (Apple Silicon and Intel) and Linux x64 (GitHub Actions, Vercel); add a
platform in `scripts/vendor-npm.mjs` if you build elsewhere. Not vendored: the Android Gradle/Maven and iOS
CocoaPods dependencies, Playwright's test browsers and the Supabase Edge Functions' `npm:@supabase/supabase-js`
import (bundled by Supabase at deploy). Those come from Google, Apple, Microsoft and Supabase at build time.

## Quick start (demo mode — no backend needed)

Requires Node.js 22+ and npm.

```sh
npm ci
VITE_DATA_MODE=demo npm run dev        # http://localhost:5173
```

Demo mode is **development only**: a seeded in-browser data adapter behind the same `AppApi` interface (`apps/web/src/lib/demo`). Data lives in the browser's localStorage; a yellow banner says so. It is stripped from production builds. If no Supabase URL/key is configured in development, demo mode is used automatically.

| Role | Email | Password |
|---|---|---|
| Admin (owner) | `admin@rangadegym.in` | `Admin@123` |
| Staff | `staff@rangadegym.in` | `Staff@123` |
| Member | `member@rangadegym.in` | `Member@123` |

To reset demo data, clear the site's localStorage (keys starting `rangade.demo`).

### Sign-in for members and staff

The gym owner (admin) signs in with email. **Members and staff sign in with their mobile number and a password the admin gives them** — there are no email invitations:

- **New member:** Members → Register → tick *Create a member app login* and set a password (or use *Generate*). Existing member: open the member → *More actions* → *Create member login*.
- **New staff:** Staff → Add staff → set the login password. The staff member's mobile number is their login ID.
- The password is shown once after saving — hand it over in person.
- **Members** can change their password in the app (Profile → Sign-in & password). **Staff cannot**; the admin resets it (Staff → *Reset password*). The admin can also reset a member's forgotten password from the member record.

## Connecting to Supabase

```sh
cp .env.example apps/web/.env.local     # then fill in the VITE_* values
npm run dev
```

Browser-visible variables (`apps/web/.env.local` or the web host's build environment):

| Variable | Purpose |
|---|---|
| `VITE_SUPABASE_URL` | Project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable key (`sb_publishable_…`). Safe in the browser only because every table/RPC is protected by RLS and server checks. |
| `VITE_DATA_MODE` | `supabase` (default) or `demo` (dev only) |
| `VITE_APP_NAME`, `VITE_APP_ENV` | Display/environment labels |
| `VITE_IDLE_TIMEOUT_ADMIN_MINUTES` | Admin inactivity auto-logout, default **15** |
| `VITE_IDLE_TIMEOUT_MOBILE_MINUTES` | Staff/member inactivity auto-logout, default **30** (a warning appears 60 s before) |
| `VITE_PUBLIC_APP_URL` | Public https address of the web app, used for invoice links shared on WhatsApp from the Android/iOS app when Settings → WhatsApp → “App address for links” is empty. Default **https://rangade-gymnasium.vercel.app** |

Never put a secret key, provider token or webhook secret in a `VITE_*` variable. Server-side values (`SUPABASE_*` secret key, `RESEND_*`, `WHATSAPP_*`, `MESSAGING_MODE`) belong in Supabase Edge Function secrets — see `.env.example`.

## Database: single master migration

The schema, RLS policies, RPCs, storage buckets/policies, cron jobs and default gym configuration are consolidated in **one file**:

```
supabase/migrations/20261203000000_rangade_master.sql
```

Apply it to a new project with `supabase link` then `supabase db push` (or run it in the SQL editor of an empty project). Supabase-only parts (storage schema, `pg_cron`, `pg_net`, Vault) are guarded, so the same file also applies to plain Postgres for tests. After applying, enable `pg_cron` if it was not already enabled and re-run the cron section; jobs run in UTC: status refresh 00:05 IST, reminder scheduling 09:30 IST, dispatch every 15 minutes. First-owner bootstrap and function deployment: [docs/deployment.md](docs/deployment.md).

SQL/RLS tests run on a disposable local Postgres (the script creates and drops its own database, never an existing one):

```sh
RANGADE_TEST_DB=rangade_test_$(date +%s) bash supabase/tests/run_sql_tests.sh
```

## Commands

```sh
npm run dev              # web dev server (5173)
npm run typecheck        # TypeScript check
npm test                 # unit tests (Vitest)
npm run build            # production web build (apps/web/dist) incl. PWA service worker + manifest
npm run preview          # serve the production build locally
npm run test:e2e         # Playwright E2E in demo mode (see below)
npm run assets:generate  # regenerate PWA, Android and iOS icons/splash from assets/
```

### End-to-end tests

```sh
npx playwright install chromium   # once
npm run test:e2e
```

`playwright.config.ts` starts two servers automatically: the demo dev server on port 5199 (`VITE_DATA_MODE=demo`) and a production build preview on port 4199 used only for the PWA manifest/service-worker check. Set `E2E_PWA=0` to skip the build-preview server and the PWA test. Tests use role/label locators so copy changes do not break them. Coverage mapping: [docs/acceptance-tests.md](docs/acceptance-tests.md).

## PWA

- Manifest (`/manifest.webmanifest`), icons and service worker (`/sw.js`) are generated by `vite-plugin-pwa` in production builds only (not in `npm run dev`).
- The service worker precaches only the static app shell (hashed JS/CSS, fonts, icons). It **never caches Supabase/API traffic** (`/rest/v1`, `/auth/v1`, `/functions/v1`, `/storage/v1`, `/realtime/v1` are network-only) and navigations fall back to `offline.html` when offline. `index.html` is not precached so new deploys are picked up.
- Updates use a prompt ("new version available"), not silent reload.
- The service worker is **not registered inside the Capacitor native shell**.
- Host behind HTTPS with SPA fallback to `index.html`; do not cache private API responses at the CDN.

## Android and iOS (Capacitor)

```sh
npm run build && npx cap sync           # build web assets and copy into android/ and ios/
npm run cap:android                     # build, sync android, open Android Studio
npm run cap:ios                         # build, sync ios, open Xcode (macOS)
npx cap run android                     # run on a connected device/emulator
npx cap run ios                         # run on a simulator/device
npm run version:native                  # copy package.json version into Android/iOS version numbers
npm run android:debug                   # debug APK (JDK 21)
npm run android:release                 # signed release .aab for Google Play
```

**Releases.** Pushing a tag `vX.Y.Z` (matching `package.json`) runs `.github/workflows/release.yml`, which builds the APK and publishes it to GitHub Releases as `rangade-gymnasium.apk` with a SHA-256 checksum. It is release-signed when the `RG_KEYSTORE_BASE64`, `RG_KEYSTORE_PASSWORD`, `RG_KEY_ALIAS` and `RG_KEY_PASSWORD` repository secrets exist, otherwise published as a preview (debug-signed) build. CI compiles the iOS app for the simulator (unsigned) on `main`; a signed iOS release needs an Apple Developer account and is done from Xcode. Steps, keystore creation/backup, Play Console and App Store: [docs/releasing.md](docs/releasing.md).

Never commit keystores or `android/keystore.properties`; Apple signing is set in Xcode. On native, the session is stored in secure storage, the hardware back button and safe areas are handled, and inactivity auto-logout applies. The app requests no location, camera, contacts or push permission. iOS release timing is an open owner decision (D-01).

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and push to `main`: typecheck, unit tests, production build with a bundle budget check, SQL/RLS tests on Postgres 17, Playwright e2e in demo mode, a blocking `npm audit --omit=dev --audit-level=high` on runtime dependencies, and (on `main`) an Android debug build uploaded as a workflow artifact plus an unsigned iOS simulator build. Dependabot (`.github/dependabot.yml`) opens grouped weekly npm and GitHub Actions update PRs. CI uses placeholder Supabase values and never touches the live project. `.github/workflows/release.yml` publishes APKs for version tags (see above).

## Documentation

| Document | For |
|---|---|
| [Admin quick-start](docs/admin-guide.md) | Owner/admin setup and daily routine |
| [Staff quick-start](docs/staff-quick-start.md) | Front-desk staff and trainers |
| [Member onboarding](docs/member-onboarding.md) | Desk checklist + member handout |
| [Acceptance tests](docs/acceptance-tests.md) | SOP 13 / PRD AT-01..11 / TSD 15.2 → automated and manual tests |
| [Privacy and compliance](docs/privacy-and-compliance.md) | DPDP requests, retention, breach (not legal advice) |
| [Monitoring and incidents](docs/monitoring-and-incidents.md) | Signals, alerts, incident response |
| [Deployment](docs/deployment.md) | Supabase, functions, secrets, hosting |
| [Releasing](docs/releasing.md) | Version bump, tagging, APK signing, Play Store, App Store |
| [Production readiness](docs/production-readiness.md) | Launch checklist |
| [Backup and recovery](docs/backup-recovery.md) | Backups and restore drill |
| [API](docs/api.md), [ERD](docs/erd.md) | Developers |

## Open owner decisions

Nothing below is decided by the app; each is a configurable setting or a launch gate. Record the decision and date before treating behaviour as fixed (PRD §12.3).

| ID | Decision | Current default in the app |
|---|---|---|
| D-01 | iOS in first release or later phase | iOS project committed; store release not scheduled (iPhone users use the web app) |
| D-02 | Plan names, prices, durations, discounts | Sample plans only in demo; production starts empty |
| D-03 | Freeze / extension / grace rules | Per-plan settings; must be approved |
| D-04 | Reminder days, overdue cadence, stop condition | 4-day, 3-day, due date, +3 overdue, expiry, +7 rejoining (+21 off) |
| D-05 | Channels per reminder; automatic receipt email | WhatsApp + email allowed per rule; member consent decides |
| D-06 | WhatsApp provider, business account, templates, opt-in/out wording, charges | Own-WhatsApp queue (manual send); Cloud API disabled |
| D-07 | Resend sender domain, from-name, reply-to | Disabled |
| D-08 | Partial payments, refunds, reversals, disputes | Partial payments allowed; reversal/cancellation need reason |
| D-09 | GST applicability, rate, invoice format, retention (CA) | **GST off**, no GSTIN shown |
| D-10 | Who may view health declarations; retention; privacy-request owner | Owner + staff with explicit health permission |
| D-11 | Shifts, late/half-day rules, weekly off, split shifts | Configurable in Settings |
| D-12 | English-only launch; support contact/escalation | English; strings kept ready for Marathi/Hindi |
| — | Data retention periods, privacy contact, vendor contracts | See [privacy doc](docs/privacy-and-compliance.md) |
| — | Hosting region, backup retention, RPO/RTO, support SLA | Not yet demonstrated on a hosted project |
