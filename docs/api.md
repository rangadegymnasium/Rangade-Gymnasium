# API and authorization

## Request path

The React client uses the Supabase publishable key and user access token. Business actions go through Postgres RPCs, which validate role, gym scope and ownership. Direct table reads are limited to gym/profile/role/plan data; direct browser writes to business tables are revoked. Edge Functions use service credentials only for operations that require Auth Admin or provider APIs, and they check the caller before acting.

## RPC surface

| Area | Main operations |
| --- | --- |
| Session | `app_bootstrap`, `current_role_name`, `current_gym_id` |
| Members / health | `members_list`, `members_duplicates`, `member_create`, `member_get`, `member_update`, `member_deactivate`, `member_merge`, `health_list`, `health_declaration_submit` |
| Plans / memberships | `plan_save`, `plan_deactivate`, `membership_create`, `membership_renew`, `membership_get`, `membership_list`, `memberships_for_member`, `membership_freeze`, `membership_extend`, `membership_set_hold` |
| Payments / invoices | `payment_record`, `payment_reverse`, `payments_list`, `invoice_finalize`, `invoice_get`, `invoice_payments`, `invoices_list`, `invoice_cancel` |
| Staff operations | `staff_list`, `staff_create`, `staff_update`, `staff_deactivate`, `attendance_check_in`, `attendance_check_out`, `attendance_correct`, `attendance_history`, `attendance_daily`, `attendance_monthly`, `attendance_exceptions`, `task_list`, `task_create`, `task_update_status` |
| Notifications | `notification_templates_list`, `notification_template_save`, `reminder_rules_list`, `reminder_rule_save`, `reminder_schedule`, `notifications_list`, `notification_attempts`, `notification_retry`, `notification_cancel`, `notification_dispatch_context`, `notification_claim_due`, `notification_complete`, `notification_webhook_update` |
| Member portal | `member_portal_summary`, `member_portal_history`, `member_portal_payments`, `member_portal_invoices`, `member_portal_notifications`, `member_portal_update_profile`, `member_portal_update_preferences`, `member_portal_request_renewal`, `member_portal_support_request` |
| Reports / settings | `report_run`, `report_export_log`, `settings_gym`, `settings_update`, `settings_audit`, `integration_status` |

`supabase/migrations/` is the source of truth for function signatures and grants. Money uses integer paise; dates are interpreted in `Asia/Kolkata`; timestamps are UTC.

## Edge Functions

- `admin-user`: admin-only staff/member Auth invitations, linking and activation/deactivation workflows.
- `dispatch-notifications`: signed-in admin manual dispatch or service-role scheduled schedule-and-dispatch. Claims outbox rows, rechecks live eligibility and consent, invokes providers, and records attempts.
- `integration-status`: returns provider configuration flags and whether a signature-verified provider event has been received. It never returns API keys.
- `verify-whatsapp-template`: checks the provider template’s exact name/locale/status before recording approval.
- `provider-webhook`: validates Meta HMAC or Resend/Svix signature, deduplicates events and updates delivery state.

## Access rules

- Admins can manage records in their gym; service credentials do not reach the browser.
- Staff access is limited to assigned operational work. Health declarations require the explicit `health_access` permission; staff cannot read payment/invoice data.
- Members can read only records linked to their authenticated profile and cannot query another member’s data. Health declarations are available to the member and authorized admin/health staff only.
- Deactivating a member/staff login marks the profile inactive and removes its role mapping, so an already-issued token fails application authorization.
- Provider dispatch rechecks current membership/payment state, selected preferred channel, contact details, notification category consent, pause state and approved template immediately before sending.

## Idempotency, errors and audit

Reminder identity includes gym, member, membership cycle, category, channel and template version. Database uniqueness prevents duplicates. Retry only applies to failed messages within the attempt cap. Unknown provider outcomes are held as failed/ambiguous for human reconciliation to prevent a duplicate send. Critical financial, access and notification changes write audit events.

For HTTP/RPC failures, the Supabase client maps known application codes (`FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `DUPLICATE_MEMBER`, `CONFLICT`, `NOT_CONFIGURED`) to the UI. Provider secrets and raw sensitive payloads are not written to notification logs.
