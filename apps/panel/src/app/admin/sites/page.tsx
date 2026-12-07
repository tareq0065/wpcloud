"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PlusCircle, RefreshCw, UploadCloud } from "lucide-react";
import type { SiteRecord } from "@wpcloud/shared";
import { SitesTable, type SiteOwnerInfo } from "@/components/SitesTable";
import { AssignSiteOwnerModal } from "@/components/AssignSiteOwnerModal";
import { useToast } from "@/components/ToastProvider";

export default function AdminSitesPage() {
  const { notify } = useToast();
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [users, setUsers] = useState<SiteOwnerInfo[]>([]);
  const [vpsIpv4, setVpsIpv4] = useState("");
  const [loading, setLoading] = useState(true);
  const [assignSite, setAssignSite] = useState<SiteRecord | null>(null);

  const loadSites = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/overview");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load sites");
      setSites(data.sites || []);
      setUsers(data.users || []);
      setVpsIpv4(data.settings?.vpsIpv4 || "");
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Failed to load sites",
        "error"
      );
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            WordPress Sites
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Inspect admin and customer WordPress sites, SSL certificates, DNS
            status, and storage maintenance mode.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/admin/sites/import"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <UploadCloud className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            Import Site
          </Link>
          <Link
            href="/admin/sites/new"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Create Site
          </Link>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Loading sites...
          </div>
        </div>
      ) : (
        <SitesTable
          role="admin"
          sites={sites}
          users={users}
          siteHrefPrefix="/admin/sites"
          vpsIpv4={vpsIpv4}
          emptyActionHref="/admin/sites/new"
          emptyImportHref="/admin/sites/import"
          onAssignOwner={(site) => setAssignSite(site)}
        />
      )}

      <AssignSiteOwnerModal
        open={Boolean(assignSite)}
        site={assignSite}
        users={users}
        onClose={() => setAssignSite(null)}
        onAssigned={(result) => {
          const ownerLabel =
            result.site.ownerId === "admin" || !result.site.ownerId
              ? "Admin"
              : result.targetUser?.email || "customer";
          const mailNote = result.mailDomainTransferred
            ? ` (plus mail domain & ${result.mailboxesTransferred} mailbox${result.mailboxesTransferred === 1 ? "" : "es"})`
            : "";
          const quotaNote = result.targetUser?.storageExceeded
            ? " — storage limit exceeded; 503 maintenance mode activated."
            : "";
          notify(
            `Assigned ${result.site.domain} to ${ownerLabel}${mailNote}${quotaNote}`,
            result.targetUser?.storageExceeded ? "error" : "success"
          );
          void loadSites();
        }}
      />
    </div>
  );
}

