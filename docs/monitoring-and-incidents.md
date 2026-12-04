# Monitoring and incident response

Implements TSD §16.3 (logging and monitoring), DSD §12.1 (operational failure states) and SOP §12.1 incident handling. Sized for one gym with 2,000–5,000 members and about 20 staff. Names marked *[owner to fill in]* are decisions or contacts only the owner can supply.

## 1. Ownership

| Item | Owner | Backup |
|---|---|---|
| Production Supabase project, secrets | *[owner to fill in: maintainer]* | Gym owner holds org-owner role |
| Web hosting (Vercel) and domain | *[owner to fill in: maintainer]* | Gym owner holds the account |
| Uptime monitor and Sentry alerts | Maintainer | Gym owner receives the same alerts |
| Play Console / App Store accounts | Gym owner | Developer as invited user |
| Resend / WhatsApp provider accounts | Gym owner | Developer as invited user |
| Backups and restore drills | Support vendor | |
| Release approval | Gym owner | |

## 2. What to monitor

| Signal | Where to look | Alert when |
|---|---|---|
| Web app uptime | External uptime monitor (free tier of UptimeRobot, Better Stack or similar), every 5 min: `GET https://rangade-gymnasium.vercel.app/` expects 200 and the text `Rangade` | 2 consecutive failures |
| Supabase Auth | Same monitor: `GET https://quapwfsbeywznoyvuvqu.supabase.co/auth/v1/health` with header `apikey: <publishable key>`, expects 200 | 2 consecutive failures |
| Database through the API | Same monitor: `POST https://quapwfsbeywznoyvuvqu.supabase.co/rest/v1/rpc/public_site_profile` with headers `apikey: <publishable key>`, `Content-Type: application/json`, body `{}`, expects 200. This is the public landing-page RPC (no private data; rate limited to 60 calls/min per client, so keep the interval ≥ 1 min) | 2 consecutive failures |
| Provider status | <https://status.supabase.com>, <https://www.vercel-status.com>, Resend status page: subscribe by email | Any incident in the Mumbai region / our services |
| Scheduled jobs | `select * from cron.job_run_details order by start_time desc limit 20;` — jobs `rangade-status-refresh` (00:05 IST), `rangade-reminder-schedule` (09:30 IST), `rangade-dispatch-notifications` (every 15 min) | Failed run, or no successful run in 2× interval |
| Message delivery | Admin → Reminders → Log (failed/bounced counts), provider dashboards | Failed > 10% of a day's sends, any hard-bounce spike |
| Outbox backlog | Count of outbox items `pending` older than 1 hour | > 0 during sending hours |
| Database | Supabase reports: connections, slow queries, disk, backups | Disk > 80%, backup missing |
| Security | `auth_security_events` (failed logins), audit log (role changes, exports, reversals, health views), webhook signature failures in function logs | Repeated failures from one account, unexpected export or role change |
| Frontend errors | Sentry (optional, `VITE_SENTRY_DSN`); the app scrubs user identity, ids, numbers, emails, UPI IDs and tokens before sending | New issue, or a spike after a release |
| Dependencies | CI `npm audit --omit=dev --audit-level=high`; Dependabot PRs every Monday | CI red, or a Dependabot security PR |

Logs must never contain tokens, passwords, OTPs, health content or full card/UPI details.

The publishable key in the uptime checks is public by design (it ships in the web app); never put the secret/service-role key into a monitoring tool.

### Log retention

| Source | Retention | Notes |
|---|---|---|
| Supabase logs (API, Postgres, Auth, Edge Functions) | Plan-dependent, days not months: <https://supabase.com/docs/guides/telemetry/logs> | Export what an incident needs on the same day |
| App audit log, `auth_security_events`, notification outbox | In the database, kept per the retention schedule ([privacy-and-compliance.md](privacy-and-compliance.md) §5) | Backed up with the database |
| `cron.job_run_details` | Grows forever unless cleaned | Monthly: `delete from cron.job_run_details where end_time < now() - interval '30 days';` |
| Sentry | Set to 30 days | Scrubbed events only |
| Vercel | Build logs per deployment; runtime logs briefly | Static site: little to log |

## 3. Daily / weekly checks (support)

- Daily: uptime monitor green; cron runs succeeded; outbox backlog empty; yesterday's backup present.
- Weekly: failed/bounced message review with admin; Supabase Reports (CPU, memory, connections, slow queries: Query Performance); Security and Performance Advisors; merge green Dependabot PRs.
- Monthly: access review with owner (staff who left are deactivated); logical export + Storage copy ([backup and recovery](backup-recovery.md) §2); clean `cron.job_run_details`; database size.
- Quarterly: restore drill ([backup and recovery](backup-recovery.md) §3).

Capacity signals (act before users notice): CPU or memory regularly above ~70% during the morning/evening rush, connections near the compute size's limit, or disk above 80% → move up one compute size or grow the disk (<https://supabase.com/docs/guides/platform/compute-and-disk>). A slow screen with normal CPU usually means a missing index or an unbounded query: check Query Performance and raise it with the maintainer.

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
   - Bad web release: Vercel → Deployments → previous production deployment → **Instant Rollback** (no rebuild). Open tabs pick up the rolled-back version on their next navigation; open tabs and installed PWAs are forced to reload by the **Update required** screen (`/version.json` changes with every deploy).
   - Bad Android release: pause the staged rollout in Play Console; for the GitHub APK, mark the bad release as pre-release and point "latest" at the previous one (Releases → Edit), then fix forward with a new version (versionCode must increase; see [releasing.md](releasing.md)).
   - Bad database change: forward-fix with a reviewed SQL delta; restore only with owner approval ([backup and recovery](backup-recovery.md) §4).
   - Email abuse or a runaway invitation batch: Supabase → Authentication → Rate Limits lowers email sending at once.
3. **Investigate** — audit log, function logs, `auth_security_events`, provider logs.
4. **Recover** — forward-fix or restore (see [backup and recovery](backup-recovery.md)); after restore, review outbox before re-enabling the scheduler.
5. **Notify** — owner always; affected members/authorities per [privacy procedure §9](privacy-and-compliance.md#9-personal-data-breach).
6. **Document** — blameless post-incident note: timeline, cause, impact, fixes, follow-ups. Keep with incident records.

Escalation contacts: *[owner to fill in — support vendor phone/email, owner phone, response times per support agreement]*.
