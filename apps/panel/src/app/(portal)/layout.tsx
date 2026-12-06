"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Globe,
  Layers,
  Mail,
  PlusCircle,
  RefreshCw,
  UploadCloud,
  User,
} from "lucide-react";
import {
  AppShell,
  type AppShellBreadcrumb,
  type AppShellNavItem,
} from "@/components/AppShell";
import { ToastProvider } from "@/components/ToastProvider";

interface PortalUserSummary {
  id: string;
  email: string;
  name: string;
  maxSites: number;
  storageLimitMb: number;
  storageUsedMb: number;
  storageExceeded: boolean;
  billingCycleYears: number;
  renewalDate: string;
  autoRenew: boolean;
}

interface PortalShellMeta {
  user: PortalUserSummary | null;
  siteCount: number;
  mailboxCount: number;
  siteDomains: Record<string, string>;
}

function formatGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0.0";
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(1) : gb.toFixed(2);
}

function formatShortDate(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function CustomerPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "/dashboard";
  const router = useRouter();

  const [authState, setAuthState] = useState<
    "checking" | "authenticated" | "unauthenticated"
  >("checking");
  const [signingOut, setSigningOut] = useState(false);
  const [meta, setMeta] = useState<PortalShellMeta>({
    user: null,
    siteCount: 0,
    mailboxCount: 0,
    siteDomains: {},
  });

  const refreshMeta = useCallback(async () => {
    try {
      const res = await fetch("/api/overview");
      if (!res.ok) return;
      const data = await res.json();
      const domainMap: Record<string, string> = {};
      for (const s of data.sites || []) {
        domainMap[s.id] = s.domain;
      }
      setMeta({
        user: data.user || null,
        siteCount: (data.sites || []).length,
        mailboxCount: (data.mailServer?.mailboxes || []).length,
        siteDomains: domainMap,
      });
    } catch {
      // Ignore transient sidebar metadata fetch failures
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function verifyCustomerAuth() {
      try {
        const res = await fetch("/api/auth");
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.authenticated) {
          setAuthState("unauthenticated");
          router.replace("/login");
          return;
        }
        setAuthState("authenticated");
        if (data.user) {
          setMeta((prev) => ({ ...prev, user: data.user }));
        }
        void refreshMeta();
      } catch {
        if (!cancelled) {
          setAuthState("unauthenticated");
          router.replace("/login");
        }
      }
    }

    void verifyCustomerAuth();
    return () => {
      cancelled = true;
    };
  }, [pathname, router, refreshMeta]);

  useEffect(() => {
    const handleRefreshEvent = () => {
      void refreshMeta();
    };
    window.addEventListener("wpcloud:portal-refresh", handleRefreshEvent);
    return () => {
      window.removeEventListener("wpcloud:portal-refresh", handleRefreshEvent);
    };
  }, [refreshMeta]);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth", { method: "DELETE" });
    } finally {
      setSigningOut(false);
      router.replace("/login");
      router.refresh();
    }
  }

  const navItems: AppShellNavItem[] = useMemo(
    () => [
      {
        href: "/dashboard",
        label: "Dashboard",
        icon: <Layers className="h-4 w-4" />,
        badge: meta.siteCount,
        exact: true,
      },
      {
        href: "/sites/new",
        label: "New Site",
        icon: <PlusCircle className="h-4 w-4" />,
      },
      {
        href: "/sites/import",
        label: "Import Site",
        icon: <UploadCloud className="h-4 w-4" />,
      },
      {
        href: "/mail-server",
        label: "Email & Backups",
        icon: <Mail className="h-4 w-4" />,
        badge: meta.mailboxCount,
      },
      {
        href: "/account",
        label: "Account",
        icon: <User className="h-4 w-4" />,
      },
    ],
    [meta.siteCount, meta.mailboxCount]
  );

  const breadcrumbs: AppShellBreadcrumb[] = useMemo(() => {
    if (pathname === "/dashboard") {
      return [{ label: "Portal" }, { label: "Dashboard" }];
    }
    if (pathname === "/sites/new") {
      return [{ label: "Portal", href: "/dashboard" }, { label: "New Site" }];
    }
    if (pathname === "/sites/import") {
      return [
        { label: "Portal", href: "/dashboard" },
        { label: "Import Site" },
      ];
    }
    if (pathname.startsWith("/sites/")) {
      const id = pathname.slice("/sites/".length).split("/")[0];
      return [
        { label: "Portal", href: "/dashboard" },
        { label: meta.siteDomains[id] || "Site Workspace" },
      ];
    }
    if (pathname === "/mail-server") {
      return [
        { label: "Portal", href: "/dashboard" },
        { label: "Email & Backups" },
      ];
    }
    if (pathname === "/account") {
      return [{ label: "Portal", href: "/dashboard" }, { label: "Account" }];
    }
    return [{ label: "Portal", href: "/dashboard" }];
  }, [pathname, meta.siteDomains]);

  if (authState !== "authenticated") {
    return (
      <ToastProvider>
        <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB]">
          <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Verifying your session...
          </div>
        </div>
      </ToastProvider>
    );
  }

  const user = meta.user;
  const storageLimitMb = user?.storageLimitMb || 0;
  const storageUsedMb = user?.storageUsedMb || 0;
  const storagePct =
    storageLimitMb > 0
      ? Math.min(100, Math.round((storageUsedMb / storageLimitMb) * 100))
      : 0;
  const isExceeded = Boolean(
    user?.storageExceeded ||
      (storageLimitMb > 0 && storageUsedMb > storageLimitMb)
  );
  const isNearLimit = !isExceeded && storagePct >= 85;
  const barColor = isExceeded
    ? "bg-rose-500"
    : isNearLimit
      ? "bg-amber-500"
      : "bg-indigo-600";

  const showNewSiteAction = pathname === "/dashboard";

  return (
    <ToastProvider>
      <AppShell
        navItems={navItems}
        brandSubtitle="Customer Portal"
        brandHref="/dashboard"
        userLabel={user?.name || "Customer"}
        userSublabel={user?.email}
        onSignOut={handleSignOut}
        signingOut={signingOut}
        breadcrumbs={breadcrumbs}
        headerAction={
          showNewSiteAction ? (
            <Link
              href="/sites/new"
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
            >
              <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
              New Site
            </Link>
          ) : null
        }
        sidebarFooter={
          user ? (
            <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-[11px] text-slate-600">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                  <Globe
                    className="h-3.5 w-3.5 text-indigo-600"
                    aria-hidden="true"
                  />
                  Sites
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {meta.siteCount} / {user.maxSites}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-600">Storage</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      isExceeded
                        ? "text-rose-700"
                        : isNearLimit
                          ? "text-amber-800"
                          : "text-slate-900"
                    }`}
                  >
                    {formatGb(storageUsedMb)} / {formatGb(storageLimitMb)} GB
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    className={`h-full rounded-full transition-all ${barColor}`}
                    style={{ width: `${storagePct}%` }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
                <span className="text-slate-500">Renews</span>
                <span className="font-medium tabular-nums text-slate-800">
                  {formatShortDate(user.renewalDate)}
                </span>
              </div>
            </div>
          ) : null
        }
      >
        {children}
      </AppShell>
    </ToastProvider>
  );
}
