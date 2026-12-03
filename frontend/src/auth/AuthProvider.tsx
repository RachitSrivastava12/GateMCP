import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api, onUnauthorized, setSessionToken } from '@/lib/api';
import { AuthContext, type AuthContextValue, type Session } from './session';

/**
 * Holds the administrator session in memory only. The JWT is never written to
 * localStorage, sessionStorage or cookies, so a reload signs the user out.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);

  const signOut = useCallback<AuthContextValue['signOut']>(
    (reason = 'manual') => {
      setSessionToken(null);
      setSession(null);
      // Drop every cached response (approval arguments included).
      queryClient.cancelQueries().catch(() => undefined);
      queryClient.clear();
      if (reason === 'expired') {
        toast.warning('Your session has ended', { description: 'Sign in again to continue.' });
      }
    },
    [queryClient],
  );

  const signIn = useCallback<AuthContextValue['signIn']>(async (email, password) => {
    const result = await api.login(email, password);
    setSessionToken(result.token);
    setSession({ admin: result.admin, expiresAt: result.expiresAt });
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      signOut('expired');
    });
    return () => {
      onUnauthorized(null);
    };
  }, [signOut]);

  // Sign out when the token expires, rather than waiting for a 401.
  useEffect(() => {
    if (!session) return;
    const remaining = new Date(session.expiresAt).getTime() - Date.now();
    const timer = setTimeout(
      () => {
        signOut('expired');
      },
      Math.max(0, Math.min(remaining, 2_147_000_000)),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [session, signOut]);

  const value = useMemo(() => ({ session, signIn, signOut }), [session, signIn, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
