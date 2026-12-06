import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { AuthShell } from '@/pages/auth/AuthShell';
import { useT } from '@/lib/i18n';
import { InvalidLink, LinkChecking, NewPasswordForm, PasswordNotChangeableHere, SavedPanel, useLinkSession } from '@/pages/auth/password';

/** Password recovery landing page (opened from the reset email link). */
export default function ResetPassword() {
  const t = useT();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const link = useLinkSession();
  const [saved, setSaved] = useState(false);

  return (
    <AuthShell
      title={saved ? t('auth.reset.doneTitle') : t('auth.reset.title')}
      subtitle={saved ? undefined : t('auth.reset.subtitle')}
    >
      {saved ? (
        <SavedPanel
          title={t('auth.reset.allSet')}
          body={t('auth.reset.allSetBody')}
          actionLabel={t('auth.reset.returnToSignIn')}
          onAction={() => navigate('/login', { replace: true })}
        />
      ) : link === 'checking' ? (
        <LinkChecking />
      ) : link === 'invalid' ? (
        <InvalidLink />
      ) : link === 'staff' || link === 'mobile' ? (
        <PasswordNotChangeableHere state={link} />
      ) : (
        <NewPasswordForm
          submitLabel={t('auth.reset.submit')}
          onSaved={async () => {
            // Credentials changed: end this recovery session and clear any cached data (TSD 5.1 / 13.3).
            await api.auth.signOut().catch(() => undefined);
            queryClient.clear();
            setSaved(true);
          }}
        />
      )}
    </AuthShell>
  );
}
