import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApiClient } from '../api/api-context';
import type { ApiMode } from '../api/client.interface';
import type { AuthSession, LoginInput, RegisterInput } from '../types/auth';
import { ApiError, isApiError } from '../types/problem-details';
import { AuthContext } from './auth-context-core';

function storageKeyForMode(mode: ApiMode): string {
  return mode === 'http' ? 'leetkob.session.v1.http' : 'leetkob.session.v1';
}

function isAccessTokenExpired(expiresAt: string | undefined, skewMs = 0): boolean {
  if (!expiresAt) return false;
  const ts = new Date(expiresAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return ts <= Date.now() + skewMs;
}

function readStoredSession(storageKey: string): AuthSession | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed.accessToken || !parsed.user?.role) return null;
    if (isAccessTokenExpired(parsed.expiresAt) && !parsed.refreshToken) {
      window.sessionStorage.removeItem(storageKey);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function persistSession(storageKey: string, next: AuthSession | null): void {
  try {
    if (next) {
      window.sessionStorage.setItem(storageKey, JSON.stringify(next));
    } else {
      window.sessionStorage.removeItem(storageKey);
    }
  } catch {
    // Ignore storage restrictions
  }
}

interface AuthProviderProps {
  initialSession?: AuthSession | null;
  children: React.ReactNode;
}

export function AuthProvider({ initialSession, children }: AuthProviderProps) {
  const api = useApiClient();
  const storageKey = storageKeyForMode(api.mode);
  const [session, setSession] = useState<AuthSession | null>(() =>
    initialSession !== undefined ? initialSession : readStoredSession(storageKey),
  );
  const [expiredMessage, setExpiredMessage] = useState<string | null>(null);
  const sessionRef = useRef<AuthSession | null>(session);
  sessionRef.current = session;

  const refreshPromiseRef = useRef<Promise<string | null> | null>(null);
  const restoredSessionRef = useRef<AuthSession | null>(
    initialSession === undefined ? session : null,
  );

  const refreshAccessToken = useCallback(
    async (failedToken?: string): Promise<string | null> => {
      if (refreshPromiseRef.current) {
        return refreshPromiseRef.current;
      }
      if (
        failedToken &&
        sessionRef.current?.accessToken &&
        sessionRef.current.accessToken !== failedToken &&
        !isAccessTokenExpired(sessionRef.current.expiresAt, 10_000)
      ) {
        return sessionRef.current.accessToken;
      }
      const currentRefreshToken = sessionRef.current?.refreshToken;
      if (!currentRefreshToken || !api.refreshSession) {
        return null;
      }

      const pending = api
        .refreshSession(currentRefreshToken)
        .then((refreshed) => {
          sessionRef.current = refreshed;
          setSession(refreshed);
          setExpiredMessage(null);
          persistSession(storageKey, refreshed);
          return refreshed.accessToken;
        })
        .catch(() => {
          sessionRef.current = null;
          setSession(null);
          setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          persistSession(storageKey, null);
          return null;
        })
        .finally(() => {
          refreshPromiseRef.current = null;
        });

      refreshPromiseRef.current = pending;
      return pending;
    },
    [api, storageKey],
  );

  // Wire single-flight automatic 401 refresh + retry handler into the API client
  useEffect(() => {
    api.setTokenRefreshHandler?.(refreshAccessToken);
    return () => {
      api.setTokenRefreshHandler?.(null);
    };
  }, [api, refreshAccessToken]);

  // Verify (or refresh if expired) restored HTTP session on startup so stale tokens refresh or clear cleanly
  useEffect(() => {
    const restored = restoredSessionRef.current;
    if (api.mode !== 'http' || !restored) {
      return;
    }
    restoredSessionRef.current = null;
    let cancelled = false;

    if (isAccessTokenExpired(restored.expiresAt, 30_000) && restored.refreshToken) {
      void refreshAccessToken();
      return () => {
        cancelled = true;
      };
    }

    void api
      .getCurrentUser(restored.accessToken)
      .then((freshUser) => {
        if (cancelled) return;
        setSession((prev) => {
          if (!prev || prev.user.id !== freshUser.id) return prev;
          const updated: AuthSession = { ...prev, user: freshUser };
          sessionRef.current = updated;
          persistSession(storageKey, updated);
          return updated;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        if (isApiError(err) && err.status === 401) {
          sessionRef.current = null;
          setSession(null);
          setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          persistSession(storageKey, null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, refreshAccessToken, storageKey]);

  const login = useCallback(
    async (input: LoginInput) => {
      const next = await api.login(input);
      restoredSessionRef.current = null;
      sessionRef.current = next;
      setSession(next);
      setExpiredMessage(null);
      persistSession(storageKey, next);
      return next;
    },
    [api, storageKey],
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      if (!api.register) {
        throw new ApiError({
          type: 'https://leetkob.edu.vn/errors/not-supported',
          title: 'Không hỗ trợ đăng ký',
          status: 501,
          detail: 'API client hiện tại chưa hỗ trợ đăng ký tài khoản.',
          instance: '/auth/register',
        });
      }
      const next = await api.register(input);
      restoredSessionRef.current = null;
      sessionRef.current = next;
      setSession(next);
      setExpiredMessage(null);
      persistSession(storageKey, next);
      return next;
    },
    [api, storageKey],
  );

  const logout = useCallback(() => {
    const refreshToken = sessionRef.current?.refreshToken;
    restoredSessionRef.current = null;
    sessionRef.current = null;
    setSession(null);
    persistSession(storageKey, null);
    if (refreshToken && api.logoutSession) {
      void api.logoutSession(refreshToken).catch(() => undefined);
    }
  }, [api, storageKey]);

  const value = useMemo(
    () => ({
      session,
      login,
      register,
      logout,
      expiredMessage,
      setExpiredMessage,
    }),
    [session, login, register, logout, expiredMessage],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
