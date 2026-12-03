# Database ERD

```mermaid
erDiagram
  GYMS ||--o{ PROFILES : contains
  PROFILES ||--o| USER_ROLES : assigned
  PROFILES ||--o| STAFF_PROFILES : links
  PROFILES ||--o| MEMBERS : links
  GYMS ||--o{ MEMBERS : owns
  GYMS ||--o{ MEMBERSHIP_PLANS : configures
  MEMBERS ||--o{ MEMBERSHIPS : holds
  MEMBERSHIP_PLANS ||--o{ MEMBERSHIPS : prices
  MEMBERSHIPS ||--o{ INVOICES : bills
  INVOICES ||--o{ INVOICE_LINES : contains
  INVOICES ||--o{ PAYMENTS : settles
  PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : allocates
  MEMBERS ||--o{ RECEIPTS : receives
  MEMBERS ||--o{ HEALTH_DECLARATIONS : declares
  MEMBERS ||--o| NOTIFICATION_PREFERENCES : chooses
  GYMS ||--o{ NOTIFICATION_TEMPLATES : configures
  GYMS ||--o{ REMINDER_RULES : schedules
  MEMBERS ||--o{ NOTIFICATION_OUTBOX : receives
  MEMBERSHIPS ||--o{ NOTIFICATION_OUTBOX : cycle
  NOTIFICATION_OUTBOX ||--o{ NOTIFICATION_ATTEMPTS : attempts
  STAFF_PROFILES ||--o{ ATTENDANCE_RECORDS : attends
  ATTENDANCE_RECORDS ||--o{ ATTENDANCE_CORRECTIONS : corrected
  MEMBERS ||--o{ TASKS : supports
  PROFILES ||--o{ AUDIT_LOGS : acts
  GYMS ||--o{ AUDIT_LOGS : scopes
  INVOICES ||--o{ INVOICE_ADJUSTMENTS : "credit/debit notes"
  HEALTH_DECLARATIONS ||--o| HEALTH_DECLARATION_REVIEWS : "owner review"
  MEMBERS ||--o{ HEALTH_ACCESS_LOG : "viewed by"
  MEMBERS ||--o{ MEMBER_NOTES : notes
  MEMBERS ||--o{ PRIVACY_REQUESTS : requests
  MEMBERS ||--o{ CONSENT_RECORDS : consents
  PROFILES ||--o{ AUTH_SECURITY_EVENTS : "sign-in and account events"
```

### Model notes

- `gyms` is the tenant boundary. Business tables carry `gym_id`; exposed reads/writes are protected by RLS and security-definer RPC checks.
- `profiles` mirrors Supabase Auth identity; `user_roles` grants a single role and JSON permission set; `members`/`staff_profiles` link the person record to that identity.
- Membership and invoice snapshots preserve the agreed price/tax values for issued records. Payments are manually recorded; payment allocations update invoice balances.
- Health declarations are versioned; only the current version is active. Consent history is append-only in `consent_records`.
- Notification outbox rows are idempotent per cycle/category/channel/template version; each provider attempt is recorded separately. Provider webhook events are unique per provider/event ID.
- `document_counters` serializes member, invoice, receipt, credit-note and debit-note numbers by tenant and period.
- `invoice_adjustments` is append-only (credit note, debit note, cancellation); invoice balances are recomputed by trigger from payments and adjustments, never edited directly.
- Payments carry a separate dispute state (`dispute_status`); flagging a dispute does not change the payment or membership until it is resolved.
- `attendance_records` allows several shifts per staff per day (`shift_no`), at most one open shift.
- `health_declaration_reviews` holds the owner-review flag for each declaration (the declaration itself stays immutable); `health_access_log` records each view by staff/admins.
- `consent_records` stores the consent wording version and the privacy notice version in force when consent was captured.
- `auth_security_events` stores hashed emails for failed sign-ins and account status / session events.

The master migration (`supabase/migrations/20261203000000_rangade_master.sql`) defines full columns, foreign keys, indexes and policies. Review those files before adding a relationship or changing retention behavior.
