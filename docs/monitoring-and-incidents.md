# Monitoring and incident response

Implements TSD §16.3 (logging and monitoring), DSD §12.1 (operational failure states) and SOP §12.1 incident handling. Provider/tool choices marked *[to confirm]* depend on the hosting plan the owner approves.

## 1. Ownership

| Item | Owner | Backup |
|---|---|---|
| Production Supabase project, secrets | *[developer/support vendor]* | Gym owner holds org-owner role |
| Web hosting and domain | *[to confirm]* | |
| Play Console / App Store accounts | Gym owner | Developer as invited user |
| Resend / WhatsApp provider accounts | Gym owner | Developer as invited user |
| Backups and restore drills | Support vendor | |
| Release approval | Gym owner | |

## 2. What to monitor

| Signal | Where to look | Alert when |
|---|---|---|
| Web app uptime | Uptime checker on `/` and `/manifest.webmanifest` *[tool to confirm]* | 2 consecutive failures |
| Supabase API/Auth | Supabase status + uptime check on `https://<ref>.supabase.co/auth/v1/health` | Down > 5 min |
| Scheduled jobs | `select * from cron.job_run_details order by start_time desc limit 20;` — jobs `rangade-status-refresh` (00:05 IST), `rangade-reminder-schedule` (09:30 IST), `rangade-dispatch-notifications` (every 15 min) | Failed run, or no successful run in 2× interval |
| Message delivery | Admin → Reminders → Log (failed/bounced counts), provider dashboards | Failed > 10% of a day's sends, any hard-bounce spike |
| Outbox backlog | Count of outbox items `pending` older than 1 hour | > 0 during sending hours |
| Database | Supabase reports: connections, slow queries, disk, backups | Disk > 80%, backup missing |
| Security | `auth_security_events` (failed logins), audit log (role changes, exports, reversals, health views), webhook signature failures in function logs | Repeated failures from one account, unexpected export or role change |
| Frontend errors | Browser error reporting *[tool to confirm; must redact PII]* | New error spike after release |

Logs must never contain tokens, passwords, OTPs, health content or full card/UPI details.

## 3. Daily / weekly checks (support)

- Daily: cron runs succeeded; outbox backlog empty; yesterday's backup present.
- Weekly: failed/bounced message review with admin; slow query review; dependency/security advisories.
- Monthly: access review with owner; restore drill quarterly (see [backup and recovery](backup-recovery.md)).

## 4. Known failure states and what users see

| Failure | Expected behaviour | Operator action |
|---|---|---|
| Sign-in/OTP provider down | Safe retry message; no account enumeration | Check Supabase Auth status |
| Payment save fails | Form data kept; button disabled during save; clear "not recorded" message | Check DB/API errors; never re-enter until confirmed |
| Reminder provider fails | Item stays in outbox with provider error; transient errors retried with limits | Fix contact/provider; retry from Reminders log |
| Ambiguous provider outcome | Marked for reconciliation, not blindly resent | Check provider dashboard before retry |
| PDF generation fails | Invoice data retained; retry offered | Retry; check function logs |
| Network loss during attendance | App states whether punch saved; duplicate active check-in blocked | Admin correction with reason if needed |

## 5. Incident response

Severity:

- **SEV-1** — data exposure/breach, app down for everyone, wrong money data at scale, messages sent to wrong people.
- **SEV-2** — one module broken (reminders, PDFs, attendance), degraded performance.
- **SEV-3** — cosmetic or single-user issue.

Steps:

1. **Identify** — who noticed, when, what is affected. Open an incident note (time-stamped).
2. **Contain** (SEV-1 within the hour):
   - Disable messaging: set `MESSAGING_MODE=disabled` and unschedule `rangade-dispatch-notifications` (`select cron.unschedule('rangade-dispatch-notifications');`).
   - Suspended/compromised user: deactivate in Admin (revokes sessions).
   - Leaked secret: rotate it in the provider and in Supabase secrets, redeploy functions. Rotating the publishable key is **not** a substitute.
   - Bad release: roll back the web bundle on the host; pause mobile rollout in Play Console.
3. **Investigate** — audit log, function logs, `auth_security_events`, provider logs.
4. **Recover** — forward-fix or restore (see [backup and recovery](backup-recovery.md)); after restore, review outbox before re-enabling the scheduler.
5. **Notify** — owner always; affected members/authorities per [privacy procedure §9](privacy-and-compliance.md#9-personal-data-breach).
6. **Document** — blameless post-incident note: timeline, cause, impact, fixes, follow-ups. Keep with incident records.

Escalation contacts: *[owner to fill in — support vendor phone/email, owner phone, response times per support agreement]*.
