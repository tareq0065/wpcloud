"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Globe,
  HardDrive,
  Mail,
  PlusCircle,
  RefreshCw,
  Server,
  Settings,
  UploadCloud,
  UserPlus,
  Users,
} from "lucide-react";
import type { AgentJob, SiteRecord } from "@wpcloud/shared";
import type { AdminCustomerRecord } from "@/components/UsersManager";
import { useToast } from "@/components/ToastProvider";

interface OverviewData {
  settings: {
    vpsIpv4: string;
    adminDomain: string;
    portalDomain: string;
  };
  sites: SiteRecord[];
  users: AdminCustomerRecord[];
  jobs: AgentJob[];
  metrics: {
    ubuntuRelease: string;
    nodeVersion: string;
    cpuLoadPercent: number;
    memUsedMb: number;
    memTotalMb: number;
    diskUsedGb: number;
    diskTotalGb: number;
    diskFreeGb?: number;
  };
  externalNginx: {
    externalDomains: string[];
  };
}

export default function AdminOverviewPage() {
  const { notify } = useToast();
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/overview");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load overview");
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
    void loadOverview();
  }, [loadOverview]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading server overview...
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
                Unable to load platform overview
              </h2>
              <p className="mt-1 text-xs text-rose-700">
                {loadError || "An unexpected error occurred while fetching data."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const adminSites = data.sites.filter(
    (s) => (s.ownerId || "admin") === "admin"
  );
  const customerSites = data.sites.filter(
    (s) => (s.ownerId || "admin") !== "admin"
  );
  const renewalAttentionCount = data.users.filter(
    (u) =>
      u.renewalStatus === "expiring_soon" || u.renewalStatus === "expired"
  ).length;
  const overQuotaCustomers = data.users.filter((u) => u.storageExceeded);
  const maintenanceSites = data.sites.filter(
    (s) => s.maintenanceReason === "storage_exceeded"
  );
  const userNameMap = new Map(data.users.map((u) => [u.id, u.name]));

  const diskFreeGb =
    data.metrics.diskFreeGb ??
    Number((data.metrics.diskTotalGb - data.metrics.diskUsedGb).toFixed(1));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Platform Overview
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Monitor VPS capacity, admin &amp; customer sites, annual renewals,
            and recent provisioning activity.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {/* Compact Server Resource Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 font-mono font-medium text-slate-700">
            <Server className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            {data.metrics.ubuntuRelease}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 font-mono font-medium text-indigo-700">
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            CPU {data.metrics.cpuLoadPercent}% • RAM{" "}
            {Math.round(data.metrics.memUsedMb / 1024)}/
            {Math.round(data.metrics.memTotalMb / 1024)} GB
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 font-mono font-medium text-slate-700">
            <HardDrive className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
            Disk {data.metrics.diskUsedGb}/{data.metrics.diskTotalGb} GB ({diskFreeGb} GB free)
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 font-mono font-medium text-emerald-700">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Node {data.metrics.nodeVersion}
          </span>
        </div>

        <div className="text-xs text-slate-500">
          {data.externalNginx.externalDomains.length} external Nginx vhost(s)
          protected
        </div>
      </div>

      {/* 4 Clean Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          href="/admin/sites"
          className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs transition hover:border-indigo-200"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Admin Sites</span>
            <Globe className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {adminSites.length}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {adminSites.filter((s) => s.status === "running").length} running
            </span>
            <span className="font-semibold text-indigo-600 group-hover:underline">
              View →
            </span>
          </div>
        </Link>

        <Link
          href="/admin/sites"
          className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs transition hover:border-indigo-200"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Customer Sites</span>
            <Globe className="h-4 w-4 text-violet-600" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {customerSites.length}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>Across {data.users.length} customer(s)</span>
            <span className="font-semibold text-indigo-600 group-hover:underline">
              Inspect →
            </span>
          </div>
        </Link>

        <Link
          href="/admin/users"
          className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs transition hover:border-indigo-200"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Customers &amp; Renewals</span>
            <Users className="h-4 w-4 text-emerald-600" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {data.users.length}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px]">
            <span
              className={
                renewalAttentionCount > 0
                  ? "font-semibold text-amber-700"
                  : "text-slate-500"
              }
            >
              {renewalAttentionCount > 0
                ? `${renewalAttentionCount} need renewal`
                : "All plans active"}
            </span>
            <span className="font-semibold text-indigo-600 group-hover:underline">
              Manage →
            </span>
          </div>
        </Link>

        <Link
          href="/admin/users"
          className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs transition hover:border-indigo-200"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Storage Alerts</span>
            <AlertTriangle
              className={`h-4 w-4 ${
                overQuotaCustomers.length > 0
                  ? "text-rose-600"
                  : "text-slate-400"
              }`}
              aria-hidden="true"
            />
          </div>
          <div
            className={`mt-2 text-2xl font-bold tabular-nums ${
              overQuotaCustomers.length > 0 ? "text-rose-700" : "text-slate-900"
            }`}
          >
            {overQuotaCustomers.length}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px]">
            <span className="text-slate-500">
              {maintenanceSites.length} site(s) in 503 maintenance
            </span>
            <span className="font-semibold text-indigo-600 group-hover:underline">
              Review →
            </span>
          </div>
        </Link>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          {
            href: "/admin/sites/new",
            label: "Create Site",
            icon: <PlusCircle className="h-4 w-4 text-indigo-600" aria-hidden="true" />,
          },
          {
            href: "/admin/sites/import",
            label: "Import Site",
            icon: <UploadCloud className="h-4 w-4 text-indigo-600" aria-hidden="true" />,
          },
          {
            href: "/admin/users",
            label: "Customers",
            icon: <UserPlus className="h-4 w-4 text-indigo-600" aria-hidden="true" />,
          },
          {
            href: "/admin/mail",
            label: "Mail Server",
            icon: <Mail className="h-4 w-4 text-indigo-600" aria-hidden="true" />,
          },
          {
            href: "/admin/settings",
            label: "Panel Domains & SSL",
            icon: <Settings className="h-4 w-4 text-indigo-600" aria-hidden="true" />,
          },
        ].map((action) => (
          <Link
            key={action.href}
            href={action.href}
            className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-xs font-semibold text-slate-800 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-50/40"
          >
            <span className="flex items-center gap-2">
              {action.icon}
              <span>{action.label}</span>
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          </Link>
        ))}
      </div>

      {/* Recent Sites & Recent Jobs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Sites
            </h2>
            <Link
              href="/admin/sites"
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              View all ({data.sites.length}) →
            </Link>
          </div>
          {data.sites.length === 0 ? (
            <p className="mt-6 text-center text-xs text-slate-500">
              No WordPress sites provisioned yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100">
              {data.sites.slice(0, 5).map((site) => {
                const ownerLabel =
                  (site.ownerId || "admin") === "admin"
                    ? "Admin"
                    : userNameMap.get(site.ownerId || "") || "Customer";
                return (
                  <li
                    key={site.id}
                    className="flex items-center justify-between gap-3 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <Link
                        href={`/admin/sites/${site.id}`}
                        className="truncate font-semibold text-slate-900 hover:text-indigo-600"
                      >
                        {site.domain}
                      </Link>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {ownerLabel} • PHP {site.phpVersion} • {site.diskUsageMb} MB
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {site.maintenanceReason === "storage_exceeded" ? (
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                          Maintenance
                        </span>
                      ) : (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            site.sslEnabled
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          {site.sslEnabled ? "HTTPS" : "HTTP"}
                        </span>
                      )}
                      <Link
                        href={`/admin/sites/${site.id}`}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Manage
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Provisioning Jobs
            </h2>
            <Link
              href="/admin/server"
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Audit log →
            </Link>
          </div>
          {data.jobs.length === 0 ? (
            <p className="mt-6 text-center text-xs text-slate-500">
              No provisioning jobs recorded yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100">
              {data.jobs.slice(0, 5).map((job) => (
                <li
                  key={job.id}
                  className="flex items-center justify-between gap-3 py-3 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {job.status === "completed" ? (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-emerald-600"
                        aria-hidden="true"
                      />
                    ) : job.status === "running" ? (
                      <RefreshCw
                        className="h-4 w-4 shrink-0 animate-spin text-indigo-600"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        className="h-4 w-4 shrink-0 text-rose-600"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-900">
                        {job.title}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                        {job.targetDomain} •{" "}
                        {new Date(job.createdAt).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                      job.status === "completed"
                        ? "bg-emerald-50 text-emerald-700"
                        : job.status === "running"
                          ? "bg-indigo-50 text-indigo-700"
                          : "bg-rose-50 text-rose-700"
                    }`}
                  >
                    {job.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

