import type { ActivityApi, ActivityDay, ActivityGoals, ActivityRange } from '@/types/activity';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));

function normaliseDay(day: ActivityDay): ActivityDay {
  return { ...day, steps: num(day.steps), water_ml: num(day.water_ml) };
}

function normaliseGoals(goals: ActivityGoals): ActivityGoals {
  return { step_goal: num(goals.step_goal), water_goal_ml: num(goals.water_goal_ml) };
}

/** Supabase implementation of api.activity (RPCs in master section 11.13). Own data only. */
export function createSupabaseActivityApi(rpc: Rpc): ActivityApi {
  return {
    async range(from, to) {
      const result = await rpc<ActivityRange>('activity_my_range', { p_from: from ?? null, p_to: to ?? null });
      return { ...result, goals: normaliseGoals(result.goals), days: (result.days ?? []).map(normaliseDay) };
    },
    logSteps: (days) => rpc<{ logged: number; ignored: number }>('activity_log_steps', { p_days: days }),
    addWater: async (ml, day) => normaliseDay(await rpc<ActivityDay>('activity_add_water', { p_day: day ?? null, p_ml: ml })),
    setGoals: async (goals) =>
      normaliseGoals(await rpc<ActivityGoals>('activity_set_goals', {
        p_step_goal: goals.step_goal ?? null,
        p_water_goal_ml: goals.water_goal_ml ?? null,
      })),
  };
}
