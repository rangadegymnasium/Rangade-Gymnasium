import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { AuthShell } from '@/pages/auth/AuthShell';
import { InvalidLink, LinkChecking, NewPasswordForm, PasswordNotChangeableHere, SavedPanel, useLinkSession } from '@/pages/auth/password';

/** Password recovery landing page (opened from the reset email link). */
export default function ResetPassword() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const link = useLinkSession();
  const [saved, setSaved] = useState(false);

  return (
    <AuthShell
      title={saved ? 'Password updated' : 'Set a new password'}
      subtitle={saved ? undefined : 'Choose a strong password you have not used here before. You will be signed out of other devices.'}
    >
      {saved ? (
        <SavedPanel
          title="You’re all set"
          body="Your password has been changed and other sessions have been signed out. Sign in with your new password."
          actionLabel="Return to sign in"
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
          submitLabel="Update password"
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
