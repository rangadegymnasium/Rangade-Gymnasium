# API and authorization

## Request path

The React client uses the Supabase publishable key and user access token. Business actions go through Postgres RPCs, which validate role, gym scope and ownership. Direct table reads are limited to gym/profile/role/plan data; direct browser writes to business tables are revoked. Edge Functions use service credentials only for operations that require Auth Admin or provider APIs, and they check the caller before acting.

## RPC surface

| Area | Main operations |
| --- | --- |
| Session | `app_bootstrap`, `current_role_name`, `current_gym_id` |
| Members / health | `members_list` (filters incl. `plan_id`, `has_outstanding`), `members_duplicates`, `member_create` (stores `privacy_notice_version`, `consent_wording_version`, `duplicate_override_reason`), `member_get` (health stripped without `health_access`), `member_update`, `member_deactivate`, `member_merge`, `member_notes_list`, `member_note_add`, `member_note_archive`, `staff_member_summary`, `health_list` (owner-review flags for permitted users only), `health_declaration_submit`, `health_declaration_flag`, `health_declaration_mark_reviewed`, `health_access_log_list` |
| Privacy | `privacy_request_create`, `privacy_requests_list`, `privacy_request_resolve`, `member_portal_privacy_submit`, `member_portal_privacy_requests` |
| Plans / memberships | `plan_save`, `plan_deactivate`, `membership_create`, `membership_renew`, `membership_get`, `membership_list` (filters incl. `plan_id`, `end_date_from/to`), `memberships_for_member`, `membership_freeze`, `membership_extend`, `membership_set_hold`, `membership_status_refresh` |
| Payments / invoices | `payment_record` (rejects modes not in `settings.payment_modes`), `payment_reverse`, `payments_list` (+ `review_status`, filter-wide `totals`), `payment_flag_dispute`, `payment_dispute_resolve`, `payments_review_queue`, `invoice_finalize`, `invoice_get`, `invoice_payments`, `invoices_list` (+ `member_id`, filter-wide `totals`), `invoice_cancel`, `invoice_adjustment_create`, `invoice_adjustments_list` |
| Staff operations | `staff_list` (with role, permissions, health access), `staff_create`, `staff_update`, `staff_deactivate`, `user_role_update_permissions(user, perms, reason)`, `account_set_status`, `attendance_today`, `attendance_check_in`, `attendance_check_out`, `attendance_correct`, `attendance_corrections_list`, `attendance_record_create_manual`, `attendance_history`, `attendance_daily`, `attendance_monthly`, `attendance_my_summary`, `attendance_exceptions`, `attendance_settings_get`, `attendance_settings_save`, `task_list` (members see only their own requests), `task_create`, `task_update_status`, `task_reschedule`, `task_escalate` |
| Notifications | `notification_templates_list`, `notification_template_save`, `reminder_rules_list`, `reminder_rule_save`, `reminder_schedule`, `notifications_list` (+ `member_id`, `failure_kind`), `notification_paused_members`, `notification_attempts`, `notification_retry`, `notification_cancel`; service role only: `notification_dispatch_context` (returns `variables`, every TSD 10.4 placeholder formatted), `notification_claim_due`, `notification_complete`, `notification_webhook_update` |
| Security | `auth_login_failure_record` (anon, capped, email hashed), `security_events_list`; service role only: `auth_revoke_sessions`, `member_link_login`; Auth hook: `hook_password_verification_attempt` |
| Member portal | `member_portal_summary`, `member_portal_history`, `member_portal_payments`, `member_portal_invoices`, `member_portal_notifications`, `member_portal_update_profile`, `member_portal_update_preferences`, `member_portal_request_renewal`, `member_portal_support_request` |
| Reports / settings | `report_run` (incl. `refunds_adjustments`, `payment_disputes`), `report_export_log`, `settings_gym`, `settings_update` (GST only with `gst_ca_confirmed` and a valid GSTIN; validates `payment_modes`), `settings_audit` (+ `entity_type`, `entity_id`, action prefix), `integration_status` |

`supabase/migrations/20261203000000_rangade_master.sql` (the single migration) is the source of truth for function signatures and grants. Paginated RPCs return `{rows, total, page, page_size}` (plus `totals` for payments and invoices). Money uses integer paise; dates are interpreted in `Asia/Kolkata`; timestamps are UTC.

## Edge Functions

- `admin-user`: admin-only Auth workflows: `invite`, `activate`, `delete_unlinked`, `invite_member_login` (existing member, invitation goes to the stored email), `resend_invite`, `set_status` (suspend/deactivate/reactivate with Auth ban and session revoke), `revoke_sessions`.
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
