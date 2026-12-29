# Gym workout tracking: free-tier architecture

This design targets 1,000-2,000 users on Supabase free tier (500 MB database,
5 GB egress, 1 GB file storage, 50k MAU). It also documents the Neon
differences that matter. The strict $0 target is an operating budget, not a
platform guarantee: a user or workload that exceeds a provider limit incurs
charges or service interruption, so quota alerts and the hard limits below are
mandatory.

## Recommended platform

Use Supabase for the primary implementation because the repository already uses
Supabase Auth, Postgres, RLS, and the Supabase JS client. The repository adds:

- `supabase/migrations/20261229000000_workout_tracking_free_tier.sql`
- `apps/web/src/lib/workout-sync.ts`
- `.github/workflows/workout-backup.yml`

Neon can be used with the same logical schema and client contract, but requires
adjustments: use a pooled endpoint, serverless/Edge API calls rather than direct
browser-to-Neon connections, and a Neon-compatible RPC/API layer. Neon free-tier
compute is 100 CU-hours/month and scale-to-zero. Keep Neon writes batched and
show a retryable loading state for the first cold-start request.

## Database design

The schema deliberately avoids repeated exercise names, large JSONB documents,
images, videos, and application objects in Postgres.

- `exercise_catalog`: static `SMALLSERIAL` lookup. Exercise names and descriptions
  are never copied into workout rows.
- `workout_routine` / `workout_routine_item`: normalized routines.
- `workout_session`: one row per finished or in-progress session.
- `workout_set`: compact typed set data. `exercise_id` is `SMALLINT`, set/repetition
  counters are `SMALLINT`, weight is `REAL`, and notes are capped at 160 characters.
- `workout_monthly_summary`: aggregate after raw retention.

The most important indexes are:

- `(user_id, logged_at DESC, id DESC)` for cursor pagination.
- `(user_id, exercise_id, logged_at DESC)` for exercise history.
- `(user_id, finished_at DESC)` for recent sessions.
- `(session_id)` for set retrieval.

RLS uses `auth.uid()` and the leading `user_id` column. This keeps each policy
index-friendly. Static exercise rows are public read-only. The atomic
`sync_workout_session()` RPC accepts JSONB only as a transport envelope; typed
columns persist on the server. The client sends at most 100 set records.

## Client-side caching and batching

The local IndexedDB model has four stores:

1. `pending_workouts`: completed offline workout drafts awaiting upload.
2. `cache_exercises`: static exercise catalog, refreshed at most daily.
3. `cache_routines`: routines and routine items.
4. `cache_history`: the latest 50-100 raw set records.

The client:

1. Generates UUIDs for the workout and every set.
2. Adds sets to the current workout in memory and persists only the session draft
   at a low frequency (for example every 30 seconds and on app background).
3. Queues the full session locally when finished.
4. Flushes pending sessions once when the app reconnects or the user finishes
   a workout. No write occurs for every set.
5. Marks a session synced only after the RPC succeeds. UUID uniqueness makes
   retries idempotent.
6. Never polls, subscribes to Realtime, or sends a set write on a per-set timer.

`WorkoutSyncService.finishWorkout()` and `flush()` in
[workout-sync.ts](../apps/web/src/lib/workout-sync.ts) implement this pattern.
The Supabase transport should call:

```ts
await supabase.rpc("sync_workout_session", {
  p_client_id: workout.clientId,
  p_started_at: workout.startedAt,
  p_finished_at: workout.finishedAt,
  p_name: workout.name ?? null,
  p_sets: workout.sets,
});
```

For recent history, use explicit columns and a cursor:

```ts
const page = await supabase
  .from("workout_set")
  .select("id, exercise_id, weight, reps, logged_at, set_index, rpe")
  .order("logged_at", { ascending: false })
  .order("id", { ascending: false })
  .limit(50);
```

When `cursor` exists, add a composite predicate equivalent to:

```sql
logged_at < cursor.logged_at
or (logged_at = cursor.logged_at and id < cursor.id)
```

Never use `select("*")`. Keep the static exercise cache fresh for 24 hours;
cache routines and 50-100 recent history rows locally. Display cached data
immediately, then refresh on explicit navigation or reconnect.

## Storage and egress protection

- Do not store images, avatars, videos, or large notes. Use external CDN URLs or
  bundle lightweight SVG assets.
- Exercise descriptions and media are not required in workout rows.
- The static catalog is downloaded once per day, not on every page.
- History pages use 50-row cursor pages and selected columns only.
- The app reads recent history and the static catalog from cache when offline.

At 70% database usage, run `aggregate_and_prune_workout_logs(12)` in a
transactional maintenance window. It writes monthly summaries before deleting
raw sets older than 12 months. Adjust the retention period based on measured
usage, not a fixed assumption.

## Supabase operations

The backup workflow runs every three days and manually via `workflow_dispatch`.
It:

1. Pings the REST endpoint to create database activity.
2. Runs `pg_dump --format=custom --compress=9`.
3. Uploads a seven-day GitHub Actions artifact.

Required GitHub Actions secrets:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_DATABASE_URL`

The database URL must be a secret and must not be shipped to the client.

A GitHub cron can keep a currently active free-tier project responsive, but it
cannot guarantee that Supabase will never pause a project under platform
inactivity policy. It is therefore still necessary to monitor project state,
restore backups from GitHub artifacts, and accept that the free tier is not a
production SLA.

## Neon alternative

If Neon is selected instead:

- Route browser calls through an authenticated serverless API.
- Use Neon's pooled connection endpoint for every short-lived request.
- Batch the session and sets in one database transaction.
- Avoid direct browser database connections and long-lived pools.
- Let compute scale to zero between rush hours.
- Show a retryable "Waking database..." state for cold starts; do not loop rapidly.
- Keep the same cursor pagination and explicit-column rules.
- Monitor CU-hours and egress. The 100 CU-hour/month limit is easy to exceed
  with polling, per-set writes, or idle connection pools.

## 5-point "do not do this" checklist

1. **Do not write one set at a time or poll.** Per-set writes and polling multiply
   database compute, connections, and egress.
2. **Do not use `SELECT *`, unbounded history, or offset pagination.** They return
   large rows and perform expensive scans.
3. **Do not store exercise names/descriptions in every log, or images/videos in
   Postgres/Supabase Storage.** Redundant text and binary data consume the 500 MB
   database and 1 GB storage limits quickly.
4. **Do not use public, non-user-scoped RLS policies or force the client to send
   `user_id`.** RLS must use `auth.uid()` and indexed `user_id` predicates.
5. **Do not assume backup/keepalive automation makes the free tier production-safe.**
   Monitor database usage, egress, MAU, compute, and project pause state; alerts
   must trigger before 70% usage.
