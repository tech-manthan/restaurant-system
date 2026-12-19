import { clearToasts, toast } from "./lib/toast";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { ModuleKey, Role } from "@parosa/shared";
import { api, getToken, setToken } from "./lib/api";
import { isNetworkError } from "./lib/offline";

// kept only for restaurants with offline billing, so the POS opens with no internet
const ME_KEY = "parosa.me";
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
      const m = await api<Me>("/api/auth/me");
      if (m.tenant.modules.includes("offline_billing")) localStorage.setItem(ME_KEY, JSON.stringify(m));
      else localStorage.removeItem(ME_KEY);
      setMe(m);
    } catch (e) {
      const cached = isNetworkError(e) ? localStorage.getItem(ME_KEY) : null;
      setMe(cached ? (JSON.parse(cached) as Me) : null);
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
      toast.success("Signed in");
    },
    signOut: () => {
      setToken(null);
      localStorage.removeItem(ME_KEY);
      setMe(null);
      clearToasts();
      toast.info("Signed out");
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
