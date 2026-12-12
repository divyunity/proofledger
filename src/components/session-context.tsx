"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import type { NotificationRecord, SessionActor } from "@/lib/types/domain";

export interface DemoUserOption {
  id: string;
  organisationId: string;
  role: "BUYER" | "VENDOR" | "REVIEWER" | "ADMIN";
  email: string;
  displayName: string;
  organisationName: string;
  organisationKind: string;
}

export interface SessionState {
  loading: boolean;
  actor: SessionActor | null;
  demoIdentityMode: boolean;
  demoRoleSwitchAllowed: boolean;
  demoUsers: DemoUserOption[];
  paymentMode: "STRIPE_TEST_SANDBOX" | "LOCAL_SANDBOX_SIMULATOR" | "CONFIGURATION_ERROR";
  environmentBanner: string;
  configurationError: string | null;
  publishableKey: string | null;
  notifications: NotificationRecord[];
  unreadCount: number;
  selectedContractId: string | null;
  setSelectedContractId: (id: string | null) => void;
  refreshSession: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  switchRole: (userId: string) => Promise<void>;
  signOut: () => Promise<void>;
  signOutDemo: () => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [actor, setActor] = useState<SessionActor | null>(null);
  const [demoIdentityMode, setDemoIdentityMode] = useState(true);
  const [demoRoleSwitchAllowed, setDemoRoleSwitchAllowed] = useState(true);
  const [demoUsers, setDemoUsers] = useState<DemoUserOption[]>([]);
  const [paymentMode, setPaymentMode] =
    useState<SessionState["paymentMode"]>("LOCAL_SANDBOX_SIMULATOR");
  const [environmentBanner, setEnvironmentBanner] = useState(
    "Checking payment environment…"
  );
  const [configurationError, setConfigurationError] = useState<string | null>(null);
  const [publishableKey, setPublishableKey] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [selectedContractId, setSelectedContractIdState] = useState<string | null>(null);

  const setSelectedContractId = useCallback((id: string | null) => {
    setSelectedContractIdState(id);
    try {
      if (id) {
        window.localStorage.setItem("proofledger_selected_contract_id", id);
      } else {
        window.localStorage.removeItem("proofledger_selected_contract_id");
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (!res.ok) {
        setNotifications([]);
        setUnreadCount(0);
        return;
      }
      const data = await res.json();
      setNotifications(data.notifications ?? []);
      setUnreadCount(data.unreadCount ?? 0);
    } catch {
      // ignore
    }
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const res = await fetch("/api/demo/session", { cache: "no-store" });
      const data = await res.json();
      setActor(data.actor ?? null);
      setDemoIdentityMode(Boolean(data.demoIdentityMode));
      setDemoRoleSwitchAllowed(Boolean(data.demoRoleSwitchAllowed));
      setDemoUsers(data.demoUsers ?? []);
      setPaymentMode(data.paymentMode ?? "CONFIGURATION_ERROR");
      setEnvironmentBanner(data.environmentBanner ?? "Unknown mode");
      setConfigurationError(data.configurationError ?? null);
      setPublishableKey(data.publishableKey ?? null);
      if (data.actor) {
        await refreshNotifications();
      } else {
        setNotifications([]);
        setUnreadCount(0);
      }
    } finally {
      setLoading(false);
    }
  }, [refreshNotifications]);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        try {
          const saved = window.localStorage.getItem("proofledger_selected_contract_id");
          if (saved && active) setSelectedContractIdState(saved);
        } catch {
          // ignore
        }
        const res = await fetch("/api/demo/session", { cache: "no-store" });
        const data = await res.json();
        if (!active) return;
        setActor(data.actor ?? null);
        setDemoIdentityMode(Boolean(data.demoIdentityMode));
        setDemoRoleSwitchAllowed(Boolean(data.demoRoleSwitchAllowed));
        setDemoUsers(data.demoUsers ?? []);
        setPaymentMode(data.paymentMode ?? "CONFIGURATION_ERROR");
        setEnvironmentBanner(data.environmentBanner ?? "Unknown mode");
        setConfigurationError(data.configurationError ?? null);
        setPublishableKey(data.publishableKey ?? null);
        if (data.actor) {
          await refreshNotifications();
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [refreshNotifications]);

  const switchRole = useCallback(
    async (userId: string) => {
      const res = await fetch("/api/demo/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error?.message || "Failed to switch demo role");
      }
      await refreshSession();
    },
    [refreshSession]
  );

  const signOut = useCallback(async () => {
    await Promise.all([
      fetch("/api/auth/logout", { method: "POST" }),
      fetch("/api/demo/session", { method: "DELETE" }),
    ]);
    await refreshSession();
  }, [refreshSession]);

  const signOutDemo = signOut;

  const markAllNotificationsRead = useCallback(async () => {
    await fetch("/api/notifications/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    await refreshNotifications();
  }, [refreshNotifications]);

  return (
    <SessionContext.Provider
      value={{
        loading,
        actor,
        demoIdentityMode,
        demoRoleSwitchAllowed,
        demoUsers,
        paymentMode,
        environmentBanner,
        configurationError,
        publishableKey,
        notifications,
        unreadCount,
        selectedContractId,
        setSelectedContractId,
        refreshSession,
        refreshNotifications,
        switchRole,
        signOut,
        signOutDemo,
        markAllNotificationsRead,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error("useSession must be used inside SessionProvider");
  }
  return ctx;
}
