"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  FolderTree,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";

interface ServerAuditOverview {
  sites: { id: string }[];
  metrics: {
    wpcloudRoot: string;
    isDryRun: boolean;
    services: {
      name: string;
      description: string;
      status: "active" | "inactive";
    }[];
  };
  externalNginx: {
    externalDomains: string[];
    confFiles: string[];
  };
  auditLog: {
    id: string;
    timestamp: string;
    action: string;
    binary: string;
    args: string[];
    dryRun: boolean;
    exitCode: number;
    stdout: string;
  }[];
}

export default function AdminServerAuditPage() {
  const { notify } = useToast();
  const [data, setData] = useState<ServerAuditOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/overview");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load audit data");
      setData(json);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Failed to load server audit";
      setLoadError(msg);
      notify(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading Server &amp; Safety Audit...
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
                Unable to load Server &amp; Safety Audit
              </h2>
              <p className="mt-1 text-xs text-rose-700">
                {loadError || "An unexpected error occurred while fetching data."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAudit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Server &amp; Safety Audit
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Non-interference guarantees inside{" "}
            <code className="font-mono text-indigo-700">/opt/wpcloud</code>,
            external Nginx protection, systemd health, and root agent command
            logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAudit()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Protected External Nginx Vhosts */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <ShieldCheck
              className="h-4 w-4 text-emerald-600"
              aria-hidden="true"
            />
            Protected External Nginx Vhosts
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Non-WPCloud vhosts in <code className="font-mono">sites-enabled/*</code>{" "}
            remain strictly untouched:
          </p>
          {data.externalNginx.externalDomains.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">
              No external domains detected.
            </p>
          ) : (
            <ul className="mt-3 space-y-1.5 font-mono text-xs text-slate-800">
              {data.externalNginx.externalDomains.map((dom) => (
                <li
                  key={dom}
                  className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2"
                >
                  <span className="truncate">{dom}</span>
                  <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    Untouched
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Active Systemd Services */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <Activity className="h-4 w-4 text-indigo-600" aria-hidden="true" />
            Active Systemd Services
          </div>
          <ul className="mt-3 space-y-1.5 text-xs">
            {data.metrics.services.map((svc) => (
              <li
                key={svc.name}
                className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2"
              >
                <div>
                  <div className="font-mono font-semibold text-slate-800">
                    {svc.name}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {svc.description}
                  </div>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    svc.status === "active"
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {svc.status}
                </span>
              </li>
            ))}
          </ul>
        </div>

        {/* /opt/wpcloud Layout */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
              <FolderTree
                className="h-4 w-4 text-violet-600"
                aria-hidden="true"
              />
              /opt/wpcloud Layout
            </div>
            {data.metrics.isDryRun && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                Dry-Run Mode
              </span>
            )}
          </div>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-slate-900 p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
            {`/opt/wpcloud/
├─ app/          (Panel + Agent)
├─ config/       (Panel domain config)
├─ data/uploads/ (Owner-isolated uploads)
├─ sites/        (${data.sites.length} WordPress sites)
├─ nginx/sites/  (Automated .conf files)
├─ php/8.1..8.3/ (Per-site FPM pools)
├─ mail/         (Maildirs + DKIM + ACME)
└─ backups/      (Pre-delete snapshots)`}
          </pre>
        </div>
      </div>

      {/* Privileged Root Agent Command Audit Log */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Command Audit Log (<code className="font-mono text-xs text-indigo-600">execFile</code>)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Every system command runs via strict allowlisted binaries with no
              shell interpolation.
            </p>
          </div>
        </div>

        {data.auditLog.length === 0 ? (
          <p className="mt-6 text-center text-xs text-slate-500">
            No agent commands executed yet in this runtime session.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {data.auditLog.slice(0, 25).map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-4 py-2.5 font-mono text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Terminal
                    className="h-3.5 w-3.5 shrink-0 text-indigo-600"
                    aria-hidden="true"
                  />
                  <span className="truncate font-semibold text-slate-900">
                    {entry.binary} {entry.args.join(" ")}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11px] text-slate-500">
                  <span>{entry.action}</span>
                  <span>•</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-semibold ${
                      entry.exitCode === 0
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-rose-50 text-rose-700"
                    }`}
                  >
                    exit {entry.exitCode}
                  </span>
                  <span>•</span>
                  <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

