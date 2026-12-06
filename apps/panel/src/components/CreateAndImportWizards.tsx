"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Database,
  FileArchive,
  Globe,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import type {
  AgentJob,
  CanonicalHost,
  PhpVersion,
  SiteRecord,
} from "@wpcloud/shared";
import { useToast } from "./ToastProvider";

export interface WizardQuotaSummary {
  sitesUsed: number;
  maxSites: number;
  storageUsedMb: number;
  storageLimitMb: number;
  storageExceeded: boolean;
}

export interface WizardOwnerOption {
  id: string;
  email: string;
  name: string;
}

interface WizardProps {
  mode: "create" | "import";
  role?: "admin" | "customer";
  quotaSummary?: WizardQuotaSummary;
  users?: WizardOwnerOption[];
  redirectPrefix?: string;
  onCreated?: (site: SiteRecord, job: AgentJob) => void;
  notify?: (msg: string, tone?: "success" | "error") => void;
}

export function CreateAndImportWizards({
  mode,
  role = "admin",
  quotaSummary,
  users = [],
  redirectPrefix,
  onCreated,
  notify: notifyProp,
}: WizardProps) {
  const router = useRouter();
  const { notify: toastNotify } = useToast();
  const notify = React.useCallback(
    (msg: string, tone: "success" | "error" | "info" = "success") => {
      if (notifyProp) {
        notifyProp(msg, tone === "error" ? "error" : "success");
      } else {
        toastNotify(msg, tone);
      }
    },
    [notifyProp, toastNotify]
  );

  const [ownerId, setOwnerId] = useState("");
  const [domain, setDomain] = useState("");
  const [siteTitle, setSiteTitle] = useState("My WordPress Website");
  const [wpAdminUser, setWpAdminUser] = useState("wpadmin");
  const [wpAdminEmail, setWpAdminEmail] = useState("admin@example.com");
  const [wpAdminPassword, setWpAdminPassword] = useState("");

  // Import-specific state
  const [filesArchiveName, setFilesArchiveName] = useState("");
  const [sqlDumpName, setSqlDumpName] = useState("");
  const [tablePrefix, setTablePrefix] = useState("wp_");
  const [replaceDomain, setReplaceDomain] = useState(false);
  const [oldDomain, setOldDomain] = useState("");
  const [dbName, setDbName] = useState("");
  const [dbUser, setDbUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [customDbConfig, setCustomDbConfig] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadingSql, setUploadingSql] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Nginx & PHP defaults (clamped cleanly for customers)
  const [includeWww, setIncludeWww] = useState(true);
  const [canonicalHost, setCanonicalHost] = useState<CanonicalHost>("apex");
  const [clientMaxBodySizeMb, setClientMaxBodySizeMb] = useState(128);
  const [blockXmlRpc, setBlockXmlRpc] = useState(true);
  const [staticCacheDays, setStaticCacheDays] = useState(30);
  const [enableGzip, setEnableGzip] = useState(true);

  const [phpVersion, setPhpVersion] = useState<PhpVersion>("8.3");
  const [memoryLimitMb, setMemoryLimitMb] = useState(256);

  const [submitting, setSubmitting] = useState(false);

  const quotaBlockedSiteLimit = Boolean(
    role === "customer" &&
      quotaSummary &&
      quotaSummary.sitesUsed >= quotaSummary.maxSites
  );
  const quotaBlockedStorage = Boolean(
    role === "customer" &&
      quotaSummary &&
      (quotaSummary.storageExceeded ||
        quotaSummary.storageUsedMb >= quotaSummary.storageLimitMb)
  );
  const quotaBlocked = quotaBlockedSiteLimit || quotaBlockedStorage;

  async function handleChunkedFileUpload(
    file: File,
    kind: "archive" | "sql"
  ) {
    if (quotaBlockedStorage) {
      notify(
        "Storage quota exceeded. Clear pending uploads or free space first.",
        "error"
      );
      return;
    }

    const chunkSize = 8 * 1024 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

    if (kind === "archive") setUploadingFiles(true);
    else setUploadingSql(true);
    setUploadProgress(0);

    try {
      for (let i = 0; i < totalChunks; i++) {
        const slice = file.slice(i * chunkSize, (i + 1) * chunkSize);
        const form = new FormData();
        form.append("file", slice, file.name);
        form.append("fileName", file.name);
        form.append("chunkIndex", String(i));
        form.append("totalChunks", String(totalChunks));
        form.append("totalSize", String(file.size));

        const res = await fetch("/api/upload", {
          method: "POST",
          body: form,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Upload failed");

        setUploadProgress(Math.round(((i + 1) / totalChunks) * 100));

        if (kind === "archive") {
          setFilesArchiveName(data.fileName);
          if (data.detectedDbName) setDbName(data.detectedDbName);
          if (data.detectedDbUser) setDbUser(data.detectedDbUser);
          if (data.detectedDbPassword) setDbPassword(data.detectedDbPassword);
          if (data.detectedTablePrefix) setTablePrefix(data.detectedTablePrefix);
        } else {
          setSqlDumpName(data.fileName);
          if (data.detectedDbName && !dbName) setDbName(data.detectedDbName);
          if (data.detectedDbUser && !dbUser) setDbUser(data.detectedDbUser);
          if (data.detectedDbPassword && !dbPassword)
            setDbPassword(data.detectedDbPassword);
          if (data.detectedTablePrefix) {
            setTablePrefix(data.detectedTablePrefix);
          }
          if (data.detectedOldDomain) {
            setOldDomain(data.detectedOldDomain);
            if (!domain) setDomain(data.detectedOldDomain);
          }
        }
      }
      notify(`Uploaded ${file.name}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Upload failed", "error");
    } finally {
      setUploadingFiles(false);
      setUploadingSql(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (quotaBlocked) {
      notify(
        "Your account quota limit has been reached. Free up space or contact your administrator.",
        "error"
      );
      return;
    }

    setSubmitting(true);
    try {
      const safeUploadMb =
        role === "customer"
          ? Math.min(256, clientMaxBodySizeMb)
          : clientMaxBodySizeMb;
      const safeMemoryMb =
        role === "customer" ? Math.min(512, memoryLimitMb) : memoryLimitMb;

      const nginxOptions =
        role === "customer"
          ? {
              includeWww,
              canonicalHost,
              httpsRedirect: true,
              clientMaxBodySizeMb: safeUploadMb,
              blockXmlRpc,
              staticCacheDays,
              enableGzip,
              enableHsts: false,
            }
          : {
              includeWww,
              canonicalHost,
              httpsRedirect: true,
              clientMaxBodySizeMb: safeUploadMb,
              blockXmlRpc,
              staticCacheDays,
              enableGzip,
              enableHsts: false,
              extraDirectives: "",
            };

      const phpOptions = {
        phpVersion,
        memoryLimitMb: safeMemoryMb,
        maxExecutionTime: 300,
        uploadMaxFilesizeMb: safeUploadMb,
        maxChildren: 10,
      };

      const payload =
        mode === "create"
          ? {
              mode: "fresh",
              ...(role === "admin" && ownerId ? { ownerId } : {}),
              domain: domain.trim().toLowerCase(),
              siteTitle,
              wpAdminUser,
              wpAdminEmail,
              wpAdminPassword: wpAdminPassword || undefined,
              dbName: dbName.trim() || undefined,
              dbUser: dbUser.trim() || undefined,
              dbPassword: dbPassword.trim() || undefined,
              nginxOptions,
              phpOptions,
            }
          : {
              mode: "import",
              ...(role === "admin" && ownerId ? { ownerId } : {}),
              domain: domain.trim().toLowerCase(),
              oldDomain: oldDomain.trim(),
              replaceDomain,
              forceHttpsReplace: false,
              tablePrefix,
              filesArchiveName: filesArchiveName.trim(),
              sqlDumpName: sqlDumpName.trim(),
              dbName: dbName.trim() || undefined,
              dbUser: dbUser.trim() || undefined,
              dbPassword: dbPassword.trim() || undefined,
              nginxOptions,
              phpOptions,
            };

      const res = await fetch("/api/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to provision site");

      notify(
        mode === "create"
          ? `Created WordPress site ${data.site.domain}`
          : `Imported WordPress site ${data.site.domain}`
      );

      if (onCreated) {
        onCreated(data.site, data.job);
      } else {
        const prefix =
          redirectPrefix || (role === "admin" ? "/admin/sites" : "/sites");
        router.push(`${prefix}/${data.site.id}`);
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSubmitting(false);
    }
  }

  const cleanPreviewDomain = domain.trim().toLowerCase() || "example.com";

  return (
    <div className="space-y-6">
      {quotaBlocked && quotaSummary && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-rose-300 bg-rose-50 px-5 py-4 text-xs text-rose-950"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-rose-600"
              aria-hidden="true"
            />
            <div>
              <div className="text-sm font-bold text-rose-900">
                {quotaBlockedStorage
                  ? "Storage Quota Reached"
                  : "Site Limit Reached"}
              </div>
              <p className="mt-0.5 leading-relaxed text-rose-800">
                {quotaBlockedStorage
                  ? `You are currently using ${quotaSummary.storageUsedMb} MB of ${quotaSummary.storageLimitMb} MB. Clear pending uploads or delete unused resources before creating or importing sites.`
                  : `You are using ${quotaSummary.sitesUsed} of ${quotaSummary.maxSites} allowed sites on your plan.`}
              </p>
            </div>
          </div>
          <Link
            href="/account"
            className="inline-flex shrink-0 items-center rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-600"
          >
            View Account &amp; Storage →
          </Link>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
              {mode === "create" ? (
                <>
                  <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Fresh WordPress Installer
                </>
              ) : (
                <>
                  <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                  WordPress Site &amp; SQL Importer
                </>
              )}
            </span>
            <h1 className="mt-2.5 text-xl font-bold tracking-tight text-slate-900">
              {mode === "create"
                ? "Create a New WordPress Site"
                : "Import an Existing WordPress Site (.zip / .tar.gz + .sql)"}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              Provisions an isolated WordPress root, MariaDB database, PHP-FPM
              pool, and validated Nginx configuration.
            </p>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Step 1 */}
            <div className="space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/50 p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Globe className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                1. Domain &amp;{" "}
                {mode === "create"
                  ? "WordPress Setup"
                  : "Backup Archive & SQL"}
              </div>

              {role === "admin" && users.length > 0 && (
                <div>
                  <label
                    htmlFor="wiz-owner"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Site Owner
                  </label>
                  <select
                    id="wiz-owner"
                    name="ownerId"
                    value={ownerId}
                    onChange={(e) => setOwnerId(e.target.value)}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900"
                  >
                    <option value="">Admin (My Sites)</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label
                  htmlFor="wiz-domain"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Domain Name (without https://)
                </label>
                <input
                  id="wiz-domain"
                  name="domain"
                  type="text"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                  placeholder="example.com"
                  value={domain}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDomain(val);
                    if (val.includes(".")) {
                      setWpAdminEmail(`admin@${val.trim().toLowerCase()}`);
                    }
                  }}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              {mode === "create" ? (
                <>
                  <div>
                    <label
                      htmlFor="wiz-title"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Site Title
                    </label>
                    <input
                      id="wiz-title"
                      name="siteTitle"
                      type="text"
                      required
                      value={siteTitle}
                      onChange={(e) => setSiteTitle(e.target.value)}
                      className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="wiz-admin-user"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        WP Admin Username
                      </label>
                      <input
                        id="wiz-admin-user"
                        name="wpAdminUser"
                        type="text"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        required
                        value={wpAdminUser}
                        onChange={(e) => setWpAdminUser(e.target.value)}
                        className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="wiz-admin-email"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        WP Admin Email
                      </label>
                      <input
                        id="wiz-admin-email"
                        name="wpAdminEmail"
                        type="email"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        required
                        value={wpAdminEmail}
                        onChange={(e) => setWpAdminEmail(e.target.value)}
                        className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="wiz-admin-pass"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      WP Admin Password (optional — auto-generated if empty)
                    </label>
                    <input
                      id="wiz-admin-pass"
                      name="wpAdminPassword"
                      type="password"
                      autoComplete="new-password"
                      placeholder="Leave blank to auto-generate strong password"
                      value={wpAdminPassword}
                      onChange={(e) => setWpAdminPassword(e.target.value)}
                      className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900"
                    />
                  </div>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setCustomDbConfig(!customDbConfig)}
                      className="text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                    >
                      {customDbConfig
                        ? "− Use auto-generated database credentials"
                        : "+ Custom MariaDB credentials (optional)"}
                    </button>
                    {customDbConfig && (
                      <div className="mt-2.5 grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 sm:grid-cols-3">
                        <div>
                          <label
                            htmlFor="wiz-db-name"
                            className="block text-[11px] font-semibold text-slate-700"
                          >
                            DB Name
                          </label>
                          <input
                            id="wiz-db-name"
                            type="text"
                            spellCheck={false}
                            placeholder="Auto"
                            value={dbName}
                            onChange={(e) => setDbName(e.target.value)}
                            className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="wiz-db-user"
                            className="block text-[11px] font-semibold text-slate-700"
                          >
                            DB User
                          </label>
                          <input
                            id="wiz-db-user"
                            type="text"
                            spellCheck={false}
                            placeholder="Auto"
                            value={dbUser}
                            onChange={(e) => setDbUser(e.target.value)}
                            className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="wiz-db-pass"
                            className="block text-[11px] font-semibold text-slate-700"
                          >
                            DB Password
                          </label>
                          <input
                            id="wiz-db-pass"
                            type="password"
                            autoComplete="new-password"
                            placeholder="Auto"
                            value={dbPassword}
                            onChange={(e) => setDbPassword(e.target.value)}
                            className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-dashed border-indigo-300 bg-white p-3.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <FileArchive
                          className="h-4 w-4 text-indigo-600"
                          aria-hidden="true"
                        />
                        Site Files (.zip / .tar.gz)
                      </div>
                      <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                        {filesArchiveName || "No archive uploaded yet"}
                      </p>
                      <label className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                        <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                        {uploadingFiles
                          ? `Uploading (${uploadProgress}%)...`
                          : "Choose Archive"}
                        <input
                          type="file"
                          accept=".zip,.tar.gz,.tgz,.tar"
                          disabled={quotaBlockedStorage}
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleChunkedFileUpload(f, "archive");
                          }}
                        />
                      </label>
                    </div>

                    <div className="rounded-xl border border-dashed border-indigo-300 bg-white p-3.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <Database
                          className="h-4 w-4 text-violet-600"
                          aria-hidden="true"
                        />
                        SQL Dump (.sql / .sql.gz)
                      </div>
                      <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                        {sqlDumpName || "No SQL dump uploaded yet"}
                      </p>
                      <label className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100">
                        <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                        {uploadingSql
                          ? `Uploading (${uploadProgress}%)...`
                          : "Choose SQL Dump"}
                        <input
                          type="file"
                          accept=".sql,.sql.gz,.gz"
                          disabled={quotaBlockedStorage}
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleChunkedFileUpload(f, "sql");
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="wiz-prefix"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Table Prefix
                      </label>
                      <input
                        id="wiz-prefix"
                        type="text"
                        spellCheck={false}
                        value={tablePrefix}
                        onChange={(e) => setTablePrefix(e.target.value)}
                        className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="flex flex-col justify-end">
                      <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={replaceDomain}
                          onChange={(e) => setReplaceDomain(e.target.checked)}
                          className="h-4 w-4 rounded accent-indigo-600"
                        />
                        Replace domain URLs in SQL
                      </label>
                    </div>
                  </div>

                  {replaceDomain && (
                    <div>
                      <label
                        htmlFor="wiz-old-domain"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Previous Domain in SQL (replaced with{" "}
                        {cleanPreviewDomain})
                      </label>
                      <input
                        id="wiz-old-domain"
                        type="text"
                        spellCheck={false}
                        placeholder="old-example.com"
                        value={oldDomain}
                        onChange={(e) => setOldDomain(e.target.value)}
                        className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  )}

                  <details className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <summary className="cursor-pointer text-xs font-semibold text-slate-700 select-none">
                      Database credentials (auto-detected if present in archive)
                    </summary>
                    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <div>
                        <label
                          htmlFor="wiz-imp-dbname"
                          className="block text-[11px] font-semibold text-slate-600"
                        >
                          DB Name
                        </label>
                        <input
                          id="wiz-imp-dbname"
                          type="text"
                          spellCheck={false}
                          placeholder="Auto"
                          value={dbName}
                          onChange={(e) => setDbName(e.target.value)}
                          className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="wiz-imp-dbuser"
                          className="block text-[11px] font-semibold text-slate-600"
                        >
                          DB User
                        </label>
                        <input
                          id="wiz-imp-dbuser"
                          type="text"
                          spellCheck={false}
                          placeholder="Auto"
                          value={dbUser}
                          onChange={(e) => setDbUser(e.target.value)}
                          className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="wiz-imp-dbpass"
                          className="block text-[11px] font-semibold text-slate-600"
                        >
                          DB Password
                        </label>
                        <input
                          id="wiz-imp-dbpass"
                          type="password"
                          autoComplete="new-password"
                          placeholder="Auto"
                          value={dbPassword}
                          onChange={(e) => setDbPassword(e.target.value)}
                          className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>
                  </details>
                </>
              )}
            </div>

            {/* Step 2 */}
            <div className="space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/50 p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Sparkles
                    className="h-4 w-4 text-indigo-600"
                    aria-hidden="true"
                  />
                  2. PHP &amp; Nginx Configuration
                </div>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  Validated Automatically
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <span className="block text-xs font-semibold text-slate-700">
                    PHP-FPM Version
                  </span>
                  <div className="mt-1.5 grid grid-cols-3 gap-2">
                    {(["8.1", "8.2", "8.3"] as PhpVersion[]).map((ver) => (
                      <button
                        key={ver}
                        type="button"
                        onClick={() => setPhpVersion(ver)}
                        className={`rounded-xl border py-2 text-xs font-bold transition ${
                          phpVersion === ver
                            ? "border-indigo-600 bg-indigo-600 text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {ver}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="wiz-upload-size"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Max Upload Size
                  </label>
                  <select
                    id="wiz-upload-size"
                    value={clientMaxBodySizeMb}
                    onChange={(e) =>
                      setClientMaxBodySizeMb(Number(e.target.value))
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <option value={64}>64 MB</option>
                    <option value={128}>128 MB (Recommended)</option>
                    <option value={256}>256 MB</option>
                    {role === "admin" && (
                      <>
                        <option value={512}>512 MB</option>
                        <option value={1024}>1024 MB (1 GB)</option>
                      </>
                    )}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="wiz-canonical"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Canonical Host Redirect
                  </label>
                  <select
                    id="wiz-canonical"
                    value={canonicalHost}
                    onChange={(e) =>
                      setCanonicalHost(e.target.value as CanonicalHost)
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <option value="apex">
                      www.{cleanPreviewDomain} → {cleanPreviewDomain}
                    </option>
                    <option value="www">
                      {cleanPreviewDomain} → www.{cleanPreviewDomain}
                    </option>
                    <option value="none">No redirect</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="wiz-mem"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    PHP Memory Limit
                  </label>
                  <select
                    id="wiz-mem"
                    value={memoryLimitMb}
                    onChange={(e) => setMemoryLimitMb(Number(e.target.value))}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <option value={128}>128 MB</option>
                    <option value={256}>256 MB (Recommended)</option>
                    <option value={512}>512 MB</option>
                    {role === "admin" && <option value={1024}>1024 MB</option>}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-xs">
                  <span className="font-medium text-slate-700">
                    Serve <code className="font-mono">www</code> alias
                  </span>
                  <input
                    type="checkbox"
                    checked={includeWww}
                    onChange={(e) => setIncludeWww(e.target.checked)}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-xs">
                  <span className="font-medium text-slate-700">
                    Block <code className="font-mono">xmlrpc.php</code>
                  </span>
                  <input
                    type="checkbox"
                    checked={blockXmlRpc}
                    onChange={(e) => setBlockXmlRpc(e.target.checked)}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-xs">
                  <span className="font-medium text-slate-700">
                    Gzip compression
                  </span>
                  <input
                    type="checkbox"
                    checked={enableGzip}
                    onChange={(e) => setEnableGzip(e.target.checked)}
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-xs">
                  <span className="font-medium text-slate-700">
                    30-day static cache
                  </span>
                  <input
                    type="checkbox"
                    checked={staticCacheDays > 0}
                    onChange={(e) =>
                      setStaticCacheDays(e.target.checked ? 30 : 0)
                    }
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-[11px] text-indigo-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck
                    className="h-3.5 w-3.5 text-indigo-600"
                    aria-hidden="true"
                  />
                  Isolated Provisioning
                </div>
                <p className="mt-0.5 text-indigo-800/90">
                  Every site gets an isolated Linux user, PHP pool, and MariaDB
                  database inside <code className="font-mono">/opt/wpcloud</code>.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-100 pt-5">
            <button
              type="submit"
              disabled={
                submitting ||
                quotaBlocked ||
                (mode === "import" && (!filesArchiveName || !sqlDumpName))
              }
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RefreshCw
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                  Provisioning...
                </>
              ) : mode === "create" ? (
                <>
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  Create WordPress Site
                </>
              ) : (
                <>
                  <UploadCloud className="h-4 w-4" aria-hidden="true" />
                  Import WordPress Site
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
