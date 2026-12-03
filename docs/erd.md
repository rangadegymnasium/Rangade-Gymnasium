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
```

### Model notes

- `gyms` is the tenant boundary. Business tables carry `gym_id`; exposed reads/writes are protected by RLS and security-definer RPC checks.
- `profiles` mirrors Supabase Auth identity; `user_roles` grants a single role and JSON permission set; `members`/`staff_profiles` link the person record to that identity.
- Membership and invoice snapshots preserve the agreed price/tax values for issued records. Payments are manually recorded; payment allocations update invoice balances.
- Health declarations are versioned; only the current version is active. Consent history is append-only in `consent_records`.
- Notification outbox rows are idempotent per cycle/category/channel/template version; each provider attempt is recorded separately. Provider webhook events are unique per provider/event ID.
- `document_counters` serializes member, invoice and receipt numbers by tenant and period.

Migration files define full columns, foreign keys, indexes and policies. Review those files before adding a relationship or changing retention behavior.
