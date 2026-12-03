import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';

export default function Login() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState(api.mode === 'demo' ? 'admin@rangadegym.in' : '');
  const [password, setPassword] = useState(api.mode === 'demo' ? 'Admin@123' : '');
  const [demoCredentials, setDemoCredentials] = useState<Array<{ email: string; password: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  useEffect(() => {
    if (import.meta.env.DEV && api.mode === 'demo') {
      void import('@/lib/demo').then(({ DEMO_CREDENTIALS }) => setDemoCredentials(DEMO_CREDENTIALS));
    }
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const user = await signIn(email, password);
      navigate(user.role === 'admin' ? '/admin' : user.role === 'staff' ? '/staff' : '/member', { replace: true });
    } catch (err) {
      setError(userMessageForError(err));
    } finally {
      setLoading(false);
    }
  }

  async function requestReset() {
    setLoading(true);
    setError(null);
    setResetSent(false);
    try {
      await api.auth.requestPasswordReset(email);
      setResetSent(true);
    } catch (err) {
      setError(userMessageForError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink px-4">
      <div className="w-full max-w-md rounded-3xl bg-surface p-6 shadow-lift">
        <div className="mb-6 text-center">
          <div className="font-display text-3xl font-bold">Rangade Gymnasium</div>
          <div className="mt-1 text-sm text-muted">Gym management workspace</div>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="mb-1 block text-xs text-muted">Email</label>
            <input id="login-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full rounded-xl border border-surface-line bg-ink px-3 py-2 text-white outline-none focus:border-brand" />
          </div>
          <div>
            <label htmlFor="login-password" className="mb-1 block text-xs text-muted">Password</label>
            <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full rounded-xl border border-surface-line bg-ink px-3 py-2 text-white outline-none focus:border-brand" />
          </div>
          {resetSent && <div role="status" className="text-sm text-positive">If an account matches that email, a password reset link will be sent.</div>}
          {error && <div className="text-sm text-danger">{error}</div>}
          <button disabled={loading} className="w-full rounded-xl bg-brand py-2 font-semibold text-ink disabled:opacity-60">
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
          <button type="button" disabled={loading || !email.trim()} onClick={() => void requestReset()} className="w-full text-center text-xs text-muted hover:text-white disabled:opacity-40">
            Forgot password?
          </button>
        </form>
        {demoCredentials.length > 0 && <div className="mt-6 space-y-2">
          <div className="text-xs text-muted">Demo accounts</div>
          {demoCredentials.map((c) => (
            <button
              key={c.email}
              onClick={() => { setEmail(c.email); setPassword(c.password); }}
              className="w-full rounded-xl border border-surface-line px-3 py-2 text-left text-xs hover:bg-ink"
            >
              <span className="font-medium text-white">{c.label}</span>
              <span className="ml-2 text-muted">{c.email} / {c.password}</span>
            </button>
          ))}
        </div>}
        {api.mode === 'demo' && <p className="mt-4 text-center text-[11px] text-muted">Demo password recovery is simulated and does not send email.</p>}
      </div>
    </div>
  );
}
