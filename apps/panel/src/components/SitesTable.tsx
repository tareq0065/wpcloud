"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  Lock,
  PlusCircle,
  Search,
  Sparkles,
  UploadCloud,
  UserCheck,
} from "lucide-react";
import type { SiteRecord } from "@wpcloud/shared";

export interface SiteOwnerInfo {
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

interface SitesTableProps {
  role: "admin" | "customer";
  sites: SiteRecord[];
  users?: SiteOwnerInfo[] | Record<string, SiteOwnerInfo>;
  siteHrefPrefix: string;
  vpsIpv4?: string;
  emptyActionHref?: string;
  emptyImportHref?: string;
  initialOwnerFilter?: "all" | "admin" | "customers";
  onAssignOwner?: (site: SiteRecord) => void;
}

function formatDiskSize(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${Math.round(mb * 10) / 10} MB`;
}

export function SitesTable({
  role,
  sites,
  users,
  siteHrefPrefix,
  vpsIpv4,
  emptyActionHref,
  emptyImportHref,
  initialOwnerFilter = "all",
  onAssignOwner,
}: SitesTableProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [ownerFilter, setOwnerFilter] = useState<"all" | "admin" | "customers">(
    initialOwnerFilter
  );

  const userMap = useMemo(() => {
    const map = new Map<string, SiteOwnerInfo>();
    if (!users) return map;
    if (Array.isArray(users)) {
      for (const u of users) map.set(u.id, u);
    } else {
      for (const [id, u] of Object.entries(users)) map.set(id, u);
    }
    return map;
  }, [users]);

  const counts = useMemo(() => {
    let admin = 0;
    let customers = 0;
    for (const s of sites) {
      if ((s.ownerId || "admin") === "admin") admin++;
      else customers++;
    }
    return { all: sites.length, admin, customers };
  }, [sites]);

  const filteredSites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sites.filter((site) => {
      const ownerId = site.ownerId || "admin";
      if (role === "admin") {
        if (ownerFilter === "admin" && ownerId !== "admin") return false;
        if (ownerFilter === "customers" && ownerId === "admin") return false;
      }
      if (!q) return true;
      const owner = ownerId !== "admin" ? userMap.get(ownerId) : undefined;
      return (
        site.domain.toLowerCase().includes(q) ||
        site.phpVersion.toLowerCase().includes(q) ||
        (owner?.email.toLowerCase().includes(q) ?? false) ||
        (owner?.name.toLowerCase().includes(q) ?? false)
      );
    });
  }, [sites, role, ownerFilter, searchQuery, userMap]);

  const tableLabels =
    role === "admin"
      ? ({
          "--label-2": '"Owner"',
          "--label-3": '"Status"',
          "--label-4": '"SSL"',
          "--label-5": '"PHP"',
          "--label-6": '"Disk"',
          "--label-7": '"Actions"',
        } as React.CSSProperties)
      : ({
          "--label-2": '"Status"',
          "--label-3": '"SSL"',
          "--label-4": '"PHP"',
          "--label-5": '"Disk"',
          "--label-6": '"Actions"',
        } as React.CSSProperties);

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {role === "admin" ? (
            <div
              role="group"
              aria-label="Filter sites by owner"
              className="inline-flex rounded-xl border border-slate-200 bg-slate-50/80 p-1"
            >
              {(
                [
                  { id: "all", label: `All (${counts.all})` },
                  { id: "admin", label: `Admin (${counts.admin})` },
                  { id: "customers", label: `Customers (${counts.customers})` },
                ] as const
              ).map((tab) => {
                const active = ownerFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setOwnerFilter(tab.id)}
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
          ) : (
            <div className="text-sm font-semibold text-slate-900">
              Your WordPress Sites ({filteredSites.length})
            </div>
          )}
        </div>

        <search className="w-full sm:w-72">
          <form
            onSubmit={(e) => e.preventDefault()}
            className="relative"
            role="search"
          >
            <label htmlFor="sites-search-input" className="visually-hidden">
              Search WordPress sites
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="sites-search-input"
              name="q"
              type="search"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder={
                role === "admin"
                  ? "Search domain, PHP, or customer..."
                  : "Search domain or PHP version..."
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="block w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-xs text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </form>
        </search>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="sites-table-caption"
        className="table-wrapper"
      >
        <table style={tableLabels}>
          <caption id="sites-table-caption" className="sr-only">
            Managed WordPress sites
          </caption>
          <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <tr>
              <th scope="col" className="px-5 py-3.5">
                Domain
              </th>
              {role === "admin" && (
                <th scope="col" className="px-4 py-3.5">
                  Owner
                </th>
              )}
              <th scope="col" className="px-4 py-3.5">
                Status
              </th>
              <th scope="col" className="px-4 py-3.5">
                SSL &amp; DNS
              </th>
              <th scope="col" className="px-4 py-3.5">
                PHP
              </th>
              <th scope="col" className="px-4 py-3.5">
                Disk
              </th>
              <th scope="col" className="px-5 py-3.5 text-right">
                Manage
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {filteredSites.length === 0 ? (
              <tr>
                <td
                  colSpan={role === "admin" ? 7 : 6}
                  className="px-6 py-14 text-center"
                >
                  <Globe
                    className="mx-auto h-9 w-9 text-slate-300"
                    aria-hidden="true"
                  />
                  <p className="mt-3 text-sm font-semibold text-slate-900">
                    {searchQuery || ownerFilter !== "all"
                      ? "No matching sites found"
                      : "No WordPress sites yet"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {searchQuery || ownerFilter !== "all"
                      ? "Adjust your search or owner filter to see other sites."
                      : "Create a fresh WordPress site or import an existing backup archive."}
                  </p>
                  {!searchQuery &&
                    ownerFilter === "all" &&
                    (emptyActionHref || emptyImportHref) && (
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                        {emptyActionHref && (
                          <Link
                            href={emptyActionHref}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
                          >
                            <PlusCircle
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Create Site
                          </Link>
                        )}
                        {emptyImportHref && (
                          <Link
                            href={emptyImportHref}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            <UploadCloud
                              className="h-3.5 w-3.5 text-indigo-600"
                              aria-hidden="true"
                            />
                            Import Site
                          </Link>
                        )}
                      </div>
                    )}
                </td>
              </tr>
            ) : (
              filteredSites.map((site) => {
                const ownerId = site.ownerId || "admin";
                const owner =
                  ownerId !== "admin" ? userMap.get(ownerId) : undefined;
                const siteUrl = `${site.sslEnabled ? "https" : "http"}://${site.domain}`;
                const previewUrl =
                  !site.dnsVerified &&
                  !site.sslEnabled &&
                  site.previewPort &&
                  vpsIpv4
                    ? `http://${vpsIpv4}:${site.previewPort}`
                    : null;
                const isStorageMaintenance =
                  site.maintenanceReason === "storage_exceeded";

                return (
                  <tr
                    key={site.id}
                    className="transition hover:bg-slate-50/70"
                  >
                    <th scope="row" className="px-5 py-4 text-left font-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`${siteHrefPrefix}/${site.id}`}
                          className="font-semibold text-slate-900 transition hover:text-indigo-600"
                        >
                          {site.domain}
                        </Link>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          {site.mode === "imported" ? "Imported" : "Fresh"}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <a
                          href={siteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600"
                        >
                          Visit{" "}
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                        <a
                          href={`${siteUrl}/wp-admin`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600"
                        >
                          WP Admin{" "}
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                        {previewUrl && (
                          <a
                            href={previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-700"
                          >
                            <Sparkles className="h-3 w-3" aria-hidden="true" />
                            IP Preview
                          </a>
                        )}
                      </div>
                    </th>

                    {role === "admin" && (
                      <td className="px-4 py-4">
                        {ownerId === "admin" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                            Admin
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                              <UserCheck
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              {owner ? owner.name : "Customer"}
                            </span>
                            {owner?.email && (
                              <div className="font-mono text-[11px] text-slate-500">
                                {owner.email}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    )}

                    <td className="px-4 py-4">
                      {isStorageMaintenance ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-600/20">
                          <AlertTriangle
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          Maintenance (Storage)
                        </span>
                      ) : site.status === "running" ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-600/20">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          Running
                        </span>
                      ) : site.status === "disabled" ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-600/20">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          Disabled
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                          {site.status}
                        </span>
                      )}
                    </td>

                    <td className="px-4 py-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            site.sslEnabled
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          <Lock className="h-3 w-3" aria-hidden="true" />
                          {site.sslEnabled ? "HTTPS" : "HTTP Only"}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            site.dnsVerified
                              ? "bg-emerald-50/70 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {site.dnsVerified ? "DNS OK" : "DNS Pending"}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-4">
                      <span className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-[11px] font-semibold text-slate-700">
                        PHP {site.phpVersion}
                      </span>
                    </td>

                    <td className="px-4 py-4 font-mono text-xs tabular-nums text-slate-700">
                      {formatDiskSize(site.diskUsageMb)}
                    </td>

                    <td className="px-5 py-4 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {role === "admin" && onAssignOwner && (
                          <button
                            type="button"
                            onClick={() => onAssignOwner(site)}
                            className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <UserCheck
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Assign
                          </button>
                        )}
                        <Link
                          href={`${siteHrefPrefix}/${site.id}`}
                          className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                        >
                          Manage
                        </Link>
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
  );
}

