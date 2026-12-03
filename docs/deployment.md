# Deployment guide

## 1. Create and migrate the Supabase project

1. Create a Supabase project in the intended region and store its database password in the team secret manager.
2. From the repository root, authenticate with the Supabase CLI, link the project, and apply the checked-in migrations with `supabase db push`.
3. Confirm the migrations applied in order. Every exposed application table enables RLS; the browser is granted only the limited reference reads and RPC functions in `20260101000900_rls.sql`.
4. Configure Auth Site URL and redirect URLs for the production app, including `/reset-password` and `/activate-account`. Keep public sign-up disabled: the gym admin invites staff and member accounts.

## 2. Create the first gym owner

Create and confirm the owner's Auth user using the Supabase Dashboard. Copy the Auth user UUID, then run the following in SQL Editor after replacing the marked values. This is a one-time bootstrap because no admin exists yet to invite the first admin.

```sql
do $$
declare
  owner_id uuid := 'REPLACE_WITH_AUTH_USER_UUID';
  gym_id uuid;
begin
  insert into public.gyms (
    legal_name, display_name, address_line1, city, state, postal_code,
    phone, email, timezone, currency, gst_enabled, gst_rate_bps
  ) values (
    'REPLACE WITH LEGAL GYM NAME', 'Rangade Gymnasium',
    'REPLACE WITH STREET ADDRESS', 'REPLACE WITH CITY',
    'REPLACE WITH STATE', 'REPLACE WITH POSTAL CODE',
    '+91REPLACE', 'REPLACE WITH GYM EMAIL', 'Asia/Kolkata', 'INR', false, 0
  ) returning id into gym_id;

  insert into public.profiles (id, gym_id, email, display_name, account_status)
  select owner_id, gym_id, email, 'Gym Owner', 'active'
  from auth.users where id = owner_id;

  insert into public.user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (owner_id, gym_id, 'admin', '{"health_access":true,"export_reports":true,"manage_payments":true,"reverse_payments":true,"manage_staff":true,"manage_settings":true,"manage_roles":true}', owner_id);
end $$;
```

The placeholder phone must be a valid Indian mobile number. Confirm the gym legal name, address, contact details and GST status before issuing invoices. Do not enable GST until the CA confirms the gym’s setup. Sign in once as the owner and finish Gym Settings.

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

Run an external scheduler every five minutes against `dispatch-notifications` with a JSON POST body `{}` and an `apikey: <Supabase secret key>` header. The handler checks that key explicitly; the Edge Function gateway JWT check is disabled for this endpoint, while admin requests are verified in the handler. When called with the secret key, the worker first runs the idempotent reminder scheduler, then claims and dispatches due outbox rows. Store the key in the scheduler’s encrypted secret store; never put it in a URL, browser, or repository. The Admin “Run scheduler” and “Dispatch due” actions use the signed-in admin session for manual operations.

## 5. Deploy the web app

Build with production public variables:

```sh
npm ci
npm run typecheck
npm test
npm run build
```

Deploy `apps/web/dist` to an HTTPS static host with SPA fallback to `index.html`. Set the frontend variables in the host build environment: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_NAME`, `VITE_APP_ENV=production`, and `VITE_DATA_MODE=supabase`. The publishable key is expected in the browser; table and function access still depends on RLS and server-side authorization.

## 6. Build Capacitor apps

The checked-in `capacitor.config.ts` sets the app name and bundle ID. After the web project is deployed/configured:

```sh
npm run cap:sync
npm run cap:android
npm run cap:ios
```

Use Android Studio/Xcode to set signing identities and build release artifacts. Validate the iOS build on the team’s Apple development environment; the business launch date remains a separate owner decision. The app requests no location, camera, contacts or push permission.

## Release checklist

- Confirm business policies in [the admin guide](admin-guide.md) and configure plans, tax, consent and reminder templates.
- Confirm the Auth redirect URLs and first-owner sign-in.
- Review RLS and SQL tests in the target environment; the local harness is not a substitute for Supabase integration testing.
- Run web unit/E2E tests and validate Android/iOS builds.
- Verify provider test messages, webhook events, duplicate suppression and retries using approved sandbox/test recipients.
- Enable live providers only after those checks and written business approval.
- Schedule encrypted backups and complete a restore drill before onboarding production data.
