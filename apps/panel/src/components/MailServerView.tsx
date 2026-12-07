"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Trash2,
  Wrench,
} from "lucide-react";
import type {
  DnsRecordInstruction,
  MailboxRecord,
  MailDomainRecord,
  MailServerState,
} from "@wpcloud/shared";
import { NativeModalDialog } from "./NativeModalDialog";
import { useToast } from "./ToastProvider";

interface MailOwnerOption {
  id: string;
  email: string;
  name: string;
}

interface MailServerViewProps {
  role?: "admin" | "customer";
  initialDomainFilter?: string;
  users?: MailOwnerOption[];
  notify?: (msg: string, tone?: "success" | "error") => void;
}

export function MailServerView({
  role = "admin",
  initialDomainFilter,
  users = [],
  notify: notifyProp,
}: MailServerViewProps) {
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

  const [mailServer, setMailServer] = useState<MailServerState | null>(null);
  const [domainDnsMap, setDomainDnsMap] = useState<
    Record<string, DnsRecordInstruction[]>
  >({});
  const [selectedDomainId, setSelectedDomainId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Add domain modal
  const [addDomainOpen, setAddDomainOpen] = useState(false);
  const [newDomainInput, setNewDomainInput] = useState("");
  const [newDomainOwnerId, setNewDomainOwnerId] = useState("");

  // Create mailbox modal
  const [createMailboxOpen, setCreateMailboxOpen] = useState(false);
  const [mbDomainId, setMbDomainId] = useState("");
  const [mbLocalPart, setMbLocalPart] = useState("me");
  const [mbDisplayName, setMbDisplayName] = useState("");
  const [mbPassword, setMbPassword] = useState("");
  const [mbQuotaMb, setMbQuotaMb] = useState(5120);

  // IMAP backup modal (Titan / custom IMAP)
  const [imapSyncOpen, setImapSyncOpen] = useState(false);
  const [sourceHost, setSourceHost] = useState("imap.titan.email");
  const [sourcePort, setSourcePort] = useState(993);
  const [sourceEmail, setSourceEmail] = useState("");
  const [sourcePassword, setSourcePassword] = useState("");
  const [targetEmail, setTargetEmail] = useState("");

  // Admin-only relay settings state
  const [deliveryMode, setDeliveryMode] = useState<"direct" | "relay">("direct");
  const [relayProvider, setRelayProvider] = useState<
    "brevo" | "ses" | "mailgun" | "custom"
  >("brevo");
  const [relayHost, setRelayHost] = useState("smtp-relay.brevo.com");
  const [relayPort, setRelayPort] = useState(587);
  const [relayUser, setRelayUser] = useState("");
  const [relayPass, setRelayPass] = useState("");

  // Client setup modal
  const [clientSetupMailbox, setClientSetupMailbox] =
    useState<MailboxRecord | null>(null);
  const [clientSetupTab, setClientSetupTab] = useState<"imap" | "gmail_web">(
    "imap"
  );

  // Delete confirmations
  const [deleteMailboxTarget, setDeleteMailboxTarget] =
    useState<MailboxRecord | null>(null);
  const [deleteDomainTarget, setDeleteDomainTarget] =
    useState<MailDomainRecord | null>(null);

  const initialFilterRef = useRef<string | undefined>(initialDomainFilter);
  initialFilterRef.current = initialDomainFilter;
  const appliedFilterRef = useRef<string | undefined>(undefined);
  const hasLoadedOnceRef = useRef(false);

  const loadMailData = useCallback(async () => {
    if (!hasLoadedOnceRef.current) {
      setLoading(true);
    }
    try {
      const res = await fetch("/api/mail");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load mail state");

      hasLoadedOnceRef.current = true;
      setMailServer(data.mailServer);
      setDomainDnsMap(data.domainDnsMap || {});

      if (data.mailServer.deliveryMode) {
        setDeliveryMode(data.mailServer.deliveryMode);
      }
      if (data.mailServer.relayConfig) {
        setRelayProvider(data.mailServer.relayConfig.provider);
        setRelayHost(data.mailServer.relayConfig.host);
        setRelayPort(data.mailServer.relayConfig.port);
        setRelayUser(data.mailServer.relayConfig.username);
        setRelayPass(data.mailServer.relayConfig.password);
      }

      const domains = (data.mailServer.domains || []) as MailDomainRecord[];
      const mailboxes = (data.mailServer.mailboxes || []) as MailboxRecord[];

      let preferredDomainId = "";
      const activeFilter = initialFilterRef.current;
      if (activeFilter && appliedFilterRef.current !== activeFilter) {
        const match = domains.find((d) => d.domain === activeFilter);
        if (match) {
          preferredDomainId = match.id;
        }
        appliedFilterRef.current = activeFilter;
      }

      setSelectedDomainId((prev) => {
        if (domains.length === 0) return "";
        if (preferredDomainId) return preferredDomainId;
        if (prev && domains.some((d) => d.id === prev)) return prev;
        return domains[0].id;
      });

      setMbDomainId((prev) => {
        if (domains.length === 0) return "";
        if (preferredDomainId) return preferredDomainId;
        if (prev && domains.some((d) => d.id === prev)) return prev;
        return domains[0].id;
      });

      setTargetEmail((prev) => {
        if (mailboxes.length === 0) return "";
        if (prev && mailboxes.some((m) => m.email === prev)) return prev;
        return mailboxes[0].email;
      });

      setSourceEmail((prev) => prev || mailboxes[0]?.email || "");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed to load mail", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadMailData();
  }, [loadMailData]);

  useEffect(() => {
    if (!mailServer || !initialDomainFilter) return;
    if (appliedFilterRef.current === initialDomainFilter) return;
    const match = mailServer.domains.find(
      (d) => d.domain === initialDomainFilter
    );
    appliedFilterRef.current = initialDomainFilter;
    if (match) {
      setSelectedDomainId(match.id);
      setMbDomainId(match.id);
    }
  }, [initialDomainFilter, mailServer]);

  const hasRunningSync = Boolean(
    mailServer?.syncJobs?.some((j) => j.status === "running")
  );
  useEffect(() => {
    if (!hasRunningSync) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch("/api/mail");
        if (!res.ok) return;
        const data = await res.json();
        setMailServer(data.mailServer);
      } catch {
        // ignore transient poll error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [hasRunningSync]);

  function copyText(key: string, val: string) {
    void navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    setBusy("add_domain");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_domain",
          domain: newDomainInput.trim().toLowerCase(),
          ...(role === "admin" && newDomainOwnerId
            ? { ownerId: newDomainOwnerId }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not add domain");
      setAddDomainOpen(false);
      setNewDomainInput("");
      setNewDomainOwnerId("");
      await loadMailData();
      setSelectedDomainId(data.domain.id);
      setMbDomainId(data.domain.id);
      notify(`Added mail domain ${data.domain.domain}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateMailbox(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create_mailbox");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_mailbox",
          domainId: mbDomainId,
          localPart: mbLocalPart.trim().toLowerCase(),
          displayName: mbDisplayName.trim(),
          password: mbPassword,
          quotaMb: mbQuotaMb,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not create mailbox");
      setCreateMailboxOpen(false);
      setMbLocalPart("me");
      setMbDisplayName("");
      setMbPassword("");
      await loadMailData();
      notify(`Created mailbox ${data.mailbox.email}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleConfirmDeleteMailbox() {
    if (!deleteMailboxTarget) return;
    setBusy("delete_mailbox");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_mailbox",
          mailboxId: deleteMailboxTarget.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not delete mailbox");
      notify(`Deleted mailbox ${deleteMailboxTarget.email}`);
      setDeleteMailboxTarget(null);
      await loadMailData();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Delete failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleConfirmDeleteDomain() {
    if (!deleteDomainTarget) return;
    setBusy("delete_domain");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_domain",
          domainId: deleteDomainTarget.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not delete mail domain");
      const deletedId = deleteDomainTarget.id;
      notify(`Deleted mail domain ${deleteDomainTarget.domain}`);
      setDeleteDomainTarget(null);
      setSelectedDomainId((prev) => (prev === deletedId ? "" : prev));
      setMbDomainId((prev) => (prev === deletedId ? "" : prev));
      await loadMailData();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Delete failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleImapSync(e: React.FormEvent) {
    e.preventDefault();
    setBusy("titan_sync");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "titan_imapsync",
          sourceHost: sourceHost.trim(),
          sourcePort: Number(sourcePort) || 993,
          sourceEmail: sourceEmail.trim(),
          sourcePassword,
          targetEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "IMAP sync failed");
      setImapSyncOpen(false);
      setSourcePassword("");
      await loadMailData();
      notify(
        data.syncJob.status === "running"
          ? `Backing up ${sourceEmail} into ${targetEmail} in the background...`
          : `Backed up ${data.syncJob.messagesCopied.toLocaleString()} emails into ${targetEmail}.`
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Sync failed", "error");
    } finally {
      setBusy(null);
    }
  }

  async function handleSetupMailStack() {
    setBusy("setup_mail");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setup_mail_stack" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to set up mail stack");
      setMailServer(data.mailServer);
      notify("Postfix, Dovecot, and OpenDKIM mail stack active.");
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Mail server setup failed",
        "error"
      );
    } finally {
      setBusy(null);
    }
  }

  async function handleIssueMailSsl(domainId: string) {
    setBusy(`ssl_${domainId}`);
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "issue_mail_ssl", domainId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to issue mail SSL");
      setMailServer(data.mailServer);
      notify(
        `Issued Let's Encrypt SAN SSL for ${data.domain.mailHostname} & ${data.domain.webmailHostname || `webmail.${data.domain.domain}`}.`
      );
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Mail SSL issuance failed",
        "error"
      );
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveDeliveryMode(e: React.FormEvent) {
    e.preventDefault();
    setBusy("delivery");
    try {
      const res = await fetch("/api/mail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_delivery_mode",
          deliveryMode,
          relayConfig: {
            provider: relayProvider,
            host: relayHost,
            port: relayPort,
            username: relayUser,
            password: relayPass,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update delivery mode");
      setMailServer(data.mailServer);
      notify(
        deliveryMode === "direct"
          ? "Outbound mail set to Direct Delivery (Port 25)."
          : `Outbound mail routed via ${relayProvider.toUpperCase()} relay.`
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setBusy(null);
    }
  }

  if (!mailServer) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        {loading ? (
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <RefreshCw className="h-4 w-4 animate-spin text-indigo-600" aria-hidden="true" />
            Loading Mail &amp; Webmail workspace...
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-medium text-rose-700">
              Could not load Mail &amp; Webmail workspace.
            </p>
            <button
              type="button"
              onClick={() => void loadMailData()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  const activeDomain =
    mailServer.domains.find((d) => d.id === selectedDomainId) ||
    mailServer.domains[0];
  const activeDnsRecords = activeDomain
    ? domainDnsMap[activeDomain.id] || []
    : [];
  const activeWebmailHost = activeDomain
    ? activeDomain.webmailHostname || `webmail.${activeDomain.domain}`
    : "";
  const activeWebmailSslReady = Boolean(
    activeDomain && (activeDomain.webmailSslEnabled ?? activeDomain.sslEnabled)
  );

  return (
    <div className="space-y-6">
      {/* Top Header Card */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              {role === "admin"
                ? "Mail Server & Domain Webmail"
                : "Email Domains, Mailboxes & Backups"}
            </h1>
            {role === "admin" && (
              mailServer.installed ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-600/20">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Postfix + Dovecot + OpenDKIM Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-600/20">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  Mail Stack Not Installed
                </span>
              )
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Create mailboxes, configure the 6 mandatory mail DNS records, enable
            domain-locked HTTPS webmail (<code className="font-mono">https://webmail.&lt;domain&gt;</code>),
            and run IMAP email backups.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {role === "admin" && !mailServer.installed && (
            <button
              type="button"
              disabled={busy === "setup_mail"}
              onClick={() => void handleSetupMailStack()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              {busy === "setup_mail"
                ? "Installing Stack..."
                : "Setup Mail Stack"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setAddDomainOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Globe className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            Add Mail Domain
          </button>
          <button
            type="button"
            onClick={() => setImapSyncOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            IMAP Backup
          </button>
          <button
            type="button"
            onClick={() => setCreateMailboxOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Create Mailbox
          </button>
        </div>
      </div>

      {/* Mailboxes Table + Admin-Only Outbound Delivery Card */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div
          className={`rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs ${
            role === "admin" ? "lg:col-span-8" : "lg:col-span-12"
          }`}
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Mailboxes ({mailServer.mailboxes.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Connect with IMAP (993 SSL), SMTP (587 STARTTLS / 465 SSL), or
                your domain-locked HTTPS Webmail.
              </p>
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="mailboxes-table-caption"
            className="table-wrapper mt-4 rounded-xl border border-slate-200/80"
          >
            <table
              style={
                {
                  "--label-2": '"Domain"',
                  "--label-3": '"Usage"',
                  "--label-4": '"Backup Status"',
                  "--label-5": '"Actions"',
                } as React.CSSProperties
              }
            >
              <caption id="mailboxes-table-caption" className="sr-only">
                Hosted mailboxes
              </caption>
              <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Email Address
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Domain
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Usage
                  </th>
                  <th scope="col" className="px-4 py-3">
                    IMAP Backup
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {mailServer.mailboxes.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-10 text-center">
                      <Mail
                        className="mx-auto h-8 w-8 text-slate-300"
                        aria-hidden="true"
                      />
                      <p className="mt-2 text-xs font-semibold text-slate-800">
                        No mailboxes created yet
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Attach a mail domain below, then click Create Mailbox.
                      </p>
                    </td>
                  </tr>
                ) : (
                  mailServer.mailboxes.map((mb) => (
                    <tr key={mb.id}>
                      <th
                        scope="row"
                        className="px-4 py-3.5 text-left font-mono font-semibold text-slate-900"
                      >
                        <div>{mb.email}</div>
                        <div className="font-sans text-[11px] font-normal text-slate-500">
                          {mb.displayName}
                        </div>
                      </th>
                      <td className="px-4 py-3.5 font-mono text-slate-700">
                        {mb.domain}
                      </td>
                      <td className="px-4 py-3.5 tabular-nums text-slate-700">
                        <span className="font-semibold">{mb.usedMb} MB</span> /{" "}
                        {mb.quotaMb} MB
                      </td>
                      <td className="px-4 py-3.5">
                        {mb.lastSyncedFrom ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
                            <CheckCircle2
                              className="h-3 w-3 shrink-0"
                              aria-hidden="true"
                            />
                            {mb.lastSyncedFrom}
                          </span>
                        ) : (
                          <span className="text-slate-400">No backup yet</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setClientSetupMailbox(mb);
                              setClientSetupTab("imap");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                          >
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            Client Setup
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTargetEmail(mb.email);
                              setSourceEmail(mb.email);
                              setImapSyncOpen(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <ArrowRightLeft
                              className="h-3 w-3 text-indigo-600"
                              aria-hidden="true"
                            />
                            Backup
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteMailboxTarget(mb)}
                            aria-label={`Delete mailbox ${mb.email}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Admin-Only: Outbound Delivery Mode */}
        {role === "admin" && (
          <form
            onSubmit={handleSaveDeliveryMode}
            className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs lg:col-span-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Outbound Delivery Mode
              </h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                Admin Only
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-500">
              Send outbound mail directly from this VPS (Port 25) or route
              through an authenticated SMTP relay.
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeliveryMode("direct")}
                className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  deliveryMode === "direct"
                    ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                Direct (Port 25)
              </button>
              <button
                type="button"
                onClick={() => setDeliveryMode("relay")}
                className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  deliveryMode === "relay"
                    ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                SMTP Relay
              </button>
            </div>

            {deliveryMode === "relay" && (
              <div className="space-y-3 rounded-xl border border-slate-100 bg-slate-50 p-3.5">
                <div>
                  <label
                    htmlFor="relay-provider"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Relay Provider
                  </label>
                  <select
                    id="relay-provider"
                    value={relayProvider}
                    onChange={(e) => {
                      const p = e.target.value as typeof relayProvider;
                      setRelayProvider(p);
                      if (p === "brevo") setRelayHost("smtp-relay.brevo.com");
                      if (p === "ses")
                        setRelayHost("email-smtp.eu-central-1.amazonaws.com");
                      if (p === "mailgun") setRelayHost("smtp.mailgun.org");
                    }}
                    className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="brevo">Brevo</option>
                    <option value="ses">Amazon SES</option>
                    <option value="mailgun">Mailgun</option>
                    <option value="custom">Custom SMTP Relay</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="relay-host"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Relay Host &amp; Port
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="relay-host"
                      type="text"
                      spellCheck={false}
                      value={relayHost}
                      onChange={(e) => setRelayHost(e.target.value)}
                      className="block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                    <input
                      aria-label="Relay Port"
                      type="number"
                      value={relayPort}
                      onChange={(e) =>
                        setRelayPort(Number(e.target.value) || 587)
                      }
                      className="block w-20 rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="relay-user"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Relay Username / API Key
                  </label>
                  <input
                    id="relay-user"
                    type="text"
                    spellCheck={false}
                    value={relayUser}
                    onChange={(e) => setRelayUser(e.target.value)}
                    className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="relay-pass"
                    className="block text-[11px] font-semibold text-slate-600"
                  >
                    Relay Password / Secret
                  </label>
                  <input
                    id="relay-pass"
                    type="password"
                    autoComplete="new-password"
                    value={relayPass}
                    onChange={(e) => setRelayPass(e.target.value)}
                    placeholder="SMTP key or password"
                    className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busy === "delivery"}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              Save Outbound Delivery Mode
            </button>
          </form>
        )}
      </div>

      {/* IMAP Email Backup Jobs */}
      {mailServer.syncJobs.length > 0 && (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
          <h2 className="text-base font-semibold text-slate-900">
            IMAP Email Backup Jobs ({mailServer.syncJobs.length})
          </h2>
          <div className="mt-3 space-y-2">
            {mailServer.syncJobs.slice(0, 8).map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-4 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  {job.status === "running" ? (
                    <RefreshCw
                      className="h-4 w-4 animate-spin text-indigo-600"
                      aria-hidden="true"
                    />
                  ) : job.status === "completed" ? (
                    <CheckCircle2
                      className="h-4 w-4 text-emerald-600"
                      aria-hidden="true"
                    />
                  ) : (
                    <Server
                      className="h-4 w-4 text-rose-600"
                      aria-hidden="true"
                    />
                  )}
                  <div>
                    <span className="font-mono font-semibold text-slate-900">
                      {job.sourceEmail}
                    </span>{" "}
                    <span className="text-slate-500">({job.sourceHost})</span>{" "}
                    →{" "}
                    <span className="font-mono font-semibold text-indigo-700">
                      {job.targetEmail}
                    </span>
                    {job.error && (
                      <div className="mt-0.5 text-[11px] font-medium text-rose-700">
                        {job.error}
                      </div>
                    )}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  {job.status === "running" ? (
                    <span>
                      Syncing {job.currentFolder || "INBOX"} •{" "}
                      {job.messagesCopied.toLocaleString()}
                      {job.totalMessages
                        ? ` / ${job.totalMessages.toLocaleString()}`
                        : ""}{" "}
                      copied
                    </span>
                  ) : job.status === "completed" ? (
                    <span>
                      {job.messagesCopied.toLocaleString()} copied
                      {job.skippedExisting
                        ? ` • ${job.skippedExisting.toLocaleString()} skipped`
                        : ""}
                    </span>
                  ) : (
                    <span className="font-semibold text-rose-700">Failed</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Mail Domains, Webmail Launch & Mandatory 6-Record Mail DNS */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Mail Domains &amp; Mandatory DNS (6 Records)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Configure <code className="font-mono">mail</code>,{" "}
              <code className="font-mono">webmail</code>,{" "}
              <code className="font-mono">MX</code>,{" "}
              <code className="font-mono">SPF</code>,{" "}
              <code className="font-mono">DKIM</code>, and{" "}
              <code className="font-mono">DMARC</code>, then issue your Mail
              &amp; Webmail SSL certificate.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mailServer.domains.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedDomainId(d.id)}
                className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  activeDomain?.id === d.id
                    ? "bg-indigo-600 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {d.domain}
              </button>
            ))}
          </div>
        </div>

        {activeDomain && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-semibold text-slate-900">
                {activeDomain.domain}
              </span>
              {activeWebmailSslReady ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Mail &amp; Webmail SSL Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                  SSL Pending (Issue after pointing A records)
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy === `ssl_${activeDomain.id}`}
                onClick={() => void handleIssueMailSsl(activeDomain.id)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-60"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === `ssl_${activeDomain.id}`
                  ? "Issuing SSL..."
                  : activeWebmailSslReady
                    ? "Re-Issue Mail & Webmail SSL"
                    : "Issue Mail & Webmail SSL"}
              </button>

              {activeWebmailSslReady ? (
                <a
                  href={`https://${activeWebmailHost}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                >
                  Open Webmail
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  title={`Issue Mail & Webmail SSL first to enable https://${activeWebmailHost}`}
                  className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-400"
                >
                  Open Webmail
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setDeleteDomainTarget(activeDomain)}
                aria-label={`Delete mail domain ${activeDomain.domain}`}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete Domain
              </button>
            </div>
          </div>
        )}

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="mail-dns-caption"
          className="table-wrapper mt-4 rounded-xl border border-slate-200/80"
        >
          <table
            style={
              {
                "--label-2": '"Name"',
                "--label-3": '"Value"',
                "--label-4": '"Purpose"',
                "--label-5": '"Copy"',
              } as React.CSSProperties
            }
          >
            <caption id="mail-dns-caption" className="sr-only">
              Mandatory 6-record Mail DNS configuration
            </caption>
            <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Type
                </th>
                <th scope="col" className="px-4 py-3">
                  Name / Host
                </th>
                <th scope="col" className="px-4 py-3">
                  Value
                </th>
                <th scope="col" className="px-4 py-3">
                  Purpose
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Copy
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {activeDnsRecords.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center">
                    <Globe
                      className="mx-auto h-8 w-8 text-slate-300"
                      aria-hidden="true"
                    />
                    <p className="mt-2 text-xs font-semibold text-slate-800">
                      No mail domains added yet
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Click Add Mail Domain to generate the 6 mandatory mail &amp;
                      webmail DNS records.
                    </p>
                  </td>
                </tr>
              ) : (
                activeDnsRecords.map((rec, i) => (
                  <tr key={`${rec.type}-${rec.name}-${i}`}>
                    <th
                      scope="row"
                      className="px-4 py-3 font-mono font-bold text-indigo-700"
                    >
                      {rec.type}
                    </th>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      {rec.name}
                    </td>
                    <td className="max-w-md break-all px-4 py-3 font-mono text-[11px] text-slate-800">
                      {rec.value}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{rec.purpose}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => copyText(`mdns_${i}`, rec.value)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {copiedKey === `mdns_${i}` ? (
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
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal 1: Add Mail Domain */}
      <NativeModalDialog
        open={addDomainOpen}
        onClose={() => setAddDomainOpen(false)}
        title="Add Mail Domain"
        subtitle="Generates a 2048-bit DKIM signing key and prepares mail.<domain> & webmail.<domain>."
      >
        <form onSubmit={handleAddDomain} className="space-y-4">
          <div>
            <label
              htmlFor="mail-new-domain"
              className="block text-xs font-semibold text-slate-700"
            >
              Domain Name
            </label>
            <input
              id="mail-new-domain"
              name="domain"
              type="text"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              required
              placeholder="example.com"
              value={newDomainInput}
              onChange={(e) => setNewDomainInput(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
            />
          </div>

          {role === "admin" && users.length > 0 && (
            <div>
              <label
                htmlFor="mail-domain-owner"
                className="block text-xs font-semibold text-slate-700"
              >
                Owner (Optional)
              </label>
              <select
                id="mail-domain-owner"
                value={newDomainOwnerId}
                onChange={(e) => setNewDomainOwnerId(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs"
              >
                <option value="">Admin (My Mail Domains)</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddDomainOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy === "add_domain"}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              {busy === "add_domain" ? "Adding..." : "Add Mail Domain"}
            </button>
          </div>
        </form>
      </NativeModalDialog>

      {/* Modal 2: Create Mailbox */}
      <NativeModalDialog
        open={createMailboxOpen}
        onClose={() => setCreateMailboxOpen(false)}
        title="Create Mailbox"
        subtitle="Create a new email address for IMAP/SMTP apps and domain-locked webmail."
      >
        <form onSubmit={handleCreateMailbox} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="mb-local"
                className="block text-xs font-semibold text-slate-700"
              >
                Mailbox Username
              </label>
              <input
                id="mb-local"
                type="text"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                placeholder="me"
                value={mbLocalPart}
                onChange={(e) => setMbLocalPart(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label
                htmlFor="mb-domain"
                className="block text-xs font-semibold text-slate-700"
              >
                Domain
              </label>
              <select
                id="mb-domain"
                value={mbDomainId}
                onChange={(e) => setMbDomainId(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
              >
                {mailServer.domains.length === 0 ? (
                  <option value="">-- Add a mail domain first --</option>
                ) : (
                  mailServer.domains.map((d) => (
                    <option key={d.id} value={d.id}>
                      @{d.domain}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="mb-display"
                className="block text-xs font-semibold text-slate-700"
              >
                Display Name
              </label>
              <input
                id="mb-display"
                type="text"
                placeholder="Alex Morgan"
                value={mbDisplayName}
                onChange={(e) => setMbDisplayName(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 text-xs"
              />
            </div>
            <div>
              <label
                htmlFor="mb-quota"
                className="block text-xs font-semibold text-slate-700"
              >
                Mailbox Quota (MB)
              </label>
              <input
                id="mb-quota"
                type="number"
                min={50}
                value={mbQuotaMb}
                onChange={(e) => setMbQuotaMb(Number(e.target.value) || 5120)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 text-xs"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="mb-pass"
              className="block text-xs font-semibold text-slate-700"
            >
              Mailbox Password
            </label>
            <input
              id="mb-pass"
              type="password"
              autoComplete="new-password"
              minLength={6}
              required
              placeholder="Minimum 6 characters"
              value={mbPassword}
              onChange={(e) => setMbPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateMailboxOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy === "create_mailbox" || !mbDomainId}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              {busy === "create_mailbox" ? "Creating..." : "Create Mailbox"}
            </button>
          </div>
        </form>
      </NativeModalDialog>

      {/* Modal 3: IMAP Email Backup (Titan / Custom IMAP) */}
      <NativeModalDialog
        open={imapSyncOpen}
        onClose={() => setImapSyncOpen(false)}
        title="IMAP Email Backup (Titan / External IMAP)"
        subtitle="Copies folders, messages, and attachments from an existing IMAP mailbox into WPCloud."
      >
        <form onSubmit={handleImapSync} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="sync-host"
                className="block text-xs font-semibold text-slate-700"
              >
                Source IMAP Host
              </label>
              <input
                id="sync-host"
                type="text"
                spellCheck={false}
                required
                value={sourceHost}
                onChange={(e) => setSourceHost(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label
                htmlFor="sync-port"
                className="block text-xs font-semibold text-slate-700"
              >
                IMAP Port
              </label>
              <input
                id="sync-port"
                type="number"
                required
                value={sourcePort}
                onChange={(e) => setSourcePort(Number(e.target.value) || 993)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="sync-src-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Source Email
              </label>
              <input
                id="sync-src-email"
                type="email"
                spellCheck={false}
                required
                placeholder="me@example.com"
                value={sourceEmail}
                onChange={(e) => setSourceEmail(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label
                htmlFor="sync-src-pass"
                className="block text-xs font-semibold text-slate-700"
              >
                Source Password
              </label>
              <input
                id="sync-src-pass"
                type="password"
                autoComplete="current-password"
                required
                placeholder="IMAP password"
                value={sourcePassword}
                onChange={(e) => setSourcePassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="sync-target"
              className="block text-xs font-semibold text-slate-700"
            >
              Target WPCloud Mailbox
            </label>
            <select
              id="sync-target"
              value={targetEmail}
              onChange={(e) => setTargetEmail(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs"
            >
              {mailServer.mailboxes.length === 0 ? (
                <option value="">-- Create a local mailbox first --</option>
              ) : (
                mailServer.mailboxes.map((mb) => (
                  <option key={mb.id} value={mb.email}>
                    {mb.email} ({mb.displayName})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setImapSyncOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy === "titan_sync" || !targetEmail}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              {busy === "titan_sync" ? "Starting Backup..." : "Start IMAP Backup"}
            </button>
          </div>
        </form>
      </NativeModalDialog>

      {/* Modal 4: Client Setup (.mobileconfig / IMAP) */}
      <NativeModalDialog
        open={Boolean(clientSetupMailbox)}
        onClose={() => setClientSetupMailbox(null)}
        title={`Client Setup — ${clientSetupMailbox?.email || "Mailbox"}`}
        subtitle="Configure Apple Mail, Gmail, Outlook, or Thunderbird."
        maxWidthClass="max-w-2xl"
      >
        {clientSetupMailbox && (() => {
          const dom = mailServer.domains.find(
            (d) => d.id === clientSetupMailbox.domainId
          );
          const mailHost =
            dom?.mailHostname || `mail.${clientSetupMailbox.domain}`;
          const webmailHost =
            dom?.webmailHostname || `webmail.${clientSetupMailbox.domain}`;
          const hasSsl = Boolean(dom?.sslEnabled);

          return (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-slate-600">
                  Mail SSL on <code className="font-mono">{mailHost}</code>:{" "}
                  <strong
                    className={hasSsl ? "text-emerald-700" : "text-amber-800"}
                  >
                    {hasSsl ? "Active" : "Pending"}
                  </strong>
                </div>
                {dom && !hasSsl && (
                  <button
                    type="button"
                    disabled={busy === `ssl_${dom.id}`}
                    onClick={() => void handleIssueMailSsl(dom.id)}
                    className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                  >
                    {busy === `ssl_${dom.id}`
                      ? "Issuing SSL..."
                      : "Issue Mail & Webmail SSL"}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setClientSetupTab("imap")}
                  className={`rounded-xl border px-3 py-2 font-semibold transition ${
                    clientSetupTab === "imap"
                      ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  IMAP + SMTP &amp; Apple Mail
                </button>
                <button
                  type="button"
                  onClick={() => setClientSetupTab("gmail_web")}
                  className={`rounded-xl border px-3 py-2 font-semibold transition ${
                    clientSetupTab === "gmail_web"
                      ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  Gmail Web &amp; Browser Webmail
                </button>
              </div>

              {clientSetupTab === "imap" ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-2 rounded-xl border border-slate-200 p-3.5">
                      <div className="font-bold text-slate-900">
                        Incoming (IMAP)
                      </div>
                      {[
                        { label: "Host", val: mailHost, k: "imap_host" },
                        { label: "Port", val: "993 (SSL/TLS)", k: "imap_port" },
                        {
                          label: "Username",
                          val: clientSetupMailbox.email,
                          k: "imap_user",
                        },
                      ].map((row) => (
                        <div
                          key={row.k}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="text-slate-500">{row.label}:</span>
                          <button
                            type="button"
                            onClick={() => copyText(row.k, row.val)}
                            className="inline-flex items-center gap-1 font-mono font-semibold text-slate-900 hover:text-indigo-600"
                          >
                            {row.val}
                            {copiedKey === row.k ? (
                              <Check
                                className="h-3 w-3 text-emerald-600"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy
                                className="h-3 w-3 text-slate-400"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2 rounded-xl border border-slate-200 p-3.5">
                      <div className="font-bold text-slate-900">
                        Outgoing (SMTP)
                      </div>
                      {[
                        { label: "Host", val: mailHost, k: "smtp_host" },
                        {
                          label: "Port",
                          val: "587 (STARTTLS) / 465 (SSL)",
                          k: "smtp_port",
                        },
                        {
                          label: "Username",
                          val: clientSetupMailbox.email,
                          k: "smtp_user",
                        },
                      ].map((row) => (
                        <div
                          key={row.k}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="text-slate-500">{row.label}:</span>
                          <button
                            type="button"
                            onClick={() => copyText(row.k, row.val)}
                            className="inline-flex items-center gap-1 font-mono font-semibold text-slate-900 hover:text-indigo-600"
                          >
                            {row.val}
                            {copiedKey === row.k ? (
                              <Check
                                className="h-3 w-3 text-emerald-600"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy
                                className="h-3 w-3 text-slate-400"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-100 bg-indigo-50/70 px-4 py-3">
                    <div className="text-[11px] text-indigo-900">
                      Apple Mail (macOS / iOS): download the automatic profile:
                    </div>
                    <a
                      href={`/api/mail?action=mobileconfig&mailboxId=${encodeURIComponent(
                        clientSetupMailbox.id
                      )}`}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500"
                    >
                      Download .mobileconfig
                    </a>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-slate-200 p-4 text-xs leading-relaxed text-slate-700">
                  <div>
                    <span className="font-semibold text-slate-900">
                      Domain Webmail URL:
                    </span>{" "}
                    <code className="font-mono text-indigo-700">
                      https://{webmailHost}
                    </code>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    For Gmail desktop web (&ldquo;Check mail from other
                    accounts&rdquo;), use POP3 server{" "}
                    <code className="font-mono">{mailHost}</code> port{" "}
                    <code className="font-mono">995</code> (SSL) and SMTP{" "}
                    <code className="font-mono">{mailHost}</code> port{" "}
                    <code className="font-mono">465</code> (SSL) or{" "}
                    <code className="font-mono">587</code> (TLS).
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setClientSetupMailbox(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
              </div>
            </div>
          );
        })()}
      </NativeModalDialog>

      {/* Modal 5: Delete Mailbox Confirmation */}
      <NativeModalDialog
        open={Boolean(deleteMailboxTarget)}
        onClose={() => setDeleteMailboxTarget(null)}
        title={`Delete mailbox ${deleteMailboxTarget?.email || ""}?`}
        subtitle="Removes the Dovecot account and Maildir files, reclaiming storage immediately."
      >
        {deleteMailboxTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                aria-hidden="true"
              />
              <span>
                All stored emails inside{" "}
                <strong className="font-mono">
                  {deleteMailboxTarget.email}
                </strong>{" "}
                will be permanently deleted.
              </span>
            </div>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteMailboxTarget(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy === "delete_mailbox"}
                onClick={() => void handleConfirmDeleteMailbox()}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {busy === "delete_mailbox" ? "Deleting..." : "Delete Mailbox"}
              </button>
            </div>
          </div>
        )}
      </NativeModalDialog>

      {/* Modal 6: Delete Mail Domain Confirmation */}
      <NativeModalDialog
        open={Boolean(deleteDomainTarget)}
        onClose={() => setDeleteDomainTarget(null)}
        title={`Delete mail domain ${deleteDomainTarget?.domain || ""}?`}
        subtitle="Removes the mail domain, DKIM keys, webmail vhost, and any mailboxes on this domain."
      >
        {deleteDomainTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                aria-hidden="true"
              />
              <span>
                Deleting{" "}
                <strong className="font-mono">{deleteDomainTarget.domain}</strong>{" "}
                removes all mailboxes and stored mail files under this domain.
              </span>
            </div>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteDomainTarget(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy === "delete_domain"}
                onClick={() => void handleConfirmDeleteDomain()}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {busy === "delete_domain"
                  ? "Deleting..."
                  : "Delete Mail Domain"}
              </button>
            </div>
          </div>
        )}
      </NativeModalDialog>
    </div>
  );
}
