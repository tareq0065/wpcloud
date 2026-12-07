"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, UserCheck } from "lucide-react";
import type { SiteRecord } from "@wpcloud/shared";
import { NativeModalDialog } from "./NativeModalDialog";

export interface AssignableCustomerOption {
  id: string;
  email: string;
  name: string;
  maxSites?: number;
  siteCount?: number;
  mailDomainCount?: number;
  storageLimitMb?: number;
  storageUsedMb?: number;
  storageExceeded?: boolean;
  status?: "active" | "suspended";
}

interface AssignSiteOwnerModalProps {
  open: boolean;
  site: SiteRecord | null;
  users: AssignableCustomerOption[];
  hasMatchingMailDomain?: boolean;
  onClose: () => void;
  onAssigned: (result: {
    site: SiteRecord;
    previousOwnerId: string;
    mailDomainTransferred: boolean;
    mailboxesTransferred: number;
    targetUser?: AssignableCustomerOption | null;
  }) => void;
}

function formatGb(mb?: number): string {
  if (typeof mb !== "number" || !Number.isFinite(mb) || mb <= 0) return "0 GB";
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function AssignSiteOwnerModal({
  open,
  site,
  users,
  hasMatchingMailDomain,
  onClose,
  onAssigned,
}: AssignSiteOwnerModalProps) {
  const currentOwnerId = site?.ownerId || "admin";
  const [selectedOwnerId, setSelectedOwnerId] = useState(currentOwnerId);
  const [includeMailDomain, setIncludeMailDomain] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open && site) {
      setSelectedOwnerId(site.ownerId || "admin");
      setIncludeMailDomain(true);
      setError("");
    }
  }, [open, site]);

  if (!site) return null;

  const selectedCustomer =
    selectedOwnerId !== "admin"
      ? users.find((u) => u.id === selectedOwnerId)
      : undefined;

  const currentCustomer =
    currentOwnerId !== "admin"
      ? users.find((u) => u.id === currentOwnerId)
      : undefined;

  const isSameOwner = selectedOwnerId === currentOwnerId;

  const estimatedAtSiteLimit =
    Boolean(selectedCustomer) &&
    !isSameOwner &&
    typeof selectedCustomer?.siteCount === "number" &&
    typeof selectedCustomer?.maxSites === "number" &&
    selectedCustomer.siteCount >= selectedCustomer.maxSites;

  const estimatedOverStorage =
    Boolean(selectedCustomer) &&
    !isSameOwner &&
    typeof selectedCustomer?.storageUsedMb === "number" &&
    typeof selectedCustomer?.storageLimitMb === "number" &&
    selectedCustomer.storageLimitMb > 0 &&
    selectedCustomer.storageUsedMb + (site.diskUsageMb || 0) >
      selectedCustomer.storageLimitMb;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!site) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/sites/${site.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign_owner",
          ownerId: selectedOwnerId,
          includeMailDomain,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to assign site owner");
      }
      onAssigned({
        site: data.site,
        previousOwnerId: data.previousOwnerId,
        mailDomainTransferred: Boolean(data.mailDomainTransferred),
        mailboxesTransferred: Number(data.mailboxesTransferred || 0),
        targetUser: data.targetUser || null,
      });
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to assign site owner"
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <NativeModalDialog
      open={open}
      onClose={onClose}
      title={`Assign Owner — ${site.domain}`}
      subtitle="Transfer this WordPress site to a customer account or back to Admin. Customer domain counts, disk/database/mail storage quotas, and maintenance status recalculate immediately."
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs">
          <span className="text-slate-500">Current owner: </span>
          <span className="font-semibold text-slate-900">
            {currentOwnerId === "admin"
              ? "Admin (Server Owner)"
              : currentCustomer
                ? `${currentCustomer.name} (${currentCustomer.email})`
                : currentOwnerId}
          </span>
        </div>

        <div>
          <label
            htmlFor="assign-owner-select"
            className="block text-xs font-semibold text-slate-700"
          >
            New Owner
          </label>
          <select
            id="assign-owner-select"
            value={selectedOwnerId}
            onChange={(e) => setSelectedOwnerId(e.target.value)}
            className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="admin">Admin (Server Owner — Unlimited)</option>
            {users.map((u) => {
              const sitesLabel =
                typeof u.siteCount === "number" && typeof u.maxSites === "number"
                  ? `Sites ${u.siteCount}/${u.maxSites}`
                  : "";
              const storageLabel =
                typeof u.storageUsedMb === "number" &&
                typeof u.storageLimitMb === "number"
                  ? `${formatGb(u.storageUsedMb)} / ${formatGb(u.storageLimitMb)}`
                  : "";
              const meta = [sitesLabel, storageLabel].filter(Boolean).join(" • ");
              return (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email}){meta ? ` — ${meta}` : ""}
                </option>
              );
            })}
          </select>
        </div>

        <label className="flex items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-xs">
          <input
            type="checkbox"
            checked={includeMailDomain}
            onChange={(e) => setIncludeMailDomain(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded accent-indigo-600"
          />
          <span>
            <span className="font-semibold text-slate-800">
              Also transfer matching mail domain &amp; mailboxes
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-500">
              {hasMatchingMailDomain === false
                ? "If a mail domain exists for this domain under the current owner, move it and its mailboxes together."
                : `Transfers ${site.domain} mail domain, mailboxes, and IMAP sync history so the customer manages both site and email.`}
            </span>
          </span>
        </label>

        {estimatedAtSiteLimit && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <span>
              <strong>{selectedCustomer?.email}</strong> is already at their
              domain limit ({selectedCustomer?.siteCount}/
              {selectedCustomer?.maxSites}). Raise their limit in{" "}
              <strong>Customers</strong> first unless they already own this
              mail domain.
            </span>
          </div>
        )}

        {estimatedOverStorage && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <span>
              Assigning this site may push{" "}
              <strong>{selectedCustomer?.email}</strong> over their{" "}
              {formatGb(selectedCustomer?.storageLimitMb)} storage quota, which
              will automatically switch their sites to HTTP 503 maintenance mode
              until their storage limit is raised.
            </span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || isSameOwner}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {saving ? "Assigning..." : "Assign Site"}
          </button>
        </div>
      </form>
    </NativeModalDialog>
  );
}
