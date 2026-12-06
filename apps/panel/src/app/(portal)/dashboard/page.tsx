"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  Globe,
  HardDrive,
  Mail,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  UploadCloud,
} from "lucide-react";
import type { SiteRecord } from "@wpcloud/shared";
import { SitesTable } from "@/components/SitesTable";
import { useToast } from "@/components/ToastProvider";

interface PortalOverviewResponse {
  role: "customer";
  user: {
    id: string;
    email: string;
    name: string;
    maxSites: number;
    storageLimitMb: number;
    storageUsedMb: number;
    storageBreakdown: {
      sitesMb: number;
      databasesMb: number;
      mailMb: number;
      uploadsMb: number;
    };
    storageExceeded: boolean;
    billingCycleYears: number;
    renewalDate: string;
    autoRenew: boolean;
  };
  sites: SiteRecord[];
  vpsIpv4: string;
  portalDomain: string;
}

function formatGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0.0";
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(1) : gb.toFixed(2);
}

function formatRenewalDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function CustomerDashboardPage() {
  const { notify } = useToast();
  const [data, setData] = useState<PortalOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/overview");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load dashboard");
      setData(json);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Failed to load dashboard";
      setLoadError(msg);
      notify(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading your hosting dashboard...
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-200 bg-white p-8 shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-rose-600"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Unable to load your hosting dashboard
              </h2>
              <p className="mt-1 text-xs text-rose-700">
                {loadError || "An unexpected error occurred while fetching data."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { user, sites, vpsIpv4 } = data;
  const storagePct =
    user.storageLimitMb > 0
      ? Math.min(
          100,
          Math.round((user.storageUsedMb / user.storageLimitMb) * 100)
        )
      : 0;
  const isStorageExceeded = Boolean(
    user.storageExceeded ||
      (user.storageLimitMb > 0 && user.storageUsedMb > user.storageLimitMb)
  );
  const isNearLimit = !isStorageExceeded && storagePct >= 85;
  const barColor = isStorageExceeded
    ? "bg-rose-500"
    : isNearLimit
      ? "bg-amber-500"
      : "bg-indigo-600";
  const remainingSites = Math.max(0, user.maxSites - sites.length);

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Hosting Dashboard
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Deploy and manage your WordPress websites, SSL certificates, email
            accounts, and storage quota.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/sites/import"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <UploadCloud
              className="h-3.5 w-3.5 text-indigo-600"
              aria-hidden="true"
            />
            Import Site
          </Link>
          <Link
            href="/sites/new"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
            New Site
          </Link>
        </div>
      </div>

      {/* Storage Exceeded / Near-Limit Banners */}
      {isStorageExceeded ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 bg-rose-50 p-5 text-xs text-rose-950"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start gap-3">
              <ShieldAlert
                className="mt-0.5 h-5 w-5 shrink-0 text-rose-600"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2 className="text-sm font-bold text-rose-900">
                  Storage Limit Exceeded — Maintenance Mode Active
                </h2>
                <p className="leading-relaxed text-rose-800">
                  You are currently using{" "}
                  <strong className="font-mono">
                    {formatGb(user.storageUsedMb)} GB
                  </strong>{" "}
                  of your{" "}
                  <strong className="font-mono">
                    {formatGb(user.storageLimitMb)} GB
                  </strong>{" "}
                  limit. Your live WordPress websites are temporarily displaying
                  a 503 maintenance page while all files, databases, SSL
                  renewals, and email remain safe.
                </p>
                <p className="leading-relaxed text-rose-800">
                  Clear pending import uploads, remove unused mailboxes or sites
                  to bring usage below your limit (your sites will resume
                  automatically), or contact your hosting administrator to
                  upgrade storage.
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Link
                href="/account"
                className="inline-flex items-center rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-rose-600"
              >
                Clear Uploads &amp; Breakdown →
              </Link>
              <Link
                href="/mail-server"
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-800 transition hover:bg-rose-100/70"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                Manage Mailboxes
              </Link>
            </div>
          </div>
        </div>
      ) : isNearLimit ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <div>
              <div className="text-sm font-bold text-amber-900">
                Approaching Storage Quota ({storagePct}% used)
              </div>
              <p className="mt-0.5 leading-relaxed text-amber-800">
                You are using{" "}
                <strong className="font-mono">
                  {formatGb(user.storageUsedMb)} GB
                </strong>{" "}
                of{" "}
                <strong className="font-mono">
                  {formatGb(user.storageLimitMb)} GB
                </strong>
                . If your usage exceeds 100%, your WordPress sites will enter
                maintenance mode until space is freed or your plan is upgraded.
              </p>
            </div>
          </div>
          <Link
            href="/account"
            className="inline-flex shrink-0 items-center rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100"
          >
            Review Storage Breakdown →
          </Link>
        </div>
      ) : null}

      {/* Quota & Renewal Summary Strip */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Sites</span>
            <Globe className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {sites.length} / {user.maxSites}
            </span>
            <span className="text-xs text-slate-500">used</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            {remainingSites > 0
              ? `${remainingSites} site slot${remainingSites === 1 ? "" : "s"} available on your plan`
              : "Site limit reached — contact administrator to expand"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Storage</span>
            <HardDrive
              className={`h-4 w-4 ${
                isStorageExceeded
                  ? "text-rose-600"
                  : isNearLimit
                    ? "text-amber-600"
                    : "text-indigo-600"
              }`}
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-2xl font-bold tabular-nums ${
                isStorageExceeded ? "text-rose-700" : "text-slate-900"
              }`}
            >
              {formatGb(user.storageUsedMb)} / {formatGb(user.storageLimitMb)} GB
            </span>
            <span className="font-mono text-xs font-semibold tabular-nums text-slate-500">
              {storagePct}%
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all ${barColor}`}
              style={{ width: `${storagePct}%` }}
            />
          </div>
          <p className="mt-2 truncate text-[11px] text-slate-500">
            Sites {user.storageBreakdown.sitesMb} MB • DB{" "}
            {user.storageBreakdown.databasesMb} MB • Mail{" "}
            {user.storageBreakdown.mailMb} MB • Uploads{" "}
            {user.storageBreakdown.uploadsMb} MB
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Plan Renewal</span>
            <CalendarClock
              className="h-4 w-4 text-emerald-600"
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatRenewalDate(user.renewalDate)}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {user.autoRenew ? (
              <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                Auto-Renew ({user.billingCycleYears}y)
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                {user.billingCycleYears}-Year Term • Manual
              </span>
            )}
            <Link
              href="/account"
              className="text-[11px] font-semibold text-indigo-600 hover:underline"
            >
              Account details →
            </Link>
          </div>
        </div>
      </div>

      {/* Customer Sites Table */}
      <SitesTable
        role="customer"
        sites={sites}
        siteHrefPrefix="/sites"
        vpsIpv4={vpsIpv4}
        emptyActionHref="/sites/new"
        emptyImportHref="/sites/import"
      />
    </div>
  );
}
