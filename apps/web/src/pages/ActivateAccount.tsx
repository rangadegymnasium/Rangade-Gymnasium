import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';

export default function ActivateAccount() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Use at least 8 characters for your password.');
      return;
    }
    if (password !== confirm) {
      setError('The passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      await api.auth.updatePassword(password);
      setSaved(true);
    } catch (cause) {
      setError(userMessageForError(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink px-4">
      <div className="w-full max-w-md rounded-3xl bg-surface p-6 shadow-lift">
        <h1 className="mb-1 font-display text-2xl font-bold">Activate your account</h1>
        <p className="mb-6 text-sm text-muted">Create a password to finish setting up your Rangade Gymnasium account.</p>
        {saved ? (
          <div role="status" className="space-y-4">
            <p className="text-sm text-positive">Your password is set. You can now continue to your account.</p>
            <button onClick={() => navigate('/', { replace: true })} className="w-full rounded-xl bg-brand py-2 font-semibold text-ink">Continue</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-xs text-muted">
              New password
              <input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1 w-full rounded-xl border border-surface-line bg-ink px-3 py-2 text-white outline-none focus:border-brand" />
            </label>
            <label className="block text-xs text-muted">
              Confirm password
              <input type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} className="mt-1 w-full rounded-xl border border-surface-line bg-ink px-3 py-2 text-white outline-none focus:border-brand" />
            </label>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <button disabled={loading} className="w-full rounded-xl bg-brand py-2 font-semibold text-ink disabled:opacity-60">
              {loading ? 'Saving…' : 'Set password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
