import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { api } from '@/lib/api/client';
import { clearSignedUrlCache } from '@/lib/image-ref';
import {
  clearPersistedSession,
  initializeNativeSessionWindow,
  isNativeSessionExpired,
  resetNativeSessionWindow,
} from '@/app/session-storage';
import type { AuthSessionState, AuthUser, Gym } from '@/types/domain';

export type SignedOutReason = 'revoked' | null;

interface AuthContextValue {
  user: AuthUser | null;
  gymName: string;
  gym: Gym | null;
  /**
   * The signed-in user's own photo reference (profiles.avatar_url, or members.photo_url for members). Pass it to
   * <Avatar src> (private-bucket references are signed there). Call refresh() after changing it.
   */
  avatarUrl: string | null;
  /** The gym's uploaded logo (public URL), or null to use the built-in logo. */
  logoUrl: string | null;
  /** Set when the server stops recognising an active session (suspended, deactivated, revoked). */
  signedOutReason: SignedOutReason;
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
  const [signedOutReason, setSignedOutReason] = useState<SignedOutReason>(null);
  const refreshGen = useRef(0);

  const refresh = useCallback(async () => {
    const gen = ++refreshGen.current;
    try {
      if (await isNativeSessionExpired()) {
        await api.auth.signOut().catch(() => clearPersistedSession().catch(() => undefined));
        await resetNativeSessionWindow();
        if (gen !== refreshGen.current) return;
        previousUserId.current = null;
        setState(null);
        setLoading(false);
        return;
      }
      await initializeNativeSessionWindow();
      const session = await api.bootstrap();
      if (gen !== refreshGen.current) return;
      const nextUserId = session.user?.id ?? null;
      if (previousUserId.current !== nextUserId && previousUserId.current !== null) {
        queryClient.clear();
        clearSignedUrlCache();
      }
      if (previousUserId.current !== null && nextUserId === null) setSignedOutReason('revoked');
      if (nextUserId !== null) setSignedOutReason(null);
      previousUserId.current = nextUserId;
      setState(session);
    } catch (cause) {
      if (gen !== refreshGen.current) return;
      const accessDenied = cause instanceof ApiError && ['FORBIDDEN', 'UNAUTHENTICATED'].includes(cause.code);
      if (accessDenied || previousUserId.current === null) {
        // FORBIDDEN/UNAUTHENTICATED from bootstrap: drop the local session too so a reload does not
        // keep presenting a dead token.
        const suspended = cause instanceof ApiError && cause.code === 'FORBIDDEN';
        if (accessDenied) {
          await api.auth.signOut().catch(() => clearPersistedSession().catch(() => undefined));
        }
        if (previousUserId.current !== null || suspended) {
          queryClient.cancelQueries().catch(() => undefined);
          queryClient.clear();
          setSignedOutReason('revoked');
        }
        previousUserId.current = null;
        setState(null);
      }
    } finally {
      if (gen === refreshGen.current) setLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    void refresh();
    return api.auth.onAuthStateChange(() => { void refresh(); });
  }, [refresh]);

  // A request rejected as UNAUTHENTICATED/FORBIDDEN mid-use may mean the session was revoked or the
  // account suspended on the server. Re-check with bootstrap (throttled); if the user is gone the
  // route guard sends them to /login with state.reason = 'revoked'.
  const lastRecheck = useRef(0);
  useEffect(() => {
    const recheck = (error: unknown) => {
      if (!(error instanceof ApiError) || !['UNAUTHENTICATED', 'FORBIDDEN'].includes(error.code)) return;
      if (previousUserId.current === null) return;
      const now = Date.now();
      if (now - lastRecheck.current < 10_000) return;
      lastRecheck.current = now;
      void refresh();
    };
    const unsubQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') recheck(event.action.error);
    });
    const unsubMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') recheck(event.action.error);
    });
    return () => { unsubQueries(); unsubMutations(); };
  }, [queryClient, refresh]);

  const signIn = useCallback(async (email: string, password: string) => {
    await resetNativeSessionWindow();
    const user = await api.auth.signIn(email, password);
    await initializeNativeSessionWindow();
    await refresh();
    return user;
  }, [refresh]);

  const signOut = useCallback(async () => {
    refreshGen.current += 1;
    try {
      await api.auth.signOut();
    } catch {
      // Offline or session already revoked: still clear everything locally.
      if (api.mode !== 'demo') await clearPersistedSession().catch(() => undefined);
    } finally {
      await resetNativeSessionWindow();
      // TSD 13.3: clear cached member data on logout/account switch/revocation.
      queryClient.cancelQueries().catch(() => undefined);
      queryClient.clear();
      clearSignedUrlCache();
      previousUserId.current = null;
      setSignedOutReason(null);
      setState(null);
    }
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(() => ({
    user: state?.user ?? null,
    gymName: state?.gym?.display_name ?? 'Rangade Gymnasium',
    gym: state?.gym ?? null,
    avatarUrl: state?.user?.avatar_url ?? state?.member?.photo_url ?? null,
    logoUrl: state?.gym?.logo_url ?? null,
    signedOutReason,
    loading,
    refresh,
    signIn,
    signOut,
  }), [state, loading, refresh, signIn, signOut, signedOutReason]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
