import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import type { UserRole } from '@/types/domain';
import { AuthShell } from '@/pages/auth/AuthShell';
import { InvalidLink, LinkChecking, NewPasswordForm, PasswordNotChangeableHere, SavedPanel, useLinkSession } from '@/pages/auth/password';

const homeFor = (role: UserRole | undefined) => (role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : role === 'member' ? '/member' : '/login');

/** Account activation from an email invite link (email logins only, i.e. the owner/admin): choose a first password. Members and staff get a mobile-number login from the admin instead. */
export default function ActivateAccount() {
  const navigate = useNavigate();
  const { refresh, user } = useAuth();
  const link = useLinkSession();
  const [saved, setSaved] = useState(false);

  return (
    <AuthShell
      title={saved ? 'Account activated' : 'Activate your account'}
      subtitle={saved ? undefined : 'You have been invited by the gym. Create a password to finish setting up your account.'}
    >
      {saved ? (
        <SavedPanel
          title="Welcome aboard"
          body="Your password is set. You can now continue to your account."
          actionLabel="Continue"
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
          submitLabel="Set password and continue"
          onSaved={async () => {
            await refresh();
            setSaved(true);
          }}
        />
      )}
    </AuthShell>
  );
}
