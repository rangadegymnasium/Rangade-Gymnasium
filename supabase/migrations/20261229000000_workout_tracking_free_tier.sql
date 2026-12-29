-- Offline-first workout tracking for the Supabase free tier.
-- Static exercise metadata is normalized; workout payloads are compact and
-- uploaded atomically through sync_workout_session().

create table if not exists public.exercise_catalog (
  id smallserial primary key,
  slug varchar(32) not null unique,
  name varchar(80) not null,
  muscle_group smallint not null,
  is_active boolean not null default true
);

create table if not exists public.workout_routine (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id uuid not null,
  name varchar(80) not null,
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create table if not exists public.workout_routine_item (
  id bigserial primary key,
  routine_id bigint not null references public.workout_routine(id) on delete cascade,
  exercise_id smallint not null references public.exercise_catalog(id),
  position smallint not null,
  target_sets smallint not null check (target_sets between 1 and 20),
  target_reps smallint not null check (target_reps between 1 and 500),
  target_weight real not null default 0 check (target_weight >= 0),
  unique (routine_id, position)
);

create table if not exists public.workout_session (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id uuid not null,
  name varchar(80),
  started_at timestamptz not null,
  finished_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (user_id, client_id),
  check (finished_at >= started_at)
);

create table if not exists public.workout_set (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id bigint not null references public.workout_session(id) on delete cascade,
  client_id uuid not null,
  exercise_id smallint not null references public.exercise_catalog(id),
  logged_at timestamptz not null,
  set_index smallint not null check (set_index between 1 and 100),
  weight real not null check (weight >= 0),
  reps smallint not null check (reps between 0 and 500),
  duration_seconds integer check (duration_seconds is null or duration_seconds between 0 and 86400),
  rpe smallint check (rpe is null or rpe between 1 and 10),
  note varchar(160),
  unique (user_id, client_id)
);

create table if not exists public.workout_monthly_summary (
  user_id uuid not null references auth.users(id) on delete cascade,
  exercise_id smallint not null references public.exercise_catalog(id),
  month_start date not null,
  session_count integer not null,
  set_count integer not null,
  total_volume real not null,
  best_weight real not null,
  best_reps smallint not null,
  primary key (user_id, exercise_id, month_start)
);

create index if not exists workout_routine_user_updated_idx
  on public.workout_routine (user_id, updated_at desc);
create index if not exists workout_routine_item_routine_position_idx
  on public.workout_routine_item (routine_id, position);
create index if not exists workout_session_user_finished_idx
  on public.workout_session (user_id, finished_at desc);
create index if not exists workout_set_user_logged_idx
  on public.workout_set (user_id, logged_at desc, id desc);
create index if not exists workout_set_session_idx
  on public.workout_set (session_id);
create index if not exists workout_set_user_exercise_logged_idx
  on public.workout_set (user_id, exercise_id, logged_at desc);
create index if not exists workout_monthly_summary_user_month_idx
  on public.workout_monthly_summary (user_id, month_start desc);

alter table public.exercise_catalog enable row level security;
alter table public.workout_routine enable row level security;
alter table public.workout_routine_item enable row level security;
alter table public.workout_session enable row level security;
alter table public.workout_set enable row level security;
alter table public.workout_monthly_summary enable row level security;

create policy "exercise catalog is readable"
  on public.exercise_catalog for select
  using (is_active);

create policy "users manage own routines"
  on public.workout_routine for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "users manage own routine items"
  on public.workout_routine_item for all
  using (
    exists (
      select 1
      from public.workout_routine r
      where r.id = routine_id
        and r.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.workout_routine r
      where r.id = routine_id
        and r.user_id = (select auth.uid())
    )
  );

create policy "users manage own workout sessions"
  on public.workout_session for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "users manage own workout sets"
  on public.workout_set for all
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.workout_session s
      where s.id = session_id
        and s.user_id = (select auth.uid())
    )
  );

create policy "users read own workout summaries"
  on public.workout_monthly_summary for select
  using ((select auth.uid()) = user_id);

create policy "users manage own workout summaries"
  on public.workout_monthly_summary for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select on public.exercise_catalog to anon, authenticated;
grant all on public.workout_routine to authenticated;
grant all on public.workout_routine_item to authenticated;
grant all on public.workout_session to authenticated;
grant all on public.workout_set to authenticated;
grant all on public.workout_monthly_summary to authenticated;
grant usage, select on sequence public.workout_routine_id_seq to authenticated;
grant usage, select on sequence public.workout_routine_item_id_seq to authenticated;
grant usage, select on sequence public.workout_session_id_seq to authenticated;
grant usage, select on sequence public.workout_set_id_seq to authenticated;

-- Atomic, idempotent batch upload. The JSONB payload is request-only; raw sets
-- are stored in compact typed columns.
create or replace function public.sync_workout_session(
  p_client_id uuid,
  p_started_at timestamptz,
  p_finished_at timestamptz,
  p_name varchar(80),
  p_sets jsonb
) returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_session_id bigint;
  v_set_count integer := coalesce(jsonb_array_length(p_sets), 0);
begin
  if v_user_id is null then
    raise exception 'authentication required';
  end if;
  if v_set_count > 100 then
    raise exception 'a workout batch may contain at most 100 sets';
  end if;

  insert into public.workout_session (
    user_id, client_id, name, started_at, finished_at
  ) values (
    v_user_id, p_client_id, p_name, p_started_at, p_finished_at
  )
  on conflict (user_id, client_id) do update
  set name = excluded.name,
      started_at = excluded.started_at,
      finished_at = excluded.finished_at
  returning id into v_session_id;

  insert into public.workout_set (
    user_id, session_id, client_id, exercise_id, logged_at, set_index,
    weight, reps, duration_seconds, rpe, note
  )
  select
    v_user_id,
    v_session_id,
    s.client_id,
    s.exercise_id,
    s.logged_at,
    s.set_index,
    s.weight,
    s.reps,
    s.duration_seconds,
    s.rpe,
    s.note
  from jsonb_to_recordset(coalesce(p_sets, '[]'::jsonb)) as s(
    client_id uuid,
    exercise_id smallint,
    logged_at timestamptz,
    set_index smallint,
    weight real,
    reps smallint,
    duration_seconds integer,
    rpe smallint,
    note varchar(160)
  )
  on conflict (user_id, client_id) do nothing;

  return v_session_id;
end;
$$;

revoke all on function public.sync_workout_session(uuid, timestamptz, timestamptz, varchar, jsonb)
  from public;
grant execute on function public.sync_workout_session(uuid, timestamptz, timestamptz, varchar, jsonb)
  to authenticated;

-- Aggregate before deleting raw rows. Run manually or from GitHub Actions
-- when the database approaches 70% of the 500 MB free-tier limit.
create or replace function public.aggregate_and_prune_workout_logs(
  p_months_to_keep integer default 12
) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_deleted integer;
  v_cutoff timestamptz := now() - make_interval(months => p_months_to_keep);
begin
  insert into public.workout_monthly_summary (
    user_id, exercise_id, month_start, session_count, set_count,
    total_volume, best_weight, best_reps
  )
  select
    s.user_id,
    s.exercise_id,
    date_trunc('month', s.logged_at)::date,
    count(distinct s.session_id)::integer,
    count(*)::integer,
    coalesce(sum(s.weight * s.reps), 0)::real,
    max(s.weight)::real,
    max(s.reps)::smallint
  from public.workout_set s
  where s.logged_at < v_cutoff
  group by s.user_id, s.exercise_id, date_trunc('month', s.logged_at)
  on conflict (user_id, exercise_id, month_start) do update
  set session_count = excluded.session_count,
      set_count = excluded.set_count,
      total_volume = excluded.total_volume,
      best_weight = excluded.best_weight,
      best_reps = excluded.best_reps;

  delete from public.workout_set
  where logged_at < v_cutoff;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
