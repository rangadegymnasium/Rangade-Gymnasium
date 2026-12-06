import { normaliseGoal } from '@/lib/goals';
import type { GoalNotification, GoalsApi, MemberGoal, MemberGoalsView } from '@/types/goals';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** Supabase implementation of api.goals (RPCs in master section 11.11). */
export function createSupabaseGoalsApi(rpc: Rpc): GoalsApi {
  const one = async (name: string, args: Record<string, unknown>) => normaliseGoal(await rpc<MemberGoal>(name, args));
  return {
    mine: async () => ((await rpc<MemberGoal[]>('goal_my_list')) ?? []).map(normaliseGoal),
    save: (id, input) => one('goal_save', { p_goal_id: id, p_payload: input }),
    setStatus: (id, status) => one('goal_set_status', { p_goal_id: id, p_status: status }),
    async remove(id) {
      await rpc('goal_delete', { p_goal_id: id });
    },
    saveCheckin: (goalId, input) => one('goal_checkin_save', { p_goal_id: goalId, p_payload: input }),
    removeCheckin: (checkinId) => one('goal_checkin_delete', { p_checkin_id: checkinId }),
    notifications: async () => (await rpc<GoalNotification[]>('goal_notifications_my')) ?? [],
    async forMember(memberId) {
      const view = await rpc<MemberGoalsView>('goal_list_for_member', { p_member_id: memberId });
      return { ...view, goals: (view.goals ?? []).map(normaliseGoal), hidden_count: Number(view.hidden_count ?? 0) };
    },
  };
}
