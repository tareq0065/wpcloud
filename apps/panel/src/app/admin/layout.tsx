"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  FolderTree,
  Globe,
  Layers,
  Mail,
  PlusCircle,
  RefreshCw,
  Settings,
  UploadCloud,
  Users,
} from "lucide-react";
import {
  AppShell,
  type AppShellBreadcrumb,
  type AppShellNavItem,
} from "@/components/AppShell";
import { ToastProvider } from "@/components/ToastProvider";

interface AdminShellMeta {
  username: string;
  vpsIpv4: string;
  siteCount: number;
  userCount: number;
  mailboxCount: number;
  siteDomains: Record<string, string>;
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "/admin";
  const router = useRouter();
  const isLoginRoute = pathname === "/admin/login";

  const [authState, setAuthState] = useState<
    "checking" | "authenticated" | "unauthenticated"
  >(isLoginRoute ? "authenticated" : "checking");
  const [signingOut, setSigningOut] = useState(false);
  const [meta, setMeta] = useState<AdminShellMeta>({
    username: "admin",
    vpsIpv4: "",
    siteCount: 0,
    userCount: 0,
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
        username: data.settings?.adminUsername || "admin",
        vpsIpv4: data.settings?.vpsIpv4 || "",
        siteCount: (data.sites || []).length,
        userCount: (data.users || []).length,
        mailboxCount: (data.mailServer?.mailboxes || []).length,
        siteDomains: domainMap,
      });
    } catch {
      // ignore transient metadata refresh failures
    }
  }, []);

  useEffect(() => {
    if (isLoginRoute) {
      setAuthState("authenticated");
      return;
    }

    let cancelled = false;
    async function verifyAdminAuth() {
      try {
        const res = await fetch("/api/admin/auth");
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.authenticated) {
          setAuthState("unauthenticated");
          router.replace("/admin/login");
          return;
        }
        setAuthState("authenticated");
        if (data.username) {
          setMeta((prev) => ({ ...prev, username: data.username }));
        }
        void refreshMeta();
      } catch {
        if (!cancelled) {
          setAuthState("unauthenticated");
          router.replace("/admin/login");
        }
      }
    }

    void verifyAdminAuth();
    return () => {
      cancelled = true;
    };
  }, [isLoginRoute, pathname, router, refreshMeta]);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/admin/auth", { method: "DELETE" });
    } finally {
      setSigningOut(false);
      router.replace("/admin/login");
      router.refresh();
    }
  }

  const navItems: AppShellNavItem[] = useMemo(
    () => [
      {
        href: "/admin",
        label: "Dashboard",
        icon: <Layers className="h-4 w-4" />,
        exact: true,
      },
      {
        href: "/admin/sites",
        label: "Sites",
        icon: <Globe className="h-4 w-4" />,
        badge: meta.siteCount,
      },
      {
        href: "/admin/sites/new",
        label: "Create Site",
        icon: <PlusCircle className="h-4 w-4" />,
      },
      {
        href: "/admin/sites/import",
        label: "Import Site",
        icon: <UploadCloud className="h-4 w-4" />,
      },
      {
        href: "/admin/users",
        label: "Customers",
        icon: <Users className="h-4 w-4" />,
        badge: meta.userCount,
      },
      {
        href: "/admin/mail",
        label: "Mail Server",
        icon: <Mail className="h-4 w-4" />,
        badge: meta.mailboxCount,
      },
      {
        href: "/admin/server",
        label: "Server & Audit",
        icon: <FolderTree className="h-4 w-4" />,
      },
      {
        href: "/admin/settings",
        label: "Settings",
        icon: <Settings className="h-4 w-4" />,
      },
    ],
    [meta.siteCount, meta.userCount, meta.mailboxCount]
  );

  const breadcrumbs: AppShellBreadcrumb[] = useMemo(() => {
    if (pathname === "/admin") {
      return [{ label: "Admin" }, { label: "Dashboard" }];
    }
    if (pathname === "/admin/sites") {
      return [{ label: "Admin", href: "/admin" }, { label: "Sites" }];
    }
    if (pathname === "/admin/sites/new") {
      return [
        { label: "Admin", href: "/admin" },
        { label: "Sites", href: "/admin/sites" },
        { label: "Create Site" },
      ];
    }
    if (pathname === "/admin/sites/import") {
      return [
        { label: "Admin", href: "/admin" },
        { label: "Sites", href: "/admin/sites" },
        { label: "Import Site" },
      ];
    }
    if (pathname.startsWith("/admin/sites/")) {
      const id = pathname.slice("/admin/sites/".length).split("/")[0];
      return [
        { label: "Admin", href: "/admin" },
        { label: "Sites", href: "/admin/sites" },
        { label: meta.siteDomains[id] || "Site Workspace" },
      ];
    }
    if (pathname === "/admin/users") {
      return [{ label: "Admin", href: "/admin" }, { label: "Customers" }];
    }
    if (pathname === "/admin/mail") {
      return [{ label: "Admin", href: "/admin" }, { label: "Mail Server" }];
    }
    if (pathname === "/admin/server") {
      return [{ label: "Admin", href: "/admin" }, { label: "Server & Audit" }];
    }
    if (pathname === "/admin/settings") {
      return [{ label: "Admin", href: "/admin" }, { label: "Settings" }];
    }
    return [{ label: "Admin", href: "/admin" }];
  }, [pathname, meta.siteDomains]);

  if (isLoginRoute) {
    return <ToastProvider>{children}</ToastProvider>;
  }

  if (authState !== "authenticated") {
    return (
      <ToastProvider>
        <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB]">
          <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Verifying admin session...
          </div>
        </div>
      </ToastProvider>
    );
  }

  const showNewSiteHeaderAction =
    pathname === "/admin" || pathname === "/admin/sites";

  return (
    <ToastProvider>
      <AppShell
        navItems={navItems}
        brandSubtitle="Admin Console"
        brandHref="/admin"
        userLabel={meta.username}
        userSublabel="Server Administrator"
        onSignOut={handleSignOut}
        signingOut={signingOut}
        breadcrumbs={breadcrumbs}
        headerAction={
          showNewSiteHeaderAction ? (
            <Link
              href="/admin/sites/new"
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
            >
              <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
              New Site
            </Link>
          ) : null
        }
        sidebarFooter={
          <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600">
            <span>VPS IPv4</span>
            <span className="font-mono font-semibold text-slate-800">
              {meta.vpsIpv4 || "Unconfigured"}
            </span>
          </div>
        }
      >
        {children}
      </AppShell>
    </ToastProvider>
  );
}

