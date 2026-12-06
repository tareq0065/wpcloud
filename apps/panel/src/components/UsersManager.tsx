"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { NativeModalDialog } from "./NativeModalDialog";
import { useToast } from "./ToastProvider";

export interface AdminCustomerRecord {
  id: string;
  email: string;
  name: string;
  role: "customer";
  status: "active" | "suspended";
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
  storageLastCheckedAt?: string;
  billingCycleYears: number;
  renewalDate: string;
  autoRenew: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  siteCount: number;
  mailDomainCount: number;
  mailboxCount: number;
  renewalStatus: "active" | "expiring_soon" | "expired" | "suspended";
}

function formatGb(mb: number): string {
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(1) : gb.toFixed(2);
}

function toDateInputValue(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

function generateStrongPassword(): string {
  const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#%";
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

type StatusFilter = "all" | "active" | "attention" | "suspended" | "over_quota";

export function UsersManager() {
  const { notify } = useToast();
  const [users, setUsers] = useState<AdminCustomerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Modal 1: Add Customer
  const [addOpen, setAddOpen] = useState(false);
  const [addEmail, setAddEmail] = useState("");
  const [addName, setAddName] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [addMaxSites, setAddMaxSites] = useState(2);
  const [addStorageGb, setAddStorageGb] = useState(20);
  const [addBillingYears, setAddBillingYears] = useState(1);
  const [addRenewalDate, setAddRenewalDate] = useState("");
  const [addAutoRenew, setAddAutoRenew] = useState(false);
  const [addError, setAddError] = useState("");
  const [adding, setAdding] = useState(false);

  // Modal 2: Edit Customer
  const [editUser, setEditUser] = useState<AdminCustomerRecord | null>(null);
  const [editEmail, setEditEmail] = useState("");
  const [editName, setEditName] = useState("");
  const [editMaxSites, setEditMaxSites] = useState(2);
  const [editStorageGb, setEditStorageGb] = useState(20);
  const [editBillingYears, setEditBillingYears] = useState(1);
  const [editRenewalDate, setEditRenewalDate] = useState("");
  const [editAutoRenew, setEditAutoRenew] = useState(false);
  const [editStatus, setEditStatus] = useState<"active" | "suspended">("active");
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Modal 3: Renew Plan
  const [renewUser, setRenewUser] = useState<AdminCustomerRecord | null>(null);
  const [customRenewDate, setCustomRenewDate] = useState("");
  const [renewError, setRenewError] = useState("");
  const [renewing, setRenewing] = useState(false);

  // Modal 4: Reset Password
  const [resetUser, setResetUser] = useState<AdminCustomerRecord | null>(null);
  const [resetTab, setResetTab] = useState<"link" | "temp">("link");
  const [generatedResetUrl, setGeneratedResetUrl] = useState("");
  const [generatedExpiresAt, setGeneratedExpiresAt] = useState("");
  const [tempPassword, setTempPassword] = useState("");
  const [showTempPassword, setShowTempPassword] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetting, setResetting] = useState(false);

  // Modal 5: Delete Customer
  const [deleteTarget, setDeleteTarget] = useState<AdminCustomerRecord | null>(
    null
  );
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/users");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load customers");
      setUsers(data.users || []);
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Failed to load customers",
        "error"
      );
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  function copyValue(key: string, value: string) {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  const metrics = useMemo(() => {
    let active = 0;
    let attention = 0;
    let overQuota = 0;
    for (const u of users) {
      if (u.renewalStatus === "active") active++;
      if (
        u.renewalStatus === "expiring_soon" ||
        u.renewalStatus === "expired"
      ) {
        attention++;
      }
      if (u.storageExceeded) overQuota++;
    }
    return {
      total: users.length,
      active,
      attention,
      overQuota,
    };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === "active" && u.renewalStatus !== "active") {
        return false;
      }
      if (
        statusFilter === "attention" &&
        u.renewalStatus !== "expiring_soon" &&
        u.renewalStatus !== "expired"
      ) {
        return false;
      }
      if (statusFilter === "suspended" && u.status !== "suspended") {
        return false;
      }
      if (statusFilter === "over_quota" && !u.storageExceeded) {
        return false;
      }
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, statusFilter]);

  function openAddModal() {
    setAddEmail("");
    setAddName("");
    setAddPassword("");
    setShowAddPassword(false);
    setAddMaxSites(2);
    setAddStorageGb(20);
    setAddBillingYears(1);
    setAddRenewalDate("");
    setAddAutoRenew(false);
    setAddError("");
    setAddOpen(true);
  }

  async function handleAddCustomer(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    setAdding(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: addEmail.trim().toLowerCase(),
          name: addName.trim(),
          password: addPassword,
          maxSites: Number(addMaxSites),
          storageLimitGb: Number(addStorageGb),
          billingCycleYears: Number(addBillingYears),
          renewalDate: addRenewalDate
            ? new Date(`${addRenewalDate}T00:00:00.000Z`).toISOString()
            : undefined,
          autoRenew: addAutoRenew,
          status: "active",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create customer");
      setAddOpen(false);
      notify(`Created customer account ${data.user.email}`);
      await loadUsers();
    } catch (err: unknown) {
      setAddError(
        err instanceof Error ? err.message : "Failed to create customer"
      );
    } finally {
      setAdding(false);
    }
  }

  function openEditModal(u: AdminCustomerRecord) {
    setEditUser(u);
    setEditEmail(u.email);
    setEditName(u.name);
    setEditMaxSites(u.maxSites);
    setEditStorageGb(Math.max(1, Math.round((u.storageLimitMb / 1024) * 100) / 100));
    setEditBillingYears(u.billingCycleYears);
    setEditRenewalDate(toDateInputValue(u.renewalDate));
    setEditAutoRenew(u.autoRenew);
    setEditStatus(u.status);
    setEditError("");
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editUser) return;
    setEditError("");
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/admin/users/${editUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          email: editEmail.trim().toLowerCase(),
          name: editName.trim(),
          maxSites: Number(editMaxSites),
          storageLimitGb: Number(editStorageGb),
          billingCycleYears: Number(editBillingYears),
          renewalDate: editRenewalDate
            ? new Date(`${editRenewalDate}T00:00:00.000Z`).toISOString()
            : undefined,
          autoRenew: editAutoRenew,
          status: editStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update customer");
      setEditUser(null);
      notify(`Updated ${data.user.email}`);
      await loadUsers();
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setSavingEdit(false);
    }
  }

  function openRenewModal(u: AdminCustomerRecord) {
    setRenewUser(u);
    setCustomRenewDate(toDateInputValue(u.renewalDate));
    setRenewError("");
  }

  async function handleRenew(params: { years?: number; renewalDate?: string }) {
    if (!renewUser) return;
    setRenewError("");
    setRenewing(true);
    try {
      const res = await fetch(`/api/admin/users/${renewUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "renew",
          ...params,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Renewal failed");
      setRenewUser(null);
      notify(
        `Renewed ${data.user.email} through ${toDateInputValue(data.user.renewalDate)}`
      );
      await loadUsers();
    } catch (err: unknown) {
      setRenewError(err instanceof Error ? err.message : "Renewal failed");
    } finally {
      setRenewing(false);
    }
  }

  function openResetModal(u: AdminCustomerRecord) {
    setResetUser(u);
    setResetTab("link");
    setGeneratedResetUrl("");
    setGeneratedExpiresAt("");
    setTempPassword("");
    setShowTempPassword(false);
    setResetError("");
  }

  async function handleGenerateResetLink() {
    if (!resetUser) return;
    setResetError("");
    setResetting(true);
    try {
      const res = await fetch(`/api/admin/users/${resetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_reset_link" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate link");
      setGeneratedResetUrl(data.resetUrl);
      setGeneratedExpiresAt(data.expiresAt);
      notify(`Generated 1-hour reset link for ${resetUser.email}`);
    } catch (err: unknown) {
      setResetError(err instanceof Error ? err.message : "Failed");
    } finally {
      setResetting(false);
    }
  }

  async function handleSetTempPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetUser) return;
    setResetError("");
    setResetting(true);
    try {
      const res = await fetch(`/api/admin/users/${resetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_password",
          newPassword: tempPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update password");
      setResetUser(null);
      notify(`Updated password for ${resetUser.email}`);
    } catch (err: unknown) {
      setResetError(err instanceof Error ? err.message : "Failed");
    } finally {
      setResetting(false);
    }
  }

  async function handleReconcileQuota(u: AdminCustomerRecord) {
    setBusyId(`reconcile_${u.id}`);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reconcile_quota" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Quota check failed");
      notify(
        `Recalculated storage for ${u.email}: ${formatGb(data.user.storageUsedMb)} GB used`
      );
      await loadUsers();
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Quota check failed",
        "error"
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleStatus(u: AdminCustomerRecord) {
    const nextStatus = u.status === "active" ? "suspended" : "active";
    setBusyId(`status_${u.id}`);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Status update failed");
      notify(
        nextStatus === "suspended"
          ? `Suspended ${u.email} (sites remain intact)`
          : `Reactivated ${u.email}`
      );
      await loadUsers();
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Status update failed",
        "error"
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleteError("");
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/users/${deleteTarget.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      notify(`Deleted customer account ${deleteTarget.email}`);
      setDeleteTarget(null);
      await loadUsers();
    } catch (err: unknown) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete customer"
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Customers, Quotas &amp; Annual Renewals
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Create hosted customer accounts, manage site and GB storage limits,
            and renew manual annual subscriptions.
          </p>
        </div>
        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
        >
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          Add Customer
        </button>
      </div>

      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">
            Total Customers
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {metrics.total}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Active Plans</div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-700">
            {metrics.active}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">
            Expiring / Expired
          </div>
          <div
            className={`mt-2 text-2xl font-bold tabular-nums ${
              metrics.attention > 0 ? "text-amber-700" : "text-slate-900"
            }`}
          >
            {metrics.attention}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">
            Over Storage Quota
          </div>
          <div
            className={`mt-2 text-2xl font-bold tabular-nums ${
              metrics.overQuota > 0 ? "text-rose-700" : "text-slate-900"
            }`}
          >
            {metrics.overQuota}
          </div>
        </div>
      </div>

      {/* Customer Table Card */}
      <div className="rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="group"
            aria-label="Filter customers by status"
            className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50/80 p-1"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "active", label: "Active" },
                { id: "attention", label: "Expiring / Expired" },
                { id: "suspended", label: "Suspended" },
                { id: "over_quota", label: "Over Quota" },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <search className="w-full sm:w-72">
            <form
              onSubmit={(e) => e.preventDefault()}
              className="relative"
              role="search"
            >
              <label htmlFor="users-search-input" className="visually-hidden">
                Search customers
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="users-search-input"
                name="q"
                type="search"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="Search by name or email..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="block w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </form>
          </search>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="customers-table-caption"
          className="table-wrapper"
        >
          <table
            style={
              {
                "--label-2": '"Sites"',
                "--label-3": '"Storage"',
                "--label-4": '"Annual Renewal"',
                "--label-5": '"Status"',
                "--label-6": '"Actions"',
              } as React.CSSProperties
            }
          >
            <caption id="customers-table-caption" className="sr-only">
              Hosted customer accounts, quotas, and annual renewals
            </caption>
            <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th scope="col" className="px-5 py-3.5">
                  Customer
                </th>
                <th scope="col" className="px-4 py-3.5">
                  Sites
                </th>
                <th scope="col" className="px-4 py-3.5">
                  Storage
                </th>
                <th scope="col" className="px-4 py-3.5">
                  Annual Renewal
                </th>
                <th scope="col" className="px-4 py-3.5">
                  Status
                </th>
                <th scope="col" className="px-5 py-3.5 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-slate-500">
                    <span className="inline-flex items-center gap-2">
                      <RefreshCw
                        className="h-4 w-4 animate-spin text-indigo-600"
                        aria-hidden="true"
                      />
                      Loading customer accounts...
                    </span>
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-14 text-center">
                    <Users
                      className="mx-auto h-9 w-9 text-slate-300"
                      aria-hidden="true"
                    />
                    <p className="mt-3 text-sm font-semibold text-slate-900">
                      {searchQuery || statusFilter !== "all"
                        ? "No matching customers"
                        : "No customer accounts yet"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {searchQuery || statusFilter !== "all"
                        ? "Try clearing your filters or searching for another email."
                        : "Onboard your first hosting customer with site limits, storage quota, and annual renewal tracking."}
                    </p>
                    {!searchQuery && statusFilter === "all" && (
                      <button
                        type="button"
                        onClick={openAddModal}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add First Customer
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const pct =
                    u.storageLimitMb > 0
                      ? Math.min(
                          100,
                          Math.round((u.storageUsedMb / u.storageLimitMb) * 100)
                        )
                      : 0;
                  const nearLimit = !u.storageExceeded && pct >= 85;
                  const barColor = u.storageExceeded
                    ? "bg-rose-500"
                    : nearLimit
                      ? "bg-amber-500"
                      : "bg-indigo-600";

                  return (
                    <tr
                      key={u.id}
                      className="transition hover:bg-slate-50/70"
                    >
                      <th scope="row" className="px-5 py-4 text-left font-normal">
                        <div className="font-semibold text-slate-900">
                          {u.name}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-600">
                          {u.email}
                        </div>
                        {u.lastLoginAt && (
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            Last sign-in:{" "}
                            {new Date(u.lastLoginAt).toLocaleDateString()}
                          </div>
                        )}
                      </th>

                      <td className="px-4 py-4">
                        <div className="font-semibold tabular-nums text-slate-900">
                          {u.siteCount} / {u.maxSites} sites
                        </div>
                        {u.mailDomainCount > 0 && (
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {u.mailDomainCount} mail domain
                            {u.mailDomainCount === 1 ? "" : "s"}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        <div className="w-40 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono font-medium tabular-nums text-slate-700">
                              {formatGb(u.storageUsedMb)} /{" "}
                              {formatGb(u.storageLimitMb)} GB
                            </span>
                            {u.storageExceeded ? (
                              <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                                Maintenance
                              </span>
                            ) : nearLimit ? (
                              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                {pct}%
                              </span>
                            ) : (
                              <span className="text-slate-400">{pct}%</span>
                            )}
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={`h-full rounded-full transition-all ${barColor}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-4">
                        <div className="font-mono font-medium text-slate-800">
                          {toDateInputValue(u.renewalDate)}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {u.autoRenew ? (
                            <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              Auto-Renew ({u.billingCycleYears}y)
                            </span>
                          ) : u.renewalStatus === "expiring_soon" ? (
                            <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                              Expires Soon
                            </span>
                          ) : u.renewalStatus === "expired" ? (
                            <span className="inline-flex items-center rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                              Expired
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-500">
                              Manual ({u.billingCycleYears}y term)
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-4">
                        {u.status === "suspended" ? (
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                            Suspended
                          </span>
                        ) : u.renewalStatus === "expired" ? (
                          <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
                            Login Blocked
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                            Active
                          </span>
                        )}
                      </td>

                      <td className="px-5 py-4 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            aria-label={`Edit ${u.email}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            <Edit3 className="h-3 w-3" aria-hidden="true" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => openRenewModal(u)}
                            aria-label={`Renew plan for ${u.email}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100"
                          >
                            <CalendarClock
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Renew
                          </button>
                          <button
                            type="button"
                            onClick={() => openResetModal(u)}
                            aria-label={`Reset password for ${u.email}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            Password
                          </button>
                          <button
                            type="button"
                            disabled={busyId === `reconcile_${u.id}`}
                            onClick={() => void handleReconcileQuota(u)}
                            aria-label={`Reconcile storage quota for ${u.email}`}
                            title="Recalculate disk usage & maintenance state"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${
                                busyId === `reconcile_${u.id}`
                                  ? "animate-spin"
                                  : ""
                              }`}
                              aria-hidden="true"
                            />
                            Quota
                          </button>
                          <button
                            type="button"
                            disabled={busyId === `status_${u.id}`}
                            onClick={() => void handleToggleStatus(u)}
                            aria-label={
                              u.status === "active"
                                ? `Suspend ${u.email}`
                                : `Activate ${u.email}`
                            }
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                              u.status === "active"
                                ? "border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100"
                                : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                            }`}
                          >
                            {u.status === "active" ? (
                              <>
                                <PauseCircle
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                Suspend
                              </>
                            ) : (
                              <>
                                <PlayCircle
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                Activate
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError("");
                              setDeleteTarget(u);
                            }}
                            aria-label={`Delete ${u.email}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal 1: Add Customer */}
      <NativeModalDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add Customer Account"
        subtitle="Creates a customer portal account with site limits, storage quota, and annual renewal schedule."
      >
        <form onSubmit={handleAddCustomer} className="space-y-4">
          {addError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {addError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="add-cust-name"
                className="block text-xs font-semibold text-slate-700"
              >
                Customer Name
              </label>
              <input
                id="add-cust-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                placeholder="Acme Studio"
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="add-cust-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Customer Email
              </label>
              <input
                id="add-cust-email"
                name="email"
                type="email"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                placeholder="client@example.com"
                value={addEmail}
                onChange={(e) => setAddEmail(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="add-cust-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                Initial Password (min 8 chars)
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setAddPassword(generateStrongPassword());
                    setShowAddPassword(true);
                  }}
                  className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-700"
                >
                  Generate strong password
                </button>
                <button
                  type="button"
                  aria-pressed={showAddPassword}
                  onClick={() => setShowAddPassword((p) => !p)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                >
                  {showAddPassword ? (
                    <>
                      <EyeOff className="h-3 w-3" aria-hidden="true" /> Hide
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" aria-hidden="true" /> Show
                    </>
                  )}
                </button>
              </div>
            </div>
            <input
              id="add-cust-pass"
              name="password"
              type={showAddPassword ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
              value={addPassword}
              onChange={(e) => setAddPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div>
              <label
                htmlFor="add-cust-sites"
                className="block text-xs font-semibold text-slate-700"
              >
                Max Sites / Domains
              </label>
              <input
                id="add-cust-sites"
                name="maxSites"
                type="number"
                min={1}
                max={1000}
                required
                value={addMaxSites}
                onChange={(e) => setAddMaxSites(Number(e.target.value) || 1)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="add-cust-gb"
                className="block text-xs font-semibold text-slate-700"
              >
                Storage Limit (GB)
              </label>
              <input
                id="add-cust-gb"
                name="storageLimitGb"
                type="number"
                min={1}
                step="0.5"
                max={10240}
                required
                value={addStorageGb}
                onChange={(e) => setAddStorageGb(Number(e.target.value) || 20)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="add-cust-term"
                className="block text-xs font-semibold text-slate-700"
              >
                Billing Cycle
              </label>
              <select
                id="add-cust-term"
                name="billingCycleYears"
                value={addBillingYears}
                onChange={(e) => setAddBillingYears(Number(e.target.value))}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
              >
                <option value={1}>1 Year (Annual)</option>
                <option value={2}>2 Years</option>
                <option value={3}>3 Years</option>
                <option value={4}>4 Years</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="add-cust-renewal"
                className="block text-xs font-semibold text-slate-700"
              >
                Renewal Date (Optional)
              </label>
              <input
                id="add-cust-renewal"
                name="renewalDate"
                type="date"
                value={addRenewalDate}
                onChange={(e) => setAddRenewalDate(e.target.value)}
                aria-describedby="add-renewal-hint"
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
              />
              <p
                id="add-renewal-hint"
                className="mt-1 text-[11px] text-slate-500"
              >
                Leave blank to set automatically from billing cycle.
              </p>
            </div>

            <div className="flex items-center pt-5">
              <label
                htmlFor="add-cust-autorenew"
                className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-xs"
              >
                <span className="font-medium text-slate-700">
                  Auto-Renew on anniversary
                </span>
                <input
                  id="add-cust-autorenew"
                  name="autoRenew"
                  type="checkbox"
                  checked={addAutoRenew}
                  onChange={(e) => setAddAutoRenew(e.target.checked)}
                  className="h-4 w-4 rounded accent-indigo-600"
                />
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={adding}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              {adding ? "Creating..." : "Create Customer"}
            </button>
          </div>
        </form>
      </NativeModalDialog>

      {/* Modal 2: Edit Customer */}
      <NativeModalDialog
        open={Boolean(editUser)}
        onClose={() => setEditUser(null)}
        title={`Edit ${editUser?.email || "Customer"}`}
        subtitle="Adjust site limits, storage cap, renewal schedule, or account status."
      >
        {editUser && (
          <form onSubmit={handleSaveEdit} className="space-y-4">
            {editError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {editError}
              </div>
            )}

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-[11px] text-slate-600">
              Current storage breakdown:{" "}
              <strong className="text-slate-900">
                {formatGb(editUser.storageUsedMb)} GB
              </strong>{" "}
              (Sites {editUser.storageBreakdown?.sitesMb ?? 0} MB • DB{" "}
              {editUser.storageBreakdown?.databasesMb ?? 0} MB • Mail{" "}
              {editUser.storageBreakdown?.mailMb ?? 0} MB • Uploads{" "}
              {editUser.storageBreakdown?.uploadsMb ?? 0} MB)
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="edit-cust-name"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Customer Name
                </label>
                <input
                  id="edit-cust-name"
                  name="name"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-cust-email"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Customer Email
                </label>
                <input
                  id="edit-cust-email"
                  name="email"
                  type="email"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="edit-cust-sites"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Max Sites
                </label>
                <input
                  id="edit-cust-sites"
                  name="maxSites"
                  type="number"
                  min={1}
                  max={1000}
                  required
                  value={editMaxSites}
                  onChange={(e) => setEditMaxSites(Number(e.target.value) || 1)}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-cust-gb"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Storage Limit (GB)
                </label>
                <input
                  id="edit-cust-gb"
                  name="storageLimitGb"
                  type="number"
                  min={1}
                  step="0.5"
                  max={10240}
                  required
                  value={editStorageGb}
                  onChange={(e) =>
                    setEditStorageGb(Number(e.target.value) || 20)
                  }
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-cust-status"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Account Status
                </label>
                <select
                  id="edit-cust-status"
                  name="status"
                  value={editStatus}
                  onChange={(e) =>
                    setEditStatus(e.target.value as "active" | "suspended")
                  }
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="edit-cust-term"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Billing Cycle (Years)
                </label>
                <select
                  id="edit-cust-term"
                  name="billingCycleYears"
                  value={editBillingYears}
                  onChange={(e) => setEditBillingYears(Number(e.target.value))}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value={1}>1 Year</option>
                  <option value={2}>2 Years</option>
                  <option value={3}>3 Years</option>
                  <option value={4}>4 Years</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="edit-cust-renewal"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Renewal Date
                </label>
                <input
                  id="edit-cust-renewal"
                  name="renewalDate"
                  type="date"
                  required
                  value={editRenewalDate}
                  onChange={(e) => setEditRenewalDate(e.target.value)}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
                />
              </div>
            </div>

            <label
              htmlFor="edit-cust-autorenew"
              className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-xs"
            >
              <span className="font-medium text-slate-700">
                Auto-Renew automatically on anniversary date
              </span>
              <input
                id="edit-cust-autorenew"
                name="autoRenew"
                type="checkbox"
                checked={editAutoRenew}
                onChange={(e) => setEditAutoRenew(e.target.checked)}
                className="h-4 w-4 rounded accent-indigo-600"
              />
            </label>

            <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setEditUser(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
              >
                {savingEdit ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        )}
      </NativeModalDialog>

      {/* Modal 3: Renew Plan */}
      <NativeModalDialog
        open={Boolean(renewUser)}
        onClose={() => setRenewUser(null)}
        title={`Renew Plan — ${renewUser?.email || ""}`}
        subtitle="Extending the renewal date immediately restores portal login if the plan was expired."
      >
        {renewUser && (
          <div className="space-y-4">
            {renewError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {renewError}
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-600">
              Current renewal date:{" "}
              <strong className="font-mono text-slate-900">
                {toDateInputValue(renewUser.renewalDate)}
              </strong>{" "}
              • Auto-Renew:{" "}
              <strong className="text-slate-900">
                {renewUser.autoRenew ? "Enabled" : "Manual"}
              </strong>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700">
                Quick Extend From Current Term (or Today if Expired)
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2.5">
                {[1, 2, 4].map((yrs) => (
                  <button
                    key={yrs}
                    type="button"
                    disabled={renewing}
                    onClick={() => void handleRenew({ years: yrs })}
                    className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-60"
                  >
                    +{yrs} Year{yrs > 1 ? "s" : ""}
                  </button>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!customRenewDate) return;
                void handleRenew({
                  renewalDate: new Date(
                    `${customRenewDate}T00:00:00.000Z`
                  ).toISOString(),
                });
              }}
              className="space-y-3 border-t border-slate-100 pt-4"
            >
              <div>
                <label
                  htmlFor="renew-custom-date"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Or Set Exact Renewal Date
                </label>
                <div className="mt-1.5 flex gap-2.5">
                  <input
                    id="renew-custom-date"
                    name="renewalDate"
                    type="date"
                    required
                    value={customRenewDate}
                    onChange={(e) => setCustomRenewDate(e.target.value)}
                    className="block flex-1 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={renewing}
                    className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    Set Date
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </NativeModalDialog>

      {/* Modal 4: Reset Password */}
      <NativeModalDialog
        open={Boolean(resetUser)}
        onClose={() => setResetUser(null)}
        title={`Reset Password — ${resetUser?.email || ""}`}
        subtitle="Generate a single-use 1-hour reset link or set a temporary password directly."
      >
        {resetUser && (
          <div className="space-y-4">
            {resetError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {resetError}
              </div>
            )}

            <div
              role="tablist"
              aria-label="Password reset methods"
              className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={resetTab === "link"}
                onClick={() => setResetTab("link")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  resetTab === "link"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Generate 1-Hour Reset Link
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resetTab === "temp"}
                onClick={() => setResetTab("temp")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  resetTab === "temp"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Set Temporary Password
              </button>
            </div>

            {resetTab === "link" ? (
              <div className="space-y-3">
                <p className="text-xs leading-relaxed text-slate-600">
                  Creates a secure one-time password reset URL valid for 1 hour.
                  Works even when outbound SMTP is not configured.
                </p>

                {generatedResetUrl ? (
                  <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                    <div className="text-[11px] font-semibold text-emerald-900">
                      One-Time Reset URL (expires{" "}
                      {new Date(generatedExpiresAt).toLocaleTimeString()})
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 overflow-x-auto rounded-lg border border-emerald-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-800 select-all">
                        {generatedResetUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyValue("reset_url", generatedResetUrl)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-600"
                      >
                        {copiedKey === "reset_url" ? (
                          <>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setResetUser(null)}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={resetting}
                    onClick={() => void handleGenerateResetLink()}
                    className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
                  >
                    {resetting ? "Generating..." : "Generate 1-Hour Reset Link"}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSetTempPassword} className="space-y-4">
                <div>
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="reset-temp-pass"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Temporary Password (min 8 chars)
                    </label>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setTempPassword(generateStrongPassword());
                          setShowTempPassword(true);
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-700"
                      >
                        Generate
                      </button>
                      <button
                        type="button"
                        aria-pressed={showTempPassword}
                        onClick={() => setShowTempPassword((p) => !p)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600"
                      >
                        {showTempPassword ? "Hide" : "Show"}
                      </button>
                    </div>
                  </div>
                  <input
                    id="reset-temp-pass"
                    name="newPassword"
                    type={showTempPassword ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    maxLength={128}
                    value={tempPassword}
                    onChange={(e) => setTempPassword(e.target.value)}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-xs text-slate-900"
                  />
                </div>
                <div className="flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setResetUser(null)}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={resetting}
                    className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
                  >
                    {resetting ? "Updating..." : "Set Temporary Password"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </NativeModalDialog>

      {/* Modal 5: Delete Customer */}
      <NativeModalDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={`Delete ${deleteTarget?.email || "Customer"}?`}
        subtitle="Account deletion is blocked while any WordPress sites, mail domains, or mailboxes remain."
      >
        {deleteTarget && (
          <form onSubmit={handleConfirmDelete} className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-950">
              {deleteTarget.siteCount > 0 ||
              deleteTarget.mailDomainCount > 0 ||
              deleteTarget.mailboxCount > 0 ? (
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
              ) : (
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
              )}
              <div className="space-y-1.5">
                <p>
                  This customer currently owns{" "}
                  <strong>{deleteTarget.siteCount} site(s)</strong>,{" "}
                  <strong>{deleteTarget.mailDomainCount} mail domain(s)</strong>
                  , and <strong>{deleteTarget.mailboxCount} mailbox(es)</strong>
                  .
                </p>
                {(deleteTarget.siteCount > 0 ||
                  deleteTarget.mailDomainCount > 0 ||
                  deleteTarget.mailboxCount > 0) && (
                  <p className="text-amber-900">
                    Remove those resources first in{" "}
                    <Link
                      href="/admin/sites"
                      className="font-semibold underline hover:text-amber-700"
                    >
                      Sites
                    </Link>{" "}
                    and{" "}
                    <Link
                      href="/admin/mail"
                      className="font-semibold underline hover:text-amber-700"
                    >
                      Mail Server
                    </Link>{" "}
                    before deleting this account.
                  </p>
                )}
              </div>
            </div>

            {deleteError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {deleteError}
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deleting}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {deleting ? "Deleting..." : "Delete Customer Account"}
              </button>
            </div>
          </form>
        )}
      </NativeModalDialog>
    </div>
  );
}

