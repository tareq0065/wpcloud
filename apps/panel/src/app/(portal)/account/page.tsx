"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Eye,
  EyeOff,
  FileArchive,
  HardDrive,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Trash2,
  User,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";

interface PendingUploadFile {
  name: string;
  sizeBytes: number;
  sizeMb: number;
  updatedAt: string;
}

interface AccountResponse {
  user: {
    id: string;
    email: string;
    name: string;
    role: "customer";
    status: "active" | "suspended";
    maxSites: number;
    storageLimitMb: number;
    storageUsedMb: number;
    storageExceeded: boolean;
    storageLastCheckedAt?: string;
    billingCycleYears: number;
    renewalDate: string;
    autoRenew: boolean;
  };
  limits: {
    maxSites: number;
    sitesUsed: number;
    domainsUsed: number;
    mailDomainsUsed: number;
    mailboxesUsed: number;
    storageLimitMb: number;
    storageUsedMb: number;
    storageExceeded: boolean;
  };
  renewal: {
    billingCycleYears: number;
    renewalDate: string;
    autoRenew: boolean;
    status: "active" | "expiring_soon" | "expired" | "suspended";
  };
  storageBreakdown: {
    sitesMb: number;
    databasesMb: number;
    mailMb: number;
    uploadsMb: number;
  };
  pendingUploads: {
    files: PendingUploadFile[];
    totalBytes: number;
    totalMb: number;
  };
}

function formatGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0.0";
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(1) : gb.toFixed(2);
}

function formatFileSize(bytes: number, sizeMb: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${sizeMb} MB`;
}

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function CustomerAccountPage() {
  const { notify } = useToast();
  const [account, setAccount] = useState<AccountResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [clearingUploads, setClearingUploads] = useState<string | null>(null);

  // Change Password form
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordSuccess, setPasswordSuccess] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/account");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load account");
      setAccount(data);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Failed to load account details";
      setLoadError(msg);
      notify(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  async function handleClearUploads(fileName?: string) {
    const wasExceeded = Boolean(
      account?.limits.storageExceeded ||
        (account &&
          account.limits.storageLimitMb > 0 &&
          account.limits.storageUsedMb > account.limits.storageLimitMb)
    );
    setClearingUploads(fileName || "__all__");
    try {
      const url = fileName
        ? `/api/account?fileName=${encodeURIComponent(fileName)}`
        : "/api/account";
      const res = await fetch(url, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to clear pending uploads");
      }

      const nowExceeded = Boolean(data.user?.storageExceeded);
      if (wasExceeded && !nowExceeded) {
        notify(
          "Pending uploads cleared! Your storage is back within quota and sites have exited maintenance mode."
        );
      } else if (fileName) {
        notify(`Removed pending upload ${fileName}`);
      } else {
        notify("Cleared all pending uploads and reclaimed disk space.");
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("wpcloud:portal-refresh"));
      }
      await loadAccount();
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Failed to clear pending uploads",
        "error"
      );
    } finally {
      setClearingUploads(null);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPasswordError("");
    setPasswordSuccess("");

    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      const res = await fetch("/api/auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "change_password",
          currentPassword,
          newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Password update failed");

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess("Your portal password has been updated.");
      notify("Updated your portal password.");
    } catch (err: unknown) {
      setPasswordError(
        err instanceof Error ? err.message : "Password update failed"
      );
    } finally {
      setSavingPassword(false);
    }
  }

  if (loading && !account) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading account &amp; storage breakdown...
        </div>
      </div>
    );
  }

  if (!account) {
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
                Unable to load account details
              </h2>
              <p className="mt-1 text-xs text-rose-700">
                {loadError || "An unexpected error occurred while fetching data."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAccount()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { user, limits, renewal, storageBreakdown, pendingUploads } = account;
  const storagePct =
    limits.storageLimitMb > 0
      ? Math.min(
          100,
          Math.round((limits.storageUsedMb / limits.storageLimitMb) * 100)
        )
      : 0;
  const isExceeded = Boolean(
    limits.storageExceeded ||
      (limits.storageLimitMb > 0 && limits.storageUsedMb > limits.storageLimitMb)
  );
  const isNearLimit = !isExceeded && storagePct >= 85;
  const barColor = isExceeded
    ? "bg-rose-500"
    : isNearLimit
      ? "bg-amber-500"
      : "bg-indigo-600";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Account, Plan &amp; Security
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            View your hosting plan limits, annual renewal schedule, storage
            breakdown, pending uploads, and password settings.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAccount()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh Usage
        </button>
      </div>

      {/* Over Quota Alert */}
      {isExceeded && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-rose-300 bg-rose-50 px-5 py-4 text-xs text-rose-950"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert
              className="mt-0.5 h-5 w-5 shrink-0 text-rose-600"
              aria-hidden="true"
            />
            <div>
              <div className="text-sm font-bold text-rose-900">
                Storage Limit Exceeded — Sites in Maintenance Mode
              </div>
              <p className="mt-0.5 leading-relaxed text-rose-800">
                Clearing pending import uploads below or removing unused
                mailboxes/sites immediately recalculates your storage and
                restores your websites when usage drops below{" "}
                <strong className="font-mono">
                  {formatGb(limits.storageLimitMb)} GB
                </strong>
                .
              </p>
            </div>
          </div>
          {pendingUploads.files.length > 0 && (
            <button
              type="button"
              disabled={clearingUploads !== null}
              onClick={() => void handleClearUploads()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-600 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {clearingUploads === "__all__"
                ? "Clearing Uploads..."
                : "Clear Pending Uploads"}
            </button>
          )}
        </div>
      )}

      {/* Account Summary & Plan Renewal */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-indigo-600" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Account Summary
              </h2>
            </div>
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-emerald-700">
              {user.status}
            </span>
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Customer Name
              </dt>
              <dd className="mt-1 text-xs font-semibold text-slate-900">
                {user.name}
              </dd>
            </div>

            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Account Email
              </dt>
              <dd className="mt-1 truncate font-mono text-xs font-semibold text-slate-900">
                {user.email}
              </dd>
            </div>

            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Site &amp; Domain Limit
              </dt>
              <dd className="mt-1 text-xs font-semibold tabular-nums text-slate-900">
                {limits.sitesUsed} / {limits.maxSites} sites
                <div className="mt-0.5 font-normal text-[11px] text-slate-500">
                  {limits.domainsUsed} unique domain(s) •{" "}
                  {limits.mailboxesUsed} mailbox(es)
                </div>
              </dd>
            </div>

            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <dt className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <CalendarClock className="h-3 w-3" aria-hidden="true" />
                Annual Renewal
              </dt>
              <dd className="mt-1 text-xs font-semibold tabular-nums text-slate-900">
                {formatDate(renewal.renewalDate)}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-normal">
                  <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                    {renewal.billingCycleYears}-Year Cycle
                  </span>
                  {renewal.autoRenew ? (
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                      Auto-Renew Enabled
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      Manual Renewal
                    </span>
                  )}
                </div>
              </dd>
            </div>
          </dl>

          <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
            Need more WordPress sites, storage capacity, or a billing cycle
            update? Contact your hosting administrator.
          </p>
        </div>

        {/* Change Password Card */}
        <form
          onSubmit={handleChangePassword}
          className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-600" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Change Password
              </h2>
            </div>
            <button
              type="button"
              aria-pressed={showPasswords}
              onClick={() => setShowPasswords((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              {showPasswords ? (
                <>
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> Hide
                </>
              ) : (
                <>
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Show
                </>
              )}
            </button>
          </div>

          {passwordError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {passwordError}
            </div>
          )}

          {passwordSuccess && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
            >
              <CheckCircle2
                className="h-4 w-4 shrink-0 text-emerald-600"
                aria-hidden="true"
              />
              {passwordSuccess}
            </div>
          )}

          <div>
            <label
              htmlFor="acct-cur-pass"
              className="block text-xs font-semibold text-slate-700"
            >
              Current Password
            </label>
            <input
              id="acct-cur-pass"
              name="currentPassword"
              type={showPasswords ? "text" : "password"}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="acct-new-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                New Password (min 8 chars)
              </label>
              <input
                id="acct-new-pass"
                name="newPassword"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="acct-conf-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                Confirm New Password
              </label>
              <input
                id="acct-conf-pass"
                name="confirmPassword"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingPassword}
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
          >
            {savingPassword ? "Updating Password..." : "Update Password"}
          </button>
        </form>
      </div>

      {/* Storage Breakdown & Pending Uploads */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <HardDrive
                className="h-4 w-4 text-indigo-600"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold text-slate-900">
                Storage Usage Breakdown
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Combined disk usage across your WordPress sites, MariaDB
              databases, hosted email, and temporary import uploads.
            </p>
          </div>

          <div className="text-right">
            <div
              className={`font-mono text-sm font-bold tabular-nums ${
                isExceeded ? "text-rose-700" : "text-slate-900"
              }`}
            >
              {formatGb(limits.storageUsedMb)} / {formatGb(limits.storageLimitMb)}{" "}
              GB ({storagePct}%)
            </div>
            {user.storageLastCheckedAt && (
              <div className="mt-0.5 text-[11px] text-slate-400">
                Checked {new Date(user.storageLastCheckedAt).toLocaleString()}
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full transition-all ${barColor}`}
            style={{ width: `${storagePct}%` }}
          />
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            {
              label: "WordPress Sites",
              value: `${storageBreakdown.sitesMb} MB`,
              hint: "Site roots & wp-content",
            },
            {
              label: "MariaDB Databases",
              value: `${storageBreakdown.databasesMb} MB`,
              hint: "Site SQL tables",
            },
            {
              label: "Email & Mailboxes",
              value: `${storageBreakdown.mailMb} MB`,
              hint: "Maildirs & attachments",
            },
            {
              label: "Pending Uploads",
              value: `${storageBreakdown.uploadsMb} MB`,
              hint: "Import archive staging",
            },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {item.label}
              </div>
              <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
                {item.value}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {item.hint}
              </div>
            </div>
          ))}
        </div>

        {/* Pending Uploads Section */}
        <div className="mt-6 border-t border-slate-100 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Pending Import Uploads ({pendingUploads.files.length})
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Uploaded archives and SQL dumps waiting in your staging folder (
                <span className="font-mono">{pendingUploads.totalMb} MB</span>
                ). Clearing old uploads immediately reclaims quota.
              </p>
            </div>

            <button
              type="button"
              disabled={
                pendingUploads.files.length === 0 || clearingUploads !== null
              }
              onClick={() => void handleClearUploads()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {clearingUploads === "__all__"
                ? "Clearing..."
                : "Clear Pending Uploads"}
            </button>
          </div>

          {pendingUploads.files.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-xs text-slate-500">
              No pending import archives or SQL dumps in your staging folder.
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200/80">
              {pendingUploads.files.map((file) => (
                <li
                  key={file.name}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileArchive
                      className="h-4 w-4 shrink-0 text-indigo-600"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="truncate font-mono font-semibold text-slate-900">
                        {file.name}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {formatFileSize(file.sizeBytes, file.sizeMb)} • Uploaded{" "}
                        {new Date(file.updatedAt).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={clearingUploads !== null}
                    onClick={() => void handleClearUploads(file.name)}
                    aria-label={`Remove pending upload ${file.name}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    {clearingUploads === file.name ? "Removing..." : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {isNearLimit && !isExceeded && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle
            className="h-4 w-4 shrink-0 text-amber-600"
            aria-hidden="true"
          />
          <span>
            You are using {storagePct}% of your storage quota. Consider clearing
            unused backups or contacting your administrator to expand storage.
          </span>
        </div>
      )}
    </div>
  );
}
