import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { isValidVpa } from '@/lib/upi';
import type { UpiSettings } from '@/types/upi';

/** UPI settings from the signed-in session's gym (readable by every role via app_bootstrap). */
export function useUpiConfig() {
  return useQuery({
    queryKey: ['upi', 'config'],
    queryFn: () => api.bootstrap(),
    staleTime: 5 * 60_000,
    select: (state) => {
      const settings = (state.gym?.settings ?? {}) as UpiSettings;
      const enabled = Boolean(settings.upi_enabled) && isValidVpa(settings.upi_vpa) && Boolean(settings.upi_payee_name?.trim());
      // Demo mode turns UPI on with a fake UPI ID unless settings say otherwise (see lib/demo/api-upi.ts).
      const demoEnabled = api.mode === 'demo' && settings.upi_enabled !== false;
      return { enabled: enabled || demoEnabled, settings };
    },
  });
}
