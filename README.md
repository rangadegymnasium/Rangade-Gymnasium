# Rangade Gymnasium

Role-based gym management for the gym owner, staff and members. The web app is built with React, TypeScript and Vite; Supabase provides Auth, Postgres, Row Level Security and Edge Functions; Capacitor packages the same app for Android and iOS.

## Current capabilities

- Member records, duplicate checks, membership plans and periods, manual payments, invoices, receipts and PDF/CSV reports.
- Member and staff portals, health declarations, staff attendance, tasks, audit history and consent preferences.
- Notification templates, configurable reminder rules, an idempotent outbox, provider dispatch and delivery webhooks.
- Supabase RPC authorization plus RLS; browser code uses only a publishable key.
- Capacitor lifecycle, network status, keyboard resizing, status bar and splash configuration.

This repository does not contain project credentials or approved provider accounts. Messaging is disabled by default. The app must be connected to a gym Supabase project and business policies confirmed before live use. The four supplied SOP, PRD, DSD and TSD PDFs remain the business and product references.

## Local development

Requirements: Node.js 22 or later and npm. From the repository root:

```sh
npm ci
cp .env.example apps/web/.env.local
npm run dev
```

Vite reads `apps/web/.env.local` by default. If no Supabase URL/key is supplied during development, the app uses a clearly labelled local demo with seeded sample data saved to browser storage. Demo data never ships in a production build. Set `VITE_DATA_MODE=demo` to select the demo explicitly.

For a connected backend, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `apps/web/.env.local`. Do not put a service role key, provider key or webhook secret in any browser variable.

## Supabase setup

Create an empty Supabase project, link the CLI, apply the migrations in `supabase/migrations/`, create the first owner account, and deploy the Edge Functions. See [deployment](docs/deployment.md) for the sequence and configuration. The SQL test harness requires a disposable local PostgreSQL database; it refuses to overwrite an existing database.

## Commands

```sh
npm run dev          # web development server
npm run typecheck    # TypeScript check
npm test             # unit tests
npm run build        # production web build
npm run test:e2e     # browser E2E tests (Playwright Chromium required)
npm run cap:sync     # build web assets and sync native projects
npm run cap:android  # sync and open Android Studio
npm run cap:ios      # sync and open Xcode
```

SQL migrations and RLS checks can be run against a local Postgres installation with:

```sh
RANGADE_TEST_DB=rangade_test_$(date +%s) bash supabase/tests/run_sql_tests.sh
```

The script creates a new temporary database and drops only the database it created. It will not drop a pre-existing database.

## Documentation

- [Deployment and first-owner setup](docs/deployment.md)
- [API and authorization](docs/api.md)
- [Database ERD](docs/erd.md)
- [Admin guide and pending policies](docs/admin-guide.md)
- [Backup and recovery](docs/backup-recovery.md)

## Business decisions still required

Confirm the approved plan list/prices, membership freeze and grace rules, refund/cancellation policy, reminder schedule and wording, member communication consent wording, approved WhatsApp sender/template set, Resend sender domain, GST treatment with the gym’s CA, attendance shifts/late policy, retention period and iOS launch timing. Until approved, plans, tax and notification rules remain owner-configurable and live messaging remains off.
