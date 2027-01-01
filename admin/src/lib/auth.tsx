import * as React from "react";

import { api, onUnauthorized, setToken, getToken } from "@/lib/api";
import type {
  AdminUser,
  ChangePasswordPayload,
  ChangePasswordResult,
} from "@/types/admin";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

interface AuthContextValue {
  status: AuthStatus;
  user: AdminUser | null;
  login: (username: string, password: string) => Promise<AdminUser>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  changePassword: (payload: ChangePasswordPayload) => Promise<ChangePasswordResult>;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = React.useState<AuthStatus>(() =>
    getToken() ? "loading" : "unauthenticated"
  );
  const [user, setUser] = React.useState<AdminUser | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearSession = React.useCallback(() => {
    setToken(null);
    if (!mountedRef.current) return;
    setUser(null);
    setStatus("unauthenticated");
  }, []);

  React.useEffect(() => {
    const off = onUnauthorized(() => {
      clearSession();
    });
    return off;
  }, [clearSession]);

  // 首次挂载：如果本地有 token，调用 /me 验证会话有效性
  React.useEffect(() => {
    if (!getToken()) {
      setStatus("unauthenticated");
      return;
    }
    let cancelled = false;
    api
      .me()
      .then((me) => {
        if (cancelled || !mountedRef.current) return;
        setUser(me);
        setStatus("authenticated");
      })
      .catch(() => {
        if (cancelled || !mountedRef.current) return;
        setToken(null);
        setUser(null);
        setStatus("unauthenticated");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = React.useCallback(async (username: string, password: string) => {
    const result = await api.login({ username: username.trim(), password });
    setToken(result.token);
    const me = result.user;
    if (mountedRef.current) {
      setUser(me);
      setStatus("authenticated");
    }
    return me;
  }, []);

  const logout = React.useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* 忽略登出接口异常，确保本地状态清理 */
    }
    clearSession();
  }, [clearSession]);

  const refreshMe = React.useCallback(async () => {
    try {
      const me = await api.me();
      if (mountedRef.current) setUser(me);
    } catch {
      /* 交由 401 回调处理 */
    }
  }, []);

  const changePassword = React.useCallback(
    async (payload: ChangePasswordPayload): Promise<ChangePasswordResult> => {
      const result = await api.changePassword(payload);
      if (result.requireRelogin) {
        clearSession();
      } else if (result.token) {
        setToken(result.token);
        try {
          const me = await api.me();
          if (mountedRef.current) setUser(me);
        } catch {
          /* 新 token 已写入；若 /me 401 由全局回调清理会话 */
        }
      }
      return result;
    },
    [clearSession]
  );

  const value = React.useMemo<AuthContextValue>(
    () => ({ status, user, login, logout, refreshMe, changePassword }),
    [status, user, login, logout, refreshMe, changePassword]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error("useAuth 必须在 <AuthProvider> 内使用");
  return ctx;
}
