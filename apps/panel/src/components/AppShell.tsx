"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, Cloud, LogOut, Menu, X } from "lucide-react";

export interface AppShellNavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: string | number;
  exact?: boolean;
}

export interface AppShellBreadcrumb {
  label: string;
  href?: string;
}

interface AppShellProps {
  navItems: AppShellNavItem[];
  brandSubtitle?: string;
  brandHref?: string;
  userLabel?: string;
  userSublabel?: string;
  onSignOut: () => void | Promise<void>;
  signingOut?: boolean;
  breadcrumbs?: AppShellBreadcrumb[];
  pageTitle?: string;
  headerAction?: React.ReactNode;
  sidebarFooter?: React.ReactNode;
  statusPill?: React.ReactNode;
  children: React.ReactNode;
}

function resolveActiveHref(
  pathname: string,
  navItems: AppShellNavItem[]
): string | null {
  let bestHref: string | null = null;
  for (const item of navItems) {
    const exactMatch = pathname === item.href;
    const prefixMatch =
      !item.exact &&
      item.href !== "/" &&
      pathname.startsWith(`${item.href}/`);

    if (exactMatch || prefixMatch) {
      if (!bestHref || item.href.length > bestHref.length) {
        bestHref = item.href;
      }
    }
  }
  return bestHref;
}

export function AppShell({
  navItems,
  brandSubtitle = "Control Panel",
  brandHref = "/admin",
  userLabel = "admin",
  userSublabel,
  onSignOut,
  signingOut = false,
  breadcrumbs,
  pageTitle,
  headerAction,
  sidebarFooter,
  statusPill,
  children,
}: AppShellProps) {
  const pathname = usePathname() || "/";
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerDialogRef = useRef<HTMLDialogElement | null>(null);
  const drawerId = useId();

  const activeHref = useMemo(
    () => resolveActiveHref(pathname, navItems),
    [pathname, navItems]
  );

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const dialog = drawerDialogRef.current;
    if (!dialog) return;
    if (mobileOpen && !dialog.open) {
      dialog.showModal();
    } else if (!mobileOpen && dialog.open) {
      dialog.close();
    }
  }, [mobileOpen]);

  useEffect(() => {
    const dialog = drawerDialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      setMobileOpen(false);
    };
    const handleBackdropClick = (e: MouseEvent) => {
      if (e.target === dialog) {
        dialog.close();
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("click", handleBackdropClick);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("click", handleBackdropClick);
    };
  }, []);

  const renderSidebarInner = (isMobile: boolean) => (
    <div className="flex h-full flex-col justify-between bg-white px-4 py-5">
      <div className="space-y-6">
        <div className="flex items-center justify-between px-2">
          <Link
            href={brandHref}
            onClick={() => isMobile && setMobileOpen(false)}
            className="flex items-center gap-2.5 rounded-lg"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm shadow-indigo-500/20">
              <Cloud className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight text-slate-900">
                WPCloud
              </div>
              <div className="text-[11px] font-medium text-slate-500">
                {brandSubtitle}
              </div>
            </div>
          </Link>

          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <nav aria-label={isMobile ? "Mobile primary" : "Primary"}>
          <ul className="space-y-1">
            {navItems.map((item) => {
              const isActive = activeHref === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => isMobile && setMobileOpen(false)}
                    className={`flex items-center justify-between rounded-xl px-3 py-2.5 text-[13px] font-medium transition ${
                      isActive
                        ? "bg-indigo-50/90 font-semibold text-indigo-700 ring-1 ring-indigo-600/15"
                        : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <span
                        className={
                          isActive ? "text-indigo-600" : "text-slate-400"
                        }
                        aria-hidden="true"
                      >
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </span>
                    {item.badge !== undefined && item.badge !== "" && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                          isActive
                            ? "bg-indigo-100 text-indigo-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        {sidebarFooter}

        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-800">
              {userLabel}
            </div>
            {userSublabel && (
              <div className="truncate text-[11px] text-slate-500">
                {userSublabel}
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void onSignOut()}
            title="Sign out"
            aria-label={`Sign out (${userLabel})`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );

  const activeNavLabel =
    navItems.find((i) => i.href === activeHref)?.label || "WPCloud";

  return (
    <div className="flex min-h-screen bg-[#FAFAFB] text-slate-900">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg"
      >
        Skip to main content
      </a>

      {/* Desktop persistent sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200/80 bg-white lg:sticky lg:top-0 lg:block lg:h-screen lg:overflow-y-auto">
        {renderSidebarInner(false)}
      </aside>

      {/* Mobile accessible modal drawer */}
      <dialog
        ref={drawerDialogRef}
        id={drawerId}
        aria-label="Navigation menu"
        className="m-0 h-dvh max-h-dvh w-72 max-w-[82vw] border-r border-slate-200 bg-white p-0 shadow-2xl open:block lg:hidden"
      >
        {renderSidebarInner(true)}
      </dialog>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileOpen}
              aria-controls={drawerId}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>

            {breadcrumbs && breadcrumbs.length > 0 ? (
              <nav aria-label="Breadcrumb" className="min-w-0">
                <ol className="flex items-center gap-1.5 text-sm">
                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <li
                        key={`${crumb.label}-${idx}`}
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        {idx > 0 && (
                          <ChevronRight
                            className="h-3.5 w-3.5 shrink-0 text-slate-400"
                            aria-hidden="true"
                          />
                        )}
                        {crumb.href && !isLast ? (
                          <Link
                            href={crumb.href}
                            className="truncate font-medium text-slate-500 transition hover:text-slate-900"
                          >
                            {crumb.label}
                          </Link>
                        ) : (
                          <span
                            aria-current={isLast ? "page" : undefined}
                            className="truncate font-semibold text-slate-900"
                          >
                            {crumb.label}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </nav>
            ) : (
              <span className="truncate text-sm font-semibold text-slate-900">
                {pageTitle || activeNavLabel}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            {statusPill}
            {headerAction}
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

