import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { ModuleKey, Role } from "@parosa/shared";
import { api, getToken, setToken } from "./lib/api";
import type { Me } from "./lib/types";

interface Session {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signIn: (token: string) => Promise<void>;
  signOut: () => void;
  has: (m: ModuleKey) => boolean;
  can: (...roles: Role[]) => boolean;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(Boolean(getToken()));

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      setMe(await api<Me>("/api/auth/me"));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (me?.tenant.branding.primaryColor) document.documentElement.style.setProperty("--brand", me.tenant.branding.primaryColor);
  }, [me]);

  const value: Session = {
    me,
    loading,
    refresh,
    signIn: async (token) => {
      setToken(token);
      setLoading(true);
      await refresh();
    },
    signOut: () => {
      setToken(null);
      setMe(null);
    },
    has: (m) => Boolean(me?.tenant.modules.includes(m)),
    can: (...roles) => Boolean(me && (me.user.role === "owner" || roles.includes(me.user.role))),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error("SessionProvider missing");
  return s;
}
