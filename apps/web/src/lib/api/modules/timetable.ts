import type { TimetableApi, TimetableEntry, TimetableList } from '@/types/timetable';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** Supabase implementation of api.timetable (RPCs in master section 11.9). */
export function createSupabaseTimetableApi(rpc: Rpc): TimetableApi {
  return {
    async list(filters = {}) {
      const result = await rpc<TimetableList>('timetable_list', { p_filters: filters });
      return { entries: result?.entries ?? [], can_manage: Boolean(result?.can_manage) };
    },
    save: (input) => rpc<TimetableEntry>('timetable_save', { p_payload: input }),
    duplicate: (id, dayOfWeek) => rpc<TimetableEntry>('timetable_duplicate', { p_entry_id: id, p_day_of_week: dayOfWeek }),
    async remove(id) { await rpc('timetable_delete', { p_entry_id: id }); },
  };
}
