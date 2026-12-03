/**
 * Startup configuration check. A production build without VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY
 * (or with obviously wrong values) shows a friendly configuration page instead of a broken sign-in screen.
 * Development builds without config fall back to the in-browser demo adapter, so they are not checked.
 */

export interface RuntimeEnv {
  DEV: boolean;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

export function runtimeConfigProblems(env: RuntimeEnv): string[] {
  if (env.DEV) return [];
  const problems: string[] = [];
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url) {
    problems.push('VITE_SUPABASE_URL is not set.');
  } else {
    try {
      const parsed = new URL(url);
      const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
      if (parsed.protocol !== 'https:' && !local) problems.push('VITE_SUPABASE_URL must start with https://.');
      if (url.includes('YOUR_PROJECT_REF')) problems.push('VITE_SUPABASE_URL still contains the placeholder project ref.');
    } catch {
      problems.push('VITE_SUPABASE_URL is not a valid URL.');
    }
  }
  if (!key) problems.push('VITE_SUPABASE_PUBLISHABLE_KEY is not set.');
  else if (key.startsWith('YOUR_')) problems.push('VITE_SUPABASE_PUBLISHABLE_KEY still contains the placeholder value.');
  // A secret/service key must never ship to browsers: refuse to run with one.
  else if (key.startsWith('sb_secret_') || /service_role/.test(decodeJwtRole(key) ?? '')) {
    problems.push('VITE_SUPABASE_PUBLISHABLE_KEY contains a SECRET key. Replace it with the publishable (anon) key and rotate the secret key now.');
  }
  return problems;
}

function decodeJwtRole(key: string): string | null {
  const part = key.split('.')[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { role?: unknown };
    return typeof json.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

/** Static page: depends on nothing but React and the stylesheet, so it renders even when the API layer cannot. */
export function ConfigErrorScreen({ problems }: { problems: string[] }) {
  return (
    <main className="theme-dark flex min-h-dvh items-center justify-center bg-canvas px-6 py-12 text-fg">
      <div role="alert" className="w-full max-w-lg rounded-card border border-line bg-surface p-6">
        <span aria-hidden className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-brand font-display text-2xl font-bold text-ink">R</span>
        <h1 className="font-display text-xl font-semibold">Rangade Gymnasium is not set up yet</h1>
        <p className="mt-2 text-sm text-muted">
          This copy of the app was built without its server connection settings, so nobody can sign in. Your data is safe.
          Please tell the gym office; the person who manages the website needs to fix the settings below and redeploy.
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-fg">
          {problems.map((problem) => <li key={problem}>{problem}</li>)}
        </ul>
        <p className="mt-4 text-xs text-muted">
          Set the variables in the hosting provider (Vercel → Project → Settings → Environment Variables) or in apps/web/.env.production, then rebuild. See docs/deployment.md.
        </p>
      </div>
    </main>
  );
}
