"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  Globe,
  HardDrive,
  Lock,
  Mail,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  UserCheck,
  Wrench,
} from "lucide-react";
import type {
  DnsCheckReport,
  NginxSiteOptions,
  PhpPoolOptions,
  PhpVersion,
  SiteRecord,
  WpSmtpConfig,
} from "@wpcloud/shared";
import { NativeModalDialog } from "./NativeModalDialog";
import {
  AssignSiteOwnerModal,
  type AssignableCustomerOption,
} from "./AssignSiteOwnerModal";
import { useToast } from "./ToastProvider";

interface SiteDetailWorkspaceProps {
  siteId: string;
  role?: "admin" | "customer";
  backHref?: string;
  mailHref?: string;
  onBack?: () => void;
  onSiteUpdated?: () => void;
  onOpenMailTab?: (domain: string) => void;
  notify?: (msg: string, tone?: "success" | "error") => void;
}

type SiteTab =
  | "overview"
  | "dns_ssl"
  | "wp_smtp"
  | "php_nginx"
  | "database"
  | "logs";

function clampForRole(
  role: "admin" | "customer",
  nginx: NginxSiteOptions,
  php: PhpPoolOptions
): { nginx: NginxSiteOptions; php: PhpPoolOptions } {
  if (role === "admin") {
    return { nginx, php };
  }
  return {
    nginx: {
      ...nginx,
      clientMaxBodySizeMb: Math.min(256, Math.max(8, nginx.clientMaxBodySizeMb)),
      extraDirectives: "",
    },
    php: {
      ...php,
      memoryLimitMb: Math.min(512, Math.max(64, php.memoryLimitMb)),
      maxExecutionTime: Math.min(300, Math.max(30, php.maxExecutionTime)),
      uploadMaxFilesizeMb: Math.min(256, Math.max(8, php.uploadMaxFilesizeMb)),
      maxChildren: Math.min(10, Math.max(2, php.maxChildren)),
    },
  };
}

export function SiteDetailWorkspace({
  siteId,
  role = "admin",
  backHref,
  mailHref,
  onBack,
  onSiteUpdated,
  onOpenMailTab,
  notify: notifyProp,
}: SiteDetailWorkspaceProps) {
  const router = useRouter();
  const { notify: toastNotify } = useToast();
  const notify = useCallback(
    (msg: string, tone: "success" | "error" | "info" = "success") => {
      if (notifyProp) {
        notifyProp(msg, tone === "error" ? "error" : "success");
      } else {
        toastNotify(msg, tone);
      }
    },
    [notifyProp, toastNotify]
  );

  const resolvedBackHref =
    backHref || (role === "admin" ? "/admin/sites" : "/dashboard");
  const resolvedMailHref =
    mailHref || (role === "admin" ? "/admin/mail" : "/mail-server");

  const [activeTab, setActiveTab] = useState<SiteTab>("overview");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [site, setSite] = useState<SiteRecord | null>(null);
  const [nginxConfigText, setNginxConfigText] = useState("");
  const [phpPoolConfigText, setPhpPoolConfigText] = useState("");
  const [logs, setLogs] = useState<{
    access: string;
    error: string;
    phpError: string;
  }>({ access: "", error: "", phpError: "" });
  const [selectedLogType, setSelectedLogType] = useState<
    "access" | "error" | "phpError"
  >("access");
  const [dnsReport, setDnsReport] = useState<DnsCheckReport | null>(null);
  const [vpsIpv4, setVpsIpv4] = useState("");
  const [adminerPort, setAdminerPort] = useState(7071);
  const [assignableUsers, setAssignableUsers] = useState<
    AssignableCustomerOption[]
  >([]);
  const [hasMatchingMailDomain, setHasMatchingMailDomain] = useState(false);
  const [assignModalOpen, setAssignModalOpen] = useState(false);

  const [nginxForm, setNginxForm] = useState<NginxSiteOptions | null>(null);
  const [phpForm, setPhpForm] = useState<PhpPoolOptions | null>(null);
  const [smtpForm, setSmtpForm] = useState<WpSmtpConfig | null>(null);
  const [wpCliOutput, setWpCliOutput] = useState("");
  const [searchFrom, setSearchFrom] = useState("");
  const [searchTo, setSearchTo] = useState("");

  const [lifecycleAction, setLifecycleAction] = useState<
    "disable" | "delete" | null
  >(null);
  const [confirmKeywordInput, setConfirmKeywordInput] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [lifecycleError, setLifecycleError] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadSiteDetails = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`/api/sites/${siteId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load site");

      setSite(data.site);
      setNginxConfigText(data.nginxConfig || "");
      setPhpPoolConfigText(data.phpPoolConfig || "");
      setLogs(data.logs || { access: "", error: "", phpError: "" });
      setDnsReport(data.dnsReport || null);
      setVpsIpv4(data.vpsIpv4 || "");
      setAdminerPort(data.adminerPort || 7071);
      if (role === "admin") {
        setAssignableUsers(Array.isArray(data.users) ? data.users : []);
        setHasMatchingMailDomain(Boolean(data.hasMatchingMailDomain));
      }

      const clamped = clampForRole(
        role,
        data.site.nginxOptions,
        data.site.phpOptions
      );
      setNginxForm(clamped.nginx);
      setPhpForm(clamped.php);
      setSmtpForm(data.site.smtpConfig);
      setSearchFrom(`http://${data.site.domain}`);
      setSearchTo(`https://${data.site.domain}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not load site";
      setLoadError(msg);
      notify(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [siteId, role, notify]);

  useEffect(() => {
    void loadSiteDetails();
  }, [loadSiteDetails]);

  function copyText(key: string, value: string) {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  function handleNavigateBack() {
    if (onBack) onBack();
    else router.push(resolvedBackHref);
  }

  function handleNavigateMail(domain: string) {
    if (onOpenMailTab) onOpenMailTab(domain);
    else router.push(`${resolvedMailHref}?domain=${encodeURIComponent(domain)}`);
  }

  async function handleSaveNginx(e: React.FormEvent) {
    e.preventDefault();
    if (!nginxForm) return;
    setBusyAction("nginx");
    try {
      const payloadOptions =
        role === "customer"
          ? {
              includeWww: nginxForm.includeWww,
              canonicalHost: nginxForm.canonicalHost,
              httpsRedirect: nginxForm.httpsRedirect,
              clientMaxBodySizeMb: Math.min(256, nginxForm.clientMaxBodySizeMb),
              blockXmlRpc: nginxForm.blockXmlRpc,
              staticCacheDays: nginxForm.staticCacheDays,
              enableGzip: nginxForm.enableGzip,
              enableHsts: nginxForm.enableHsts,
            }
          : nginxForm;

      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_nginx",
          nginxOptions: payloadOptions,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update Nginx config");
      setSite(data.site);
      setNginxConfigText(data.configContent);
      onSiteUpdated?.();
      notify(`Updated Nginx settings for ${data.site.domain}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Nginx update failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSavePhp(e: React.FormEvent) {
    e.preventDefault();
    if (!phpForm) return;
    setBusyAction("php");
    try {
      const payloadOptions =
        role === "customer"
          ? {
              phpVersion: phpForm.phpVersion,
              memoryLimitMb: Math.min(512, phpForm.memoryLimitMb),
              maxExecutionTime: Math.min(300, phpForm.maxExecutionTime),
              uploadMaxFilesizeMb: Math.min(256, phpForm.uploadMaxFilesizeMb),
              maxChildren: Math.min(10, phpForm.maxChildren),
            }
          : phpForm;

      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_php",
          phpOptions: payloadOptions,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update PHP pool");
      setSite(data.site);
      setPhpPoolConfigText(data.poolContent);
      onSiteUpdated?.();
      notify(`Switched ${data.site.domain} to PHP ${data.site.phpVersion}-FPM`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "PHP update failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCheckDns() {
    setBusyAction("dns");
    try {
      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check_dns" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "DNS check failed");
      setDnsReport(data.dnsReport);
      if (data.dnsReport?.readyForSsl) {
        await loadSiteDetails();
      }
      onSiteUpdated?.();
      notify(
        data.dnsReport.readyForSsl
          ? `DNS verified! ${site?.domain} points to ${vpsIpv4 || "your VPS"}.`
          : "Checked live DNS — see record status below.",
        data.dnsReport.readyForSsl ? "success" : "info"
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "DNS check failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleIssueSsl() {
    setBusyAction("ssl");
    try {
      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "issue_ssl", force: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "SSL issuance failed");
      await loadSiteDetails();
      onSiteUpdated?.();
      notify(`Issued Let's Encrypt SSL certificate for ${site?.domain}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "SSL issuance failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunWpCli(
    operation: string,
    params?: Record<string, string>
  ) {
    setBusyAction(`wp_${operation}`);
    try {
      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "wp_cli",
          operation,
          params,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "WP-CLI command failed");
      setWpCliOutput(data.output || "Command completed.");
      await loadSiteDetails();
      notify("WP-CLI command completed.");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "WP-CLI failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    if (!smtpForm) return;
    setBusyAction("smtp");
    try {
      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_smtp",
          smtpConfig: smtpForm,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save SMTP config");
      setSite(data.site);
      notify("Updated WordPress SMTP configuration.");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "SMTP update failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  function openLifecyclePrompt(action: "disable" | "delete") {
    setLifecycleAction(action);
    setConfirmKeywordInput("");
    setConfirmPassword("");
    setLifecycleError("");
  }

  async function handleEnableSite() {
    if (!site || site.status === "running") return;
    setBusyAction("status");
    try {
      const res = await fetch(`/api/sites/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Enable failed");
      setSite(data.site);
      onSiteUpdated?.();
      notify(`Enabled ${site.domain}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmLifecycleAction(e: React.FormEvent) {
    e.preventDefault();
    if (!site || !lifecycleAction) return;
    const expectedKeyword = lifecycleAction === "disable" ? "DISABLE" : "DELETE";
    if (confirmKeywordInput.trim() !== expectedKeyword) {
      setLifecycleError(`Type ${expectedKeyword} exactly to continue.`);
      return;
    }
    if (!confirmPassword) {
      setLifecycleError(
        role === "admin"
          ? "Enter your WPCloud admin password."
          : "Enter your account password."
      );
      return;
    }

    setLifecycleError("");
    setBusyAction(lifecycleAction);
    try {
      if (lifecycleAction === "disable") {
        const res = await fetch(`/api/sites/${siteId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "disable",
            confirmKeyword: confirmKeywordInput.trim(),
            password: confirmPassword,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Disable failed");
        setSite(data.site);
        setLifecycleAction(null);
        setConfirmPassword("");
        onSiteUpdated?.();
        notify(`Disabled ${site.domain}`);
      } else {
        const res = await fetch(`/api/sites/${siteId}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirmKeyword: confirmKeywordInput.trim(),
            password: confirmPassword,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Delete failed");
        setLifecycleAction(null);
        setConfirmPassword("");
        onSiteUpdated?.();
        notify(`Deleted ${site.domain} and reclaimed disk space.`);
        handleNavigateBack();
      }
    } catch (err: unknown) {
      setLifecycleError(
        err instanceof Error ? err.message : "Verification failed"
      );
    } finally {
      setBusyAction(null);
    }
  }

  const adminerHref = useMemo(() => {
    if (!site) return "/adminer/";
    const query = `?server=127.0.0.1&username=${encodeURIComponent(
      site.dbUser
    )}&db=${encodeURIComponent(site.dbName)}`;
    if (
      typeof window !== "undefined" &&
      vpsIpv4 &&
      (window.location.protocol !== "https:" ||
        (window.location.port !== "" && window.location.port !== "443"))
    ) {
      return `http://${vpsIpv4}:${adminerPort}/${query}`;
    }
    return `/adminer/${query}`;
  }, [site, vpsIpv4, adminerPort]);

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw className="h-4 w-4 animate-spin text-indigo-600" aria-hidden="true" />
          Loading site workspace...
        </div>
      </div>
    );
  }

  if (!site) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-white p-8 shadow-2xs">
        <p className="text-sm font-semibold text-slate-900">
          Could not load WordPress site
        </p>
        <p className="mt-1 text-xs text-rose-700">{loadError || "Site not found."}</p>
        <button
          type="button"
          onClick={handleNavigateBack}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to Sites
        </button>
      </div>
    );
  }

  const tabs: { id: SiteTab; label: string; icon: React.ReactNode }[] = [
    {
      id: "overview",
      label: "Overview",
      icon: <Globe className="h-4 w-4" aria-hidden="true" />,
    },
    {
      id: "dns_ssl",
      label: "DNS & SSL",
      icon: <Lock className="h-4 w-4" aria-hidden="true" />,
    },
    {
      id: "wp_smtp",
      label: "WordPress & SMTP",
      icon: <Wrench className="h-4 w-4" aria-hidden="true" />,
    },
    {
      id: "php_nginx",
      label: "PHP & Nginx",
      icon: <Cpu className="h-4 w-4" aria-hidden="true" />,
    },
    {
      id: "database",
      label: "Database",
      icon: <Database className="h-4 w-4" aria-hidden="true" />,
    },
    {
      id: "logs",
      label: "Logs",
      icon: <FileText className="h-4 w-4" aria-hidden="true" />,
    },
  ];

  const siteUrl = `${site.sslEnabled ? "https" : "http"}://${site.domain}`;
  const isDomainConnected = Boolean(site.dnsVerified || site.sslEnabled);
  const previewUrl =
    !isDomainConnected && site.previewPort && vpsIpv4
      ? `http://${vpsIpv4}:${site.previewPort}`
      : null;
  const isStorageMaintenance = site.maintenanceReason === "storage_exceeded";

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={handleNavigateBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Sites
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                {site.domain}
              </h1>
              {isStorageMaintenance ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-600/20">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  Maintenance (Storage)
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    site.status === "running"
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20"
                      : "bg-amber-50 text-amber-800 ring-1 ring-amber-600/20"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      site.status === "running"
                        ? "bg-emerald-500"
                        : "bg-amber-500"
                    }`}
                  />
                  {site.status === "running" ? "Running" : "Disabled"}
                </span>
              )}
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-medium text-slate-700">
                PHP {site.phpVersion}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  site.sslEnabled
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-800"
                }`}
              >
                {site.sslEnabled ? "HTTPS Active" : "HTTP Only"}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {site.mode === "imported" ? "Imported WordPress site" : "Fresh WordPress install"} •{" "}
              <span className="font-mono">{site.diskUsageMb} MB</span> disk
              {role === "admin" && (
                <>
                  {" "}
                  • <span className="font-mono">{site.rootPath}</span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              IP Preview <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
          <a
            href={siteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Visit Site <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <a
            href={`${siteUrl}/wp-admin`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
          >
            WP Admin <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      {/* Storage Maintenance Mode Alert Banner */}
      {isStorageMaintenance && (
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
                Storage Maintenance Active (HTTP 503)
              </div>
              <p className="mt-0.5 leading-relaxed text-rose-800">
                This site is currently serving a 503 maintenance page because the
                account&apos;s storage limit has been exceeded. WordPress files,
                databases, and Let&apos;s Encrypt renewals remain intact.
              </p>
            </div>
          </div>
          <Link
            href={role === "admin" ? "/admin/users" : "/account"}
            className="inline-flex shrink-0 items-center rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-600"
          >
            {role === "admin"
              ? "Manage Customer Quota →"
              : "Manage Storage & Uploads →"}
          </Link>
        </div>
      )}

      {/* 6-Tab Navigation */}
      <div
        role="tablist"
        aria-label="Site management sections"
        className="flex flex-wrap gap-1.5 rounded-2xl border border-slate-200/80 bg-white p-1.5 shadow-2xs"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            {previewUrl && (
              <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/60 p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles
                        className="h-4 w-4 text-indigo-600"
                        aria-hidden="true"
                      />
                      <h2 className="text-sm font-semibold text-slate-900">
                        Instant IP Preview (Port {site.previewPort})
                      </h2>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Test your site on the VPS IP before pointing domain DNS.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <code className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-mono text-xs font-semibold text-indigo-900 select-all">
                        {previewUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText("preview_url", previewUrl)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {copiedKey === "preview_url" ? (
                          <Check
                            className="h-3.5 w-3.5 text-emerald-600"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {copiedKey === "preview_url" ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={previewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      Open Preview <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                    <a
                      href={`${previewUrl}/wp-admin`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
                    >
                      WP Admin <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
              <h2 className="text-base font-semibold text-slate-900">
                Site Details
              </h2>
              <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    WP Admin Account
                  </dt>
                  <dd className="mt-1 text-xs font-medium text-slate-800">
                    <span className="font-mono">{site.wpAdminUser}</span> (
                    {site.wpAdminEmail})
                    {site.wpAdminPassword && (
                      <div className="mt-1 font-mono text-[11px] text-indigo-700">
                        Password: {site.wpAdminPassword}
                      </div>
                    )}
                  </dd>
                </div>

                <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Email / MX Status
                  </dt>
                  <dd className="mt-1 text-xs font-medium text-slate-800">
                    {site.detectedEmailProvider || "No external mail conflicts"}
                  </dd>
                </div>

                {role === "admin" && (
                  <>
                    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                      <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        WordPress Webroot
                      </dt>
                      <dd className="mt-1 font-mono text-xs text-slate-800">
                        {site.rootPath}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                      <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Nginx &amp; PHP Pool
                      </dt>
                      <dd className="mt-1 font-mono text-xs text-slate-800">
                        {site.nginxConfigPath}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                      <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Isolated Linux User
                      </dt>
                      <dd className="mt-1 font-mono text-xs text-slate-800">
                        {site.linuxUser}
                      </dd>
                    </div>
                  </>
                )}

                <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Disk Usage
                  </dt>
                  <dd className="mt-1 font-mono text-xs font-semibold text-slate-800">
                    {site.diskUsageMb} MB
                  </dd>
                </div>
              </dl>
            </div>

            {vpsIpv4 && (
              <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Preview Locally Before DNS Cutover
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Add to your local <code className="font-mono">hosts</code>{" "}
                      file to test <span className="font-medium">{site.domain}</span>{" "}
                      directly from your VPS.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(
                        "hosts",
                        `${vpsIpv4} ${site.domain} www.${site.domain}`
                      )
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedKey === "hosts" ? (
                      <>
                        <Check
                          className="h-3.5 w-3.5 text-emerald-600"
                          aria-hidden="true"
                        />{" "}
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
                      </>
                    )}
                  </button>
                </div>
                <pre className="mt-3 overflow-x-auto rounded-xl bg-slate-900 px-4 py-2.5 font-mono text-xs text-emerald-300">
                  {vpsIpv4} {site.domain} www.{site.domain}
                </pre>
              </div>
            )}
          </div>

          <div className="space-y-6">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
              <h2 className="text-sm font-semibold text-slate-900">
                Launch Checklist
              </h2>
              <ul className="mt-4 space-y-2.5 text-xs">
                <li className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5">
                  <span className="font-medium text-slate-700">
                    Files &amp; Database Ready
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Ready
                  </span>
                </li>
                <li className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5">
                  <span className="font-medium text-slate-700">
                    Domain DNS Pointed
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab("dns_ssl")}
                    className={`font-semibold underline ${
                      site.dnsVerified ? "text-emerald-600" : "text-amber-700"
                    }`}
                  >
                    {site.dnsVerified ? "Verified" : "Configure DNS →"}
                  </button>
                </li>
                <li className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5">
                  <span className="font-medium text-slate-700">
                    Let&apos;s Encrypt HTTPS
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab("dns_ssl")}
                    className={`font-semibold underline ${
                      site.sslEnabled ? "text-emerald-600" : "text-indigo-600"
                    }`}
                  >
                    {site.sslEnabled ? "Active" : "Issue SSL →"}
                  </button>
                </li>
              </ul>
            </div>

            {role === "admin" && (
              <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Site Ownership
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Assign this site to a customer account or move it back to
                      Admin. Storage &amp; domain quotas recalculate right away.
                    </p>
                  </div>
                </div>
                <div className="mt-3.5 rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5 text-xs">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Current Owner
                  </div>
                  <div className="mt-1 font-semibold text-slate-900">
                    {(site.ownerId || "admin") === "admin"
                      ? "Admin (Server Owner)"
                      : (() => {
                          const found = assignableUsers.find(
                            (u) => u.id === site.ownerId
                          );
                          return found
                            ? `${found.name} (${found.email})`
                            : site.ownerId;
                        })()}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAssignModalOpen(true)}
                  className="mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                >
                  <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Assign / Reassign Owner
                </button>
              </div>
            )}

            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
              <h2 className="text-sm font-semibold text-slate-900">
                Site Lifecycle
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                Disable pauses web traffic cleanly. Delete permanently removes
                files and database to free storage space.
              </p>
              <div className="mt-4 flex flex-col gap-2.5">
                {site.status === "running" ? (
                  <button
                    type="button"
                    disabled={busyAction === "disable"}
                    onClick={() => openLifecyclePrompt("disable")}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
                  >
                    Disable Site
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction === "status"}
                    onClick={handleEnableSite}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                  >
                    Enable Site
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openLifecyclePrompt("delete")}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete Site
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: DNS & SSL */}
      {activeTab === "dns_ssl" && (
        <div className="space-y-6">
          {/* Compact External Mail Notice ONLY when hasExistingMail is true */}
          {dnsReport?.emailProtection?.hasExistingMail && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50/70 px-5 py-4">
              <div className="flex items-start gap-3">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <div className="text-xs text-amber-950">
                  <span className="font-semibold">
                    Existing Email Detected (
                    {dnsReport.emailProtection.providerName}):
                  </span>{" "}
                  Leave your existing <code className="font-mono">MX</code> and{" "}
                  <code className="font-mono">TXT (SPF)</code> records untouched
                  when updating the <code className="font-mono">A</code> record
                  below.
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleNavigateMail(site.domain)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                Manage Mail &amp; Backups
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Mandatory-Only DNS Table */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Mandatory DNS Records
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Only the required records needed to point{" "}
                    <span className="font-medium text-slate-700">
                      {site.domain}
                    </span>{" "}
                    to your server.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction === "dns"}
                  onClick={handleCheckDns}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      busyAction === "dns" ? "animate-spin" : ""
                    }`}
                    aria-hidden="true"
                  />
                  {busyAction === "dns" ? "Checking DNS..." : "Check Live DNS"}
                </button>
              </div>

              <div
                tabIndex={0}
                role="region"
                aria-labelledby="site-dns-caption"
                className="table-wrapper mt-5 rounded-xl border border-slate-200/80"
              >
                <table
                  style={
                    {
                      "--label-2": '"Name"',
                      "--label-3": '"Value"',
                      "--label-4": '"TTL"',
                      "--label-5": '"Status"',
                    } as React.CSSProperties
                  }
                >
                  <caption id="site-dns-caption" className="sr-only">
                    Mandatory DNS records for {site.domain}
                  </caption>
                  <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        Type
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Name
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Value
                      </th>
                      <th scope="col" className="px-4 py-3">
                        TTL
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {(dnsReport?.instructions || []).map((rec, idx) => (
                      <tr key={`${rec.type}-${rec.name}-${idx}`}>
                        <th
                          scope="row"
                          className="px-4 py-3 font-mono font-bold text-indigo-700"
                        >
                          {rec.type}
                        </th>
                        <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                          {rec.name}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-800">
                          <div className="flex items-center gap-2">
                            <span>{rec.value || "Configured VPS IP"}</span>
                            {rec.value && (
                              <button
                                type="button"
                                onClick={() =>
                                  copyText(`dns_${idx}`, rec.value)
                                }
                                aria-label={`Copy ${rec.type} ${rec.name} value`}
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                              >
                                {copiedKey === `dns_${idx}` ? "Copied" : "Copy"}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-500">
                          {rec.ttl}s
                        </td>
                        <td className="px-4 py-3 text-right">
                          {rec.status === "matched" ? (
                            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                              Matched
                            </span>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                              Pending
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 1-Click Let's Encrypt SSL Card */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Let&apos;s Encrypt HTTPS
                </h2>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    site.sslEnabled
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {site.sslEnabled ? "Active" : "Not Issued"}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                Issues an auto-renewing TLS certificate and automatically
                updates WordPress URLs to <code className="font-mono">https://</code>.
              </p>

              {site.sslEnabled ? (
                <dl className="mt-4 space-y-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-emerald-900/70">Issuer</dt>
                    <dd className="font-semibold text-emerald-950">
                      {site.sslIssuer || "Let's Encrypt"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-emerald-900/70">Hosts</dt>
                    <dd className="font-mono font-semibold text-emerald-950">
                      {site.domain}
                      {site.nginxOptions.includeWww
                        ? `, www.${site.domain}`
                        : ""}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-emerald-900/70">Renews / Expires</dt>
                    <dd className="font-mono font-semibold text-emerald-950">
                      {site.sslExpiresAt
                        ? new Date(site.sslExpiresAt).toLocaleDateString()
                        : "Auto-renewing"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                  Point your DNS records first, then issue your free Let&apos;s
                  Encrypt SSL certificate in one click.
                </div>
              )}

              <button
                type="button"
                disabled={busyAction === "ssl"}
                onClick={handleIssueSsl}
                className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-60"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                {busyAction === "ssl"
                  ? "Issuing Let's Encrypt SSL..."
                  : site.sslEnabled
                    ? "Re-Issue / Renew SSL Certificate"
                    : "Issue Let's Encrypt SSL"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: WORDPRESS & SMTP */}
      {activeTab === "wp_smtp" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* WP-CLI Tools */}
            <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-6">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  WordPress Maintenance (WP-CLI)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  One-click core updates, cache clearing, password reset, and
                  serialized URL replacement.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunWpCli("update_core")}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-left text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span>Update WordPress Core</span>
                  <Play className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunWpCli("update_plugins")}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-left text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span>Update All Plugins</span>
                  <Play className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunWpCli("flush_cache")}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-left text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span>Flush Cache &amp; Permalinks</span>
                  <Play className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunWpCli("reset_admin_password")}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-left text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <span>Reset WP Admin Password</span>
                  <Play className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                </button>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4">
                <div className="text-xs font-semibold text-slate-800">
                  Search &amp; Replace URLs
                </div>
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="sr-from"
                      className="block text-[11px] font-semibold text-slate-600"
                    >
                      Find URL
                    </label>
                    <input
                      id="sr-from"
                      type="text"
                      spellCheck={false}
                      value={searchFrom}
                      onChange={(e) => setSearchFrom(e.target.value)}
                      className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sr-to"
                      className="block text-[11px] font-semibold text-slate-600"
                    >
                      Replace With
                    </label>
                    <input
                      id="sr-to"
                      type="text"
                      spellCheck={false}
                      value={searchTo}
                      onChange={(e) => setSearchTo(e.target.value)}
                      className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleRunWpCli("search_replace", {
                      fromUrl: searchFrom,
                      toUrl: searchTo,
                    })
                  }
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  Run Search &amp; Replace
                </button>
              </div>

              <pre className="max-h-48 overflow-auto rounded-xl bg-slate-900 p-3.5 font-mono text-xs leading-relaxed text-emerald-300">
                {wpCliOutput || "# WP-CLI output will appear here."}
              </pre>
            </div>

            {/* WordPress Outbound SMTP */}
            {smtpForm && (
              <form
                onSubmit={handleSaveSmtp}
                className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-6"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      WordPress Outbound SMTP
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Configures <code className="font-mono">wp_mail()</code> via a
                      lightweight MU-plugin.
                    </p>
                  </div>
                  <label
                    htmlFor="smtp-enabled"
                    className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800"
                  >
                    <input
                      id="smtp-enabled"
                      type="checkbox"
                      checked={smtpForm.enabled}
                      onChange={(e) =>
                        setSmtpForm({ ...smtpForm, enabled: e.target.checked })
                      }
                      className="h-4 w-4 rounded accent-indigo-600"
                    />
                    Enabled
                  </label>
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-700">
                    Mail Provider Preset
                  </span>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      {
                        id: "panel_mailbox",
                        label: "WPCloud Mail",
                        host: "127.0.0.1",
                        port: 587,
                      },
                      {
                        id: "titan",
                        label: "Titan Mail",
                        host: "smtp.titan.email",
                        port: 587,
                      },
                      {
                        id: "brevo",
                        label: "Brevo",
                        host: "smtp-relay.brevo.com",
                        port: 587,
                      },
                      {
                        id: "ses",
                        label: "Amazon SES",
                        host: "email-smtp.eu-central-1.amazonaws.com",
                        port: 587,
                      },
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          setSmtpForm({
                            ...smtpForm,
                            enabled: true,
                            provider: preset.id as WpSmtpConfig["provider"],
                            host: preset.host,
                            port: preset.port,
                          })
                        }
                        className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                          smtpForm.provider === preset.id
                            ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="smtp-host"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      SMTP Host
                    </label>
                    <input
                      id="smtp-host"
                      type="text"
                      spellCheck={false}
                      value={smtpForm.host}
                      onChange={(e) =>
                        setSmtpForm({ ...smtpForm, host: e.target.value })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="smtp-port"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Port
                    </label>
                    <input
                      id="smtp-port"
                      type="number"
                      value={smtpForm.port}
                      onChange={(e) =>
                        setSmtpForm({
                          ...smtpForm,
                          port: Number(e.target.value) || 587,
                        })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="smtp-user"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      SMTP Username
                    </label>
                    <input
                      id="smtp-user"
                      type="text"
                      spellCheck={false}
                      value={smtpForm.username}
                      onChange={(e) =>
                        setSmtpForm({
                          ...smtpForm,
                          username: e.target.value,
                          fromEmail: smtpForm.fromEmail || e.target.value,
                        })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="smtp-pass"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      SMTP Password
                    </label>
                    <input
                      id="smtp-pass"
                      type="password"
                      autoComplete="new-password"
                      value={smtpForm.password}
                      onChange={(e) =>
                        setSmtpForm({ ...smtpForm, password: e.target.value })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="smtp-from-email"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      From Email
                    </label>
                    <input
                      id="smtp-from-email"
                      type="email"
                      spellCheck={false}
                      value={smtpForm.fromEmail}
                      onChange={(e) =>
                        setSmtpForm({ ...smtpForm, fromEmail: e.target.value })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="smtp-from-name"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      From Name
                    </label>
                    <input
                      id="smtp-from-name"
                      type="text"
                      value={smtpForm.fromName}
                      onChange={(e) =>
                        setSmtpForm({ ...smtpForm, fromName: e.target.value })
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => handleNavigateMail(site.domain)}
                    className="text-xs font-semibold text-indigo-600 hover:underline"
                  >
                    Open Mail Server for {site.domain} →
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === "smtp"}
                    className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
                  >
                    <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                    {busyAction === "smtp" ? "Saving..." : "Save SMTP Config"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: PHP & NGINX */}
      {activeTab === "php_nginx" && phpForm && nginxForm && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* PHP-FPM Settings */}
            <form
              onSubmit={handleSavePhp}
              className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  PHP-FPM Runtime &amp; Limits
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Isolated per-site PHP pool.
                  {role === "customer" &&
                    " Customer safety limits apply (max 512 MB RAM, 300s timeout, 10 workers)."}
                </p>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700">
                  PHP Version
                </span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(["8.1", "8.2", "8.3"] as PhpVersion[]).map((ver) => (
                    <button
                      key={ver}
                      type="button"
                      onClick={() =>
                        setPhpForm({ ...phpForm, phpVersion: ver })
                      }
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        phpForm.phpVersion === ver
                          ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      PHP {ver}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="php-mem"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Memory (MB)
                  </label>
                  <input
                    id="php-mem"
                    type="number"
                    min={64}
                    max={role === "customer" ? 512 : 4096}
                    value={phpForm.memoryLimitMb}
                    onChange={(e) =>
                      setPhpForm({
                        ...phpForm,
                        memoryLimitMb: Math.min(
                          role === "customer" ? 512 : 4096,
                          Number(e.target.value) || 256
                        ),
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="php-exec"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Max Exec (s)
                  </label>
                  <input
                    id="php-exec"
                    type="number"
                    min={30}
                    max={role === "customer" ? 300 : 3600}
                    value={phpForm.maxExecutionTime}
                    onChange={(e) =>
                      setPhpForm({
                        ...phpForm,
                        maxExecutionTime: Math.min(
                          role === "customer" ? 300 : 3600,
                          Number(e.target.value) || 300
                        ),
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="php-children"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    FPM Workers
                  </label>
                  <input
                    id="php-children"
                    type="number"
                    min={2}
                    max={role === "customer" ? 10 : 100}
                    value={phpForm.maxChildren}
                    onChange={(e) =>
                      setPhpForm({
                        ...phpForm,
                        maxChildren: Math.min(
                          role === "customer" ? 10 : 100,
                          Number(e.target.value) || 10
                        ),
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={busyAction === "php"}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60"
              >
                <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                {busyAction === "php"
                  ? "Applying PHP Pool..."
                  : `Save PHP ${phpForm.phpVersion} Settings`}
              </button>
            </form>

            {/* Nginx Settings */}
            <form
              onSubmit={handleSaveNginx}
              className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Nginx Routing &amp; Caching
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Validated with <code className="font-mono">nginx -t</code>{" "}
                  before reloading.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-1">
                  <label
                    htmlFor="nginx-canonical"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Canonical Host
                  </label>
                  <select
                    id="nginx-canonical"
                    value={nginxForm.canonicalHost}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        canonicalHost: e.target
                          .value as NginxSiteOptions["canonicalHost"],
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <option value="apex">www → apex</option>
                    <option value="www">apex → www</option>
                    <option value="none">No redirect</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="nginx-upload-mb"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Max Upload (MB)
                  </label>
                  <input
                    id="nginx-upload-mb"
                    type="number"
                    min={8}
                    max={role === "customer" ? 256 : 2048}
                    value={nginxForm.clientMaxBodySizeMb}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        clientMaxBodySizeMb: Math.min(
                          role === "customer" ? 256 : 2048,
                          Number(e.target.value) || 128
                        ),
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label
                    htmlFor="nginx-cache-days"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Cache (Days)
                  </label>
                  <input
                    id="nginx-cache-days"
                    type="number"
                    min={0}
                    max={365}
                    value={nginxForm.staticCacheDays}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        staticCacheDays: Number(e.target.value) || 0,
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-medium text-slate-700">
                    Include <code className="font-mono">www</code> alias
                  </span>
                  <input
                    type="checkbox"
                    checked={nginxForm.includeWww}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        includeWww: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-medium text-slate-700">
                    Block <code className="font-mono">xmlrpc.php</code>
                  </span>
                  <input
                    type="checkbox"
                    checked={nginxForm.blockXmlRpc}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        blockXmlRpc: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-medium text-slate-700">
                    Gzip compression
                  </span>
                  <input
                    type="checkbox"
                    checked={nginxForm.enableGzip}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        enableGzip: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-medium text-slate-700">HSTS Header</span>
                  <input
                    type="checkbox"
                    checked={nginxForm.enableHsts}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        enableHsts: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>
              </div>

              {role === "admin" && (
                <div>
                  <label
                    htmlFor="nginx-extra"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Custom Nginx Server Directives (Admin Only)
                  </label>
                  <textarea
                    id="nginx-extra"
                    rows={3}
                    spellCheck={false}
                    placeholder="# e.g. rewrite ^/old-page$ /new-page permanent;"
                    value={nginxForm.extraDirectives}
                    onChange={(e) =>
                      setNginxForm({
                        ...nginxForm,
                        extraDirectives: e.target.value,
                      })
                    }
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={busyAction === "nginx"}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    busyAction === "nginx" ? "animate-spin" : ""
                  }`}
                  aria-hidden="true"
                />
                {busyAction === "nginx"
                  ? "Testing & Reloading Nginx..."
                  : "Save & Reload Nginx"}
              </button>
            </form>
          </div>

          {/* Progressive Disclosure for Generated Config Previews */}
          <div className="space-y-3">
            <details className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <summary className="cursor-pointer text-xs font-semibold text-slate-800 select-none">
                View generated Nginx config ({site.nginxConfigPath})
              </summary>
              <div className="mt-4 space-y-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => copyText("nginx_conf", nginxConfigText)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {copiedKey === "nginx_conf" ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
                        Nginx Config
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-96 overflow-auto rounded-xl bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {nginxConfigText}
                </pre>
              </div>
            </details>

            <details className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <summary className="cursor-pointer text-xs font-semibold text-slate-800 select-none">
                View generated PHP-FPM pool config ({site.phpPoolConfigPath})
              </summary>
              <div className="mt-4 space-y-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => copyText("php_conf", phpPoolConfigText)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {copiedKey === "php_conf" ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
                        PHP Pool Config
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-80 overflow-auto rounded-xl bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {phpPoolConfigText}
                </pre>
              </div>
            </details>
          </div>
        </div>
      )}

      {/* TAB 5: DATABASE */}
      {activeTab === "database" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
            <h2 className="text-base font-semibold text-slate-900">
              MariaDB Database Credentials
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Bound strictly to <code className="font-mono">127.0.0.1</code> and
              synced with <code className="font-mono">wp-config.php</code>.
            </p>

            <dl className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                <dt className="font-medium text-slate-500">Database Name</dt>
                <dd className="flex items-center gap-2 font-mono font-semibold text-slate-900">
                  <span>{site.dbName}</span>
                  <button
                    type="button"
                    onClick={() => copyText("db_name", site.dbName)}
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px]"
                  >
                    {copiedKey === "db_name" ? "Copied" : "Copy"}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                <dt className="font-medium text-slate-500">Database User</dt>
                <dd className="flex items-center gap-2 font-mono font-semibold text-slate-900">
                  <span>{site.dbUser}</span>
                  <button
                    type="button"
                    onClick={() => copyText("db_user", site.dbUser)}
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px]"
                  >
                    {copiedKey === "db_user" ? "Copied" : "Copy"}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                <dt className="font-medium text-slate-500">
                  Database Password
                </dt>
                <dd className="flex items-center gap-2 font-mono text-slate-900">
                  <span>{site.dbPassword}</span>
                  <button
                    type="button"
                    onClick={() => copyText("db_pass", site.dbPassword)}
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold"
                  >
                    {copiedKey === "db_pass" ? "Copied" : "Copy"}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                <dt className="font-medium text-slate-500">Table Prefix</dt>
                <dd className="font-mono font-semibold text-slate-900">
                  {site.tablePrefix}
                </dd>
              </div>
            </dl>

            <div className="mt-5">
              <a
                href={adminerHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500"
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                Open in Adminer
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
            <h2 className="text-base font-semibold text-slate-900">
              Storage &amp; Backups
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Tracks WordPress files, <code className="font-mono">wp-content/uploads</code>,
              and database storage usage.
            </p>
            <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50 p-4 text-xs text-slate-600">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <HardDrive className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                Site Disk Usage: {site.diskUsageMb} MB
              </div>
              {role === "admin" && (
                <p className="mt-1.5 font-mono text-[11px] text-slate-500">
                  Pre-delete snapshots: /opt/wpcloud/backups/{site.domain}/
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: LOGS */}
      {activeTab === "logs" && (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: "access", label: "nginx access.log" },
                  { id: "error", label: "nginx error.log" },
                  { id: "phpError", label: "php-error.log" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedLogType(item.id)}
                  className={`rounded-xl px-3.5 py-2 font-mono text-xs font-semibold transition ${
                    selectedLogType === item.id
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadSiteDetails()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
              Logs
            </button>
          </div>
          {role === "admin" && (
            <p className="mt-2 font-mono text-[11px] text-slate-400">
              {site.logsPath}/
              {selectedLogType === "phpError"
                ? "php-error.log"
                : `${selectedLogType}.log`}
            </p>
          )}
          <pre className="mt-3 max-h-[420px] overflow-auto rounded-xl bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-200">
            {logs[selectedLogType] || "No log entries recorded yet."}
          </pre>
        </div>
      )}

      {/* Disable / Delete Confirmation Dialog */}
      <NativeModalDialog
        open={Boolean(lifecycleAction)}
        onClose={() => {
          setLifecycleAction(null);
          setConfirmPassword("");
          setLifecycleError("");
        }}
        title={
          lifecycleAction === "disable"
            ? `Disable ${site.domain}?`
            : `Delete ${site.domain}?`
        }
        subtitle={
          lifecycleAction === "disable"
            ? "Pauses site traffic by removing the active Nginx vhost until re-enabled."
            : "Permanently deletes site files and MariaDB database to reclaim storage space."
        }
      >
        {lifecycleAction && (() => {
          const requiredWord =
            lifecycleAction === "disable" ? "DISABLE" : "DELETE";
          const isDelete = lifecycleAction === "delete";
          const isValid =
            confirmKeywordInput.trim() === requiredWord &&
            confirmPassword.length > 0;

          return (
            <form onSubmit={handleConfirmLifecycleAction} className="space-y-4">
              <div
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs ${
                  isDelete
                    ? "border-rose-200 bg-rose-50 text-rose-900"
                    : "border-amber-200 bg-amber-50 text-amber-950"
                }`}
              >
                <AlertTriangle
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    isDelete ? "text-rose-600" : "text-amber-600"
                  }`}
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p>
                    {isDelete ? (
                      <>
                        Deleting <strong className="font-mono">{site.domain}</strong>{" "}
                        archives an admin metadata snapshot, removes{" "}
                        <code className="font-mono">/opt/wpcloud/sites/{site.domain}</code>,
                        drops its MariaDB database &amp; user, and immediately
                        frees disk space.
                      </>
                    ) : (
                      <>
                        Disabling <strong className="font-mono">{site.domain}</strong>{" "}
                        stops HTTP/HTTPS serving without deleting WordPress files
                        or database data.
                      </>
                    )}
                  </p>
                  <p>
                    Type <strong className="font-mono">{requiredWord}</strong>{" "}
                    and enter your password to confirm.
                  </p>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-lifecycle-word"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Type <code className="font-mono">{requiredWord}</code> to
                  confirm
                </label>
                <input
                  id="confirm-lifecycle-word"
                  name="confirmKeyword"
                  type="text"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={confirmKeywordInput}
                  onChange={(e) => setConfirmKeywordInput(e.target.value)}
                  placeholder={requiredWord}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="confirm-lifecycle-password"
                  className="block text-xs font-semibold text-slate-700"
                >
                  {role === "admin"
                    ? "Your Admin Password"
                    : "Your Account Password"}
                </label>
                <input
                  id="confirm-lifecycle-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={
                    role === "admin"
                      ? "Enter admin password"
                      : "Enter account password"
                  }
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>

              {lifecycleError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
                >
                  {lifecycleError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    setLifecycleAction(null);
                    setConfirmPassword("");
                    setLifecycleError("");
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!isValid || busyAction === lifecycleAction}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                    isDelete
                      ? "bg-rose-600 hover:bg-rose-500"
                      : "bg-amber-600 hover:bg-amber-500"
                  }`}
                >
                  {busyAction === lifecycleAction
                    ? isDelete
                      ? "Deleting..."
                      : "Disabling..."
                    : isDelete
                      ? "Delete Site & Reclaim Space"
                      : "Confirm & Disable"}
                </button>
              </div>
            </form>
          );
        })()}
      </NativeModalDialog>

      {role === "admin" && (
        <AssignSiteOwnerModal
          open={assignModalOpen}
          site={site}
          users={assignableUsers}
          hasMatchingMailDomain={hasMatchingMailDomain}
          onClose={() => setAssignModalOpen(false)}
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
            void loadSiteDetails();
            onSiteUpdated?.();
          }}
        />
      )}
    </div>
  );
}
