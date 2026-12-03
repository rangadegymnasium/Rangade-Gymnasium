import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { api } from '@/lib/api/client';
import type { AuthSessionState, AuthUser } from '@/types/domain';

interface AuthContextValue {
  user: AuthUser | null;
  gymName: string;
  loading: boolean;
  refresh: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<AuthUser>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const previousUserId = useRef<string | null>(null);
  const [state, setState] = useState<AuthSessionState | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const session = await api.bootstrap();
      const nextUserId = session.user?.id ?? null;
      if (previousUserId.current !== nextUserId && previousUserId.current !== null) queryClient.clear();
      previousUserId.current = nextUserId;
      setState(session);
    } catch (cause) {
      const accessDenied = cause instanceof ApiError && ['FORBIDDEN', 'UNAUTHENTICATED'].includes(cause.code);
      if (accessDenied || previousUserId.current === null) {
        if (previousUserId.current !== null) queryClient.clear();
        previousUserId.current = null;
        setState(null);
      }
    } finally {
      setLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    void refresh();
    return api.auth.onAuthStateChange(() => { void refresh(); });
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string) => {
    const user = await api.auth.signIn(email, password);
    await refresh();
    return user;
  }, [refresh]);

  const signOut = useCallback(async () => {
    await api.auth.signOut();
    queryClient.clear();
    previousUserId.current = null;
    setState(null);
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(() => ({
    user: state?.user ?? null,
    gymName: state?.gym?.display_name ?? 'Rangade Gymnasium',
    loading,
    refresh,
    signIn,
    signOut,
  }), [state, loading, refresh, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
