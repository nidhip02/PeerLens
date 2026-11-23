import { useCallback, useEffect, useState } from 'react';
import type { AuthUser } from '@workspace/api-client-react';

export type { AuthUser };

interface AuthState {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: () => void;
  logout: () => void;
}

function getBasePath() {
  return import.meta.env.BASE_URL.replace(/\/+$/, '') || '/';
}

function isEmbedded() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function useAuth(): AuthState {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const loadUser = () => {
      fetch('/api/auth/user', { credentials: 'include' })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<{ user: AuthUser | null }>;
        })
        .then((data) => {
          if (!cancelled) {
            setUser(data.user ?? null);
            setIsLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setUser(null);
            setIsLoading(false);
          }
        });
    };

    loadUser();

    // Log in can finish in another tab (see login below). Check again when
    // the person comes back to this one.
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadUser();
    };
    window.addEventListener('focus', loadUser);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', loadUser);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const login = useCallback(() => {
    const base = getBasePath();
    const url = `/api/login?returnTo=${encodeURIComponent(base)}`;
    // The log in page does not work when the app is shown inside another page
    // (such as an embedded preview), so open it in its own tab in that case.
    if (isEmbedded() && window.open(url, '_blank')) return;
    window.location.href = url;
  }, []);

  const logout = useCallback(() => {
    const base = getBasePath();
    window.location.href = `/api/logout?returnTo=${encodeURIComponent(base)}`;
  }, []);

  return {
    user,
    isLoading,
    isAuthenticated: !!user,
    login,
    logout,
  };
}
