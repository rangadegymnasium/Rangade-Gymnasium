import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { shellConfig } from '@/app/config';
import { useIdleTimer } from '@/hooks/useIdleTimer';
import { Button, Dialog, toast } from '@/components/ui';
import { translate } from '@/lib/i18n/store';
import { Capacitor } from '@capacitor/core';

function formatRemaining(ms: number) {
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${String(s % 60).padStart(2, '0')}` : translate('shared.inactivity.seconds', { n: String(s) });
}

/**
 * Inactivity auto-logout (TSD 13.3 / DSD 11.1). Admin: 15 min, Staff/Member: 30 min by default (app/config.ts).
 * Shows a warning dialog before signing out; sign-out clears the TanStack Query cache via AuthProvider.
 */
export function InactivityGuard() {
  const { user, gym, signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  // Admin Settings → "Reminders & sessions" stores inactivity_timeout_minutes in gyms.settings (applies to admin).
  // Same query key as the Settings page (['gym']), so a saved change applies immediately; falls back to the
  // gym from bootstrap, then to the env default in app/config.ts.
  const isAdmin = user?.role === 'admin';
  const gymQuery = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym(), enabled: isAdmin, staleTime: 5 * 60_000, retry: false });
  const configured = Number((gymQuery.data ?? gym)?.settings?.inactivity_timeout_minutes);
  const adminMinutes = Number.isFinite(configured) && configured >= 1 && configured <= 240 ? configured : shellConfig.adminIdleMinutes;
  const minutes = isAdmin ? adminMinutes : shellConfig.mobileIdleMinutes;

  const onIdle = useCallback(() => {
    void (async () => {
      await signOut();
      navigate('/login', { replace: true, state: { reason: 'inactivity' } });
      toast(translate('shared.inactivity.signedOut'), { description: translate('shared.inactivity.signedOutBody') });
    })();
  }, [navigate, signOut]);

  const { warning, remainingMs, reset } = useIdleTimer({
    timeoutMs: minutes * 60_000,
    warningMs: shellConfig.idleWarningSeconds * 1000,
    onIdle,
    enabled: Boolean(user) && !Capacitor.isNativePlatform(),
  });

  if (!user) return null;

  return (
    <Dialog
      open={warning}
      onOpenChange={(open) => { if (!open) reset(); }}
      title={translate('shared.inactivity.title')}
      description={translate('shared.inactivity.description', { time: formatRemaining(remainingMs) })}
      size="sm"
      footer={
        <>
          <Button
            variant="secondary"
            loading={signingOut}
            onClick={async () => {
              setSigningOut(true);
              try { await signOut(); navigate('/login', { replace: true }); } finally { setSigningOut(false); }
            }}
          >
            {translate('shared.inactivity.signOutNow')}
          </Button>
          <Button onClick={reset} autoFocus>{translate('shared.inactivity.stay')}</Button>
        </>
      }
    >
      <p className="pb-2 text-sm text-muted" aria-live="polite">
        {translate('shared.inactivity.body')}
      </p>
    </Dialog>
  );
}
