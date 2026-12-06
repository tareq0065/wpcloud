"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";

interface AdminSettingsResponse {
  settings: {
    adminUsername: string;
    totpEnabled: boolean;
    totpSecret: string;
    totpCurrentCode: string;
    panelPort: number;
    adminerPort: number;
    panelHttps: boolean;
    vpsIpv4: string;
    vpsIpv6: string;
    contaboReverseDnsHostname: string;
    adminDomain: string;
    portalDomain: string;
    letsencryptEmail: string;
    systemFromEmail: string;
  };
}

export default function AdminSettingsPage() {
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Panel Domains & SSL
  const [adminDomain, setAdminDomain] = useState("");
  const [portalDomain, setPortalDomain] = useState("");
  const [letsencryptEmail, setLetsencryptEmail] = useState("");
  const [sslStatus, setSslStatus] = useState<{
    adminSslReady: boolean;
    portalSslReady: boolean;
    warnings: string[];
  } | null>(null);
  const [panelRestartNotice, setPanelRestartNotice] = useState<{
    adminDomain: string;
    portalDomain?: string;
    portalSslReady?: boolean;
  } | null>(null);

  // VPS Network, PTR & System Mail
  const [vpsIpv4, setVpsIpv4] = useState("");
  const [vpsIpv6, setVpsIpv6] = useState("");
  const [ptrHostname, setPtrHostname] = useState("");
  const [systemFromEmail, setSystemFromEmail] = useState("");
  const [panelHttps, setPanelHttps] = useState(true);
  const [panelPort, setPanelPort] = useState(7070);

  // Admin Password
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");

  // TOTP 2FA
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSecret, setTotpSecret] = useState("");
  const [totpCurrentCode, setTotpCurrentCode] = useState("");

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/overview");
      const data = (await res.json()) as AdminSettingsResponse & {
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to load settings");

      setAdminDomain(data.settings.adminDomain || "");
      setPortalDomain(data.settings.portalDomain || "");
      setLetsencryptEmail(data.settings.letsencryptEmail || "");
      setVpsIpv4(data.settings.vpsIpv4 || "");
      setVpsIpv6(data.settings.vpsIpv6 || "");
      setPtrHostname(data.settings.contaboReverseDnsHostname || "");
      setSystemFromEmail(data.settings.systemFromEmail || "");
      setPanelHttps(Boolean(data.settings.panelHttps));
      setPanelPort(data.settings.panelPort || 7070);
      setTotpEnabled(Boolean(data.settings.totpEnabled));
      setTotpSecret(data.settings.totpSecret || "");
      setTotpCurrentCode(data.settings.totpCurrentCode || "");
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Failed to load settings",
        "error"
      );
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  function copyValue(key: string, value: string) {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleApplyDomainsSsl(e: React.FormEvent) {
    e.preventDefault();
    setBusy("domains");
    setSslStatus(null);
    setPanelRestartNotice(null);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_panel_domains",
          adminDomain: adminDomain.trim().toLowerCase(),
          portalDomain: portalDomain.trim().toLowerCase(),
          letsencryptEmail: letsencryptEmail.trim(),
          attemptSsl: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to configure panel domains");
      }
      setSslStatus(data.sslResult || null);
      if (data.settings) {
        setAdminDomain(data.settings.adminDomain || "");
        setPortalDomain(data.settings.portalDomain || "");
        setLetsencryptEmail(data.settings.letsencryptEmail || "");
      }
      if (data.panelRestartScheduled && data.settings?.adminDomain) {
        setPanelRestartNotice({
          adminDomain: data.settings.adminDomain,
          portalDomain: data.settings.portalDomain,
          portalSslReady: Boolean(data.portalSslReady),
        });
        notify(
          "HTTPS certificate issued! Switching WPCloud Admin Panel to HTTPS on your new domain."
        );
      } else {
        notify(
          data.adminSslReady && data.portalSslReady
            ? "Configured Panel Domains & issued Let's Encrypt HTTPS!"
            : "Saved Panel Domains & Nginx ACME configs (check SSL status warnings)."
        );
        await loadSettings();
      }
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Failed to apply domains",
        "error"
      );
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveNetworkSettings(e: React.FormEvent) {
    e.preventDefault();
    setBusy("network");
    try {
      const res = await fetch("/api/admin/auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_settings",
          vpsIpv4: vpsIpv4.trim(),
          vpsIpv6: vpsIpv6.trim(),
          contaboReverseDnsHostname: ptrHostname.trim(),
          systemFromEmail: systemFromEmail.trim(),
          panelHttps,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save settings");
      notify("Saved VPS network, Reverse DNS (PTR), and system mail settings.");
      await loadSettings();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Save failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPasswordError("");

    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }

    setBusy("password");
    try {
      const res = await fetch("/api/admin/auth", {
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
      notify("Updated WPCloud admin password.");
    } catch (err: unknown) {
      setPasswordError(
        err instanceof Error ? err.message : "Password update failed"
      );
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleTotp() {
    setBusy("totp");
    try {
      const res = await fetch("/api/admin/auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_totp",
          totpEnabled: !totpEnabled,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update 2FA");
      setTotpEnabled(Boolean(data.totpEnabled));
      setTotpSecret(data.totpSecret || totpSecret);
      setTotpCurrentCode(data.currentDemoCode || "");
      notify(
        data.totpEnabled
          ? "Enabled TOTP 2-Factor Authentication for admin sign-in."
          : "Disabled TOTP 2-Factor Authentication."
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "2FA update failed", "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading settings...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          Platform Settings &amp; Security
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          Configure dual-subdomain HTTPS, VPS network &amp; Reverse DNS (PTR),
          system reset email sender, admin password, and 2FA.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Card 1: Panel Domains & Let's Encrypt HTTPS */}
        <form
          onSubmit={handleApplyDomainsSsl}
          className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
        >
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-indigo-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">
              Panel Domains &amp; Let&apos;s Encrypt HTTPS
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            Serve the Admin Console and Customer Portal on dedicated subdomains
            with auto-renewing Let&apos;s Encrypt TLS certificates.
          </p>

          <div>
            <label
              htmlFor="set-admin-domain"
              className="block text-xs font-semibold text-slate-700"
            >
              Admin Panel Domain
            </label>
            <input
              id="set-admin-domain"
              name="adminDomain"
              type="text"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              required
              placeholder="admin.example.com"
              value={adminDomain}
              onChange={(e) => setAdminDomain(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="set-portal-domain"
              className="block text-xs font-semibold text-slate-700"
            >
              Customer Portal Domain
            </label>
            <input
              id="set-portal-domain"
              name="portalDomain"
              type="text"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              required
              placeholder="portal.example.com"
              value={portalDomain}
              onChange={(e) => setPortalDomain(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="set-le-email"
              className="block text-xs font-semibold text-slate-700"
            >
              Let&apos;s Encrypt Email
            </label>
            <input
              id="set-le-email"
              name="letsencryptEmail"
              type="email"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="admin@example.com"
              value={letsencryptEmail}
              onChange={(e) => setLetsencryptEmail(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          {sslStatus && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
              <div className="flex items-center gap-4">
                <span className="inline-flex items-center gap-1 font-semibold">
                  {sslStatus.adminSslReady ? (
                    <CheckCircle2
                      className="h-3.5 w-3.5 text-emerald-600"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="h-3.5 w-3.5 text-amber-600"
                      aria-hidden="true"
                    />
                  )}
                  Admin SSL:{" "}
                  {sslStatus.adminSslReady ? "Ready" : "Pending DNS"}
                </span>
                <span className="inline-flex items-center gap-1 font-semibold">
                  {sslStatus.portalSslReady ? (
                    <CheckCircle2
                      className="h-3.5 w-3.5 text-emerald-600"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="h-3.5 w-3.5 text-amber-600"
                      aria-hidden="true"
                    />
                  )}
                  Portal SSL:{" "}
                  {sslStatus.portalSslReady ? "Ready" : "Pending DNS"}
                </span>
              </div>
              {sslStatus.warnings?.length > 0 && (
                <ul className="list-disc space-y-1 pl-4 text-[11px] text-amber-900">
                  {sslStatus.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {panelRestartNotice && (
            <div
              role="status"
              className="space-y-2 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950"
            >
              <div className="flex items-center gap-2 font-semibold text-emerald-900">
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-emerald-600"
                  aria-hidden="true"
                />
                Switching Admin Panel to HTTPS on your new domain
              </div>
              <p className="leading-relaxed text-emerald-900">
                WPCloud is restarting onto loopback behind Nginx TLS. Continue to
                your secure Admin Console in a couple of seconds:
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                <a
                  href={`https://${panelRestartNotice.adminDomain}/admin/settings`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 font-mono text-xs font-semibold text-white shadow-2xs transition hover:bg-emerald-600"
                >
                  https://{panelRestartNotice.adminDomain}/admin/settings →
                </a>
                {panelRestartNotice.portalSslReady &&
                  panelRestartNotice.portalDomain && (
                    <span className="font-mono text-[11px] text-emerald-800">
                      Portal: https://{panelRestartNotice.portalDomain}
                    </span>
                  )}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-[11px] text-slate-600">
            <div className="flex items-center gap-1.5 font-semibold text-slate-700">
              <Terminal className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
              CLI Equivalent
            </div>
            <p className="mt-0.5 leading-relaxed">
              You can also configure domains and reissue certificates anytime via{" "}
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-800">
                sudo wpcloud configure-domains
              </code>{" "}
              over SSH.
            </p>
          </div>

          <button
            type="submit"
            disabled={busy === "domains"}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-60"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            {busy === "domains"
              ? "Applying & Issuing SSL..."
              : "Apply & Issue SSL"}
          </button>
        </form>

        {/* Card 2: VPS Network, Reverse DNS (PTR) & System Mail */}
        <form
          onSubmit={handleSaveNetworkSettings}
          className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
        >
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-indigo-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">
              VPS Network, Reverse DNS (PTR) &amp; System Mail
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            Configure the VPS public IP used in DNS instructions, server-wide
            PTR hostname, and verified sender email for customer password resets.
          </p>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="set-ipv4"
                className="block text-xs font-semibold text-slate-700"
              >
                VPS Public IPv4
              </label>
              <input
                id="set-ipv4"
                name="vpsIpv4"
                type="text"
                spellCheck={false}
                placeholder="203.0.113.10"
                value={vpsIpv4}
                onChange={(e) => setVpsIpv4(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="set-ipv6"
                className="block text-xs font-semibold text-slate-700"
              >
                VPS Public IPv6 (Optional)
              </label>
              <input
                id="set-ipv6"
                name="vpsIpv6"
                type="text"
                spellCheck={false}
                placeholder="2001:db8::1"
                value={vpsIpv6}
                onChange={(e) => setVpsIpv6(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="set-ptr"
              className="block text-xs font-semibold text-slate-700"
            >
              Server Reverse DNS (PTR) Hostname
            </label>
            <input
              id="set-ptr"
              name="contaboReverseDnsHostname"
              type="text"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="mail.example.com"
              value={ptrHostname}
              onChange={(e) => setPtrHostname(e.target.value)}
              aria-describedby="set-ptr-help"
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
            <p id="set-ptr-help" className="mt-1 text-[11px] text-slate-500">
              Single VPS-wide PTR hostname configured at your VPS provider for
              outbound email deliverability.
            </p>
          </div>

          <div>
            <label
              htmlFor="set-system-from"
              className="block text-xs font-semibold text-slate-700"
            >
              System From Email (Password Reset Sender)
            </label>
            <input
              id="set-system-from"
              name="systemFromEmail"
              type="email"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="noreply@example.com"
              value={systemFromEmail}
              onChange={(e) => setSystemFromEmail(e.target.value)}
              aria-describedby="set-from-help"
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
            <p id="set-from-help" className="mt-1 text-[11px] text-slate-500">
              Verified sender address required by external SMTP relays (Brevo,
              SES, Mailgun) for customer password reset emails.
            </p>
          </div>

          <label
            htmlFor="set-panel-https"
            className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-4 py-3 text-xs"
          >
            <span className="font-semibold text-slate-700">
              Serve fallback port ({panelPort}) over self-signed HTTPS
            </span>
            <input
              id="set-panel-https"
              type="checkbox"
              checked={panelHttps}
              onChange={(e) => setPanelHttps(e.target.checked)}
              className="h-4 w-4 rounded accent-indigo-600"
            />
          </label>

          <button
            type="submit"
            disabled={busy === "network"}
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
          >
            {busy === "network" ? "Saving..." : "Save Network & Mail Settings"}
          </button>
        </form>

        {/* Card 3: Admin Password */}
        <form
          onSubmit={handleChangePassword}
          className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">
              Change Admin Password
            </h2>
          </div>

          {passwordError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {passwordError}
            </div>
          )}

          <div>
            <label
              htmlFor="set-cur-pass"
              className="block text-xs font-semibold text-slate-700"
            >
              Current Admin Password
            </label>
            <input
              id="set-cur-pass"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="set-new-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                New Password (min 8 chars)
              </label>
              <input
                id="set-new-pass"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="set-conf-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                Confirm New Password
              </label>
              <input
                id="set-conf-pass"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy === "password"}
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
          >
            {busy === "password" ? "Updating..." : "Update Admin Password"}
          </button>
        </form>

        {/* Card 4: Two-Factor Authentication (TOTP 2FA) */}
        <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className="h-4 w-4 text-indigo-600"
                  aria-hidden="true"
                />
                <h2 className="text-base font-semibold text-slate-900">
                  Two-Factor Authentication (TOTP 2FA)
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Require a 6-digit authenticator code when signing into the Admin
                Console.
              </p>
            </div>
            <button
              type="button"
              disabled={busy === "totp"}
              onClick={() => void handleToggleTotp()}
              className={`shrink-0 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                totpEnabled
                  ? "border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                  : "bg-indigo-600 text-white hover:bg-indigo-500"
              }`}
            >
              {totpEnabled ? "Disable 2FA" : "Enable 2FA"}
            </button>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-4 font-mono text-xs text-slate-700">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">
                Secret: <strong className="text-slate-900">{totpSecret}</strong>
              </span>
              {totpSecret && (
                <button
                  type="button"
                  onClick={() => copyValue("totp_secret", totpSecret)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                >
                  {copiedKey === "totp_secret" ? (
                    <>
                      <Check
                        className="h-3 w-3 text-emerald-600"
                        aria-hidden="true"
                      />{" "}
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" /> Copy
                    </>
                  )}
                </button>
              )}
            </div>
            <div className="text-indigo-700">
              Current 30s verification code:{" "}
              <strong className="tracking-widest">{totpCurrentCode}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

