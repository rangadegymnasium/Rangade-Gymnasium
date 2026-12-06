import { normaliseBodyNumbers } from '@/lib/bmi';
import type { BodyApi, BodyLatest, BodyMeasurement, BodyMeasurementList } from '@/types/body';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** Supabase implementation of api.body (RPCs in master section 11.10). */
export function createSupabaseBodyApi(rpc: Rpc): BodyApi {
  return {
    async list(memberId) {
      const result = await rpc<BodyMeasurementList>('body_measurement_list', { p_member_id: memberId ?? null });
      const entries = (result.entries ?? []).map(normaliseBodyNumbers);
      return {
        ...result,
        entries,
        latest: entries[0] ?? null,
        last_height_cm: result.last_height_cm === null || result.last_height_cm === undefined ? null : Number(result.last_height_cm),
      };
    },
    async latest(memberId) {
      const row = await rpc<BodyLatest | null>('body_measurement_latest', { p_member_id: memberId ?? null });
      return row ? normaliseBodyNumbers(row) : null;
    },
    save: async (memberId, input) =>
      normaliseBodyNumbers(await rpc<BodyMeasurement>('body_measurement_save', { p_member_id: memberId ?? null, p_payload: input })),
    async remove(id) {
      await rpc('body_measurement_delete', { p_measurement_id: id });
    },
  };
}
