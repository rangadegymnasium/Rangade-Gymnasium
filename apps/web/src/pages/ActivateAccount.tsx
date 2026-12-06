import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import type { UserRole } from '@/types/domain';
import { useT } from '@/lib/i18n';
import { AuthShell } from '@/pages/auth/AuthShell';
import { InvalidLink, LinkChecking, NewPasswordForm, PasswordNotChangeableHere, SavedPanel, useLinkSession } from '@/pages/auth/password';

const homeFor = (role: UserRole | undefined) => (role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : role === 'member' ? '/member' : '/login');

/** Account activation from an email invite link (email logins only, i.e. the owner/admin): choose a first password. Members and staff get a mobile-number login from the admin instead. */
export default function ActivateAccount() {
  const t = useT();
  const navigate = useNavigate();
  const { refresh, user } = useAuth();
  const link = useLinkSession();
  const [saved, setSaved] = useState(false);

  return (
    <AuthShell
      title={saved ? t('auth.activate.doneTitle') : t('auth.activate.title')}
      subtitle={saved ? undefined : t('auth.activate.subtitle')}
    >
      {saved ? (
        <SavedPanel
          title={t('auth.activate.welcome')}
          body={t('auth.activate.welcomeBody')}
          actionLabel={t('auth.activate.continue')}
          onAction={() => navigate(homeFor(user?.role), { replace: true })}
        />
      ) : link === 'checking' ? (
        <LinkChecking />
      ) : link === 'invalid' ? (
        <InvalidLink />
      ) : link === 'staff' || link === 'mobile' ? (
        <PasswordNotChangeableHere state={link} />
      ) : (
        <NewPasswordForm
          submitLabel={t('auth.activate.submit')}
          onSaved={async () => {
            await refresh();
            setSaved(true);
          }}
        />
      )}
    </AuthShell>
  );
}
