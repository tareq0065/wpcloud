"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Download,
  Eye,
  EyeOff,
  Folder,
  Globe,
  Inbox,
  Lock,
  LogOut,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
} from "lucide-react";
import type {
  MaildirFolderSummary,
  MaildirMessageDetail,
  MaildirMessageSummary,
} from "@wpcloud/agent/maildir-reader";
import { NativeModalDialog } from "@/components/NativeModalDialog";

function WebmailContent() {
  const searchParams = useSearchParams();
  const devDomainParam = (searchParams.get("domain") || "").trim().toLowerCase();

  const [checking, setChecking] = useState(true);
  const [domainLockedMessage, setDomainLockedMessage] = useState("");
  const [boundDomain, setBoundDomain] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [email, setEmail] = useState("");
  const [folders, setFolders] = useState<MaildirFolderSummary[]>([]);
  const [canSendSmtp, setCanSendSmtp] = useState(false);

  // Login form
  const [loginInput, setLoginInput] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  // Mail browser state
  const [activeFolder, setActiveFolder] = useState("INBOX");
  const [searchQuery, setSearchQuery] = useState("");
  const [messages, setMessages] = useState<MaildirMessageSummary[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] =
    useState<MaildirMessageDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Compose modal
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTo, setComposeTo] = useState("");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [sending, setSending] = useState(false);
  const [banner, setBanner] = useState<{
    text: string;
    tone: "success" | "error";
  } | null>(null);

  const buildWebmailUrl = useCallback(
    (paramsObj: Record<string, string>) => {
      const params = new URLSearchParams(paramsObj);
      if (devDomainParam && !params.has("domain")) {
        params.set("domain", devDomainParam);
      }
      return `/api/webmail?${params.toString()}`;
    },
    [devDomainParam]
  );

  const webmailPostUrl = devDomainParam
    ? `/api/webmail?domain=${encodeURIComponent(devDomainParam)}`
    : "/api/webmail";

  const loadSession = useCallback(async () => {
    setChecking(true);
    setDomainLockedMessage("");
    try {
      const res = await fetch(buildWebmailUrl({ action: "session" }));
      const data = await res.json();

      if (res.status === 403) {
        setAuthenticated(false);
        setBoundDomain("");
        setDomainLockedMessage(
          data.error ||
            "Webmail is domain-locked. Access it at https://webmail.<your-domain>."
        );
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || "Failed to initialize webmail");
      }

      setBoundDomain(data.boundDomain || devDomainParam || "");
      setAuthenticated(Boolean(data.authenticated));
      if (data.authenticated) {
        setEmail(data.email || "");
        setFolders(data.folders || []);
        setCanSendSmtp(Boolean(data.canSendSmtp));
      }
    } catch (err: unknown) {
      setDomainLockedMessage(
        err instanceof Error
          ? err.message
          : "Webmail is domain-locked. Access it at https://webmail.<your-domain>."
      );
    } finally {
      setChecking(false);
    }
  }, [buildWebmailUrl, devDomainParam]);

  const loadFolderMessages = useCallback(
    async (folder: string, q: string) => {
      setLoadingMessages(true);
      try {
        const res = await fetch(
          buildWebmailUrl({
            action: "messages",
            folder,
            limit: "80",
            q,
          })
        );
        if (res.status === 401) {
          setAuthenticated(false);
          return;
        }
        const data = await res.json();
        if (res.ok) {
          setMessages(data.messages || []);
          setTotalMessages(data.total || 0);
        }
      } finally {
        setLoadingMessages(false);
      }
    },
    [buildWebmailUrl]
  );

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (authenticated) {
      void loadFolderMessages(activeFolder, searchQuery);
    }
  }, [authenticated, activeFolder, searchQuery, loadFolderMessages]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError("");

    const trimmed = loginInput.trim().toLowerCase();
    if (!trimmed) {
      setLoginError("Enter your mailbox username or email address.");
      return;
    }

    if (trimmed.includes("@")) {
      const parts = trimmed.split("@");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        setLoginError("Enter a valid mailbox email address.");
        return;
      }
      if (boundDomain && parts[1] !== boundDomain.toLowerCase()) {
        setLoginError(`This webmail only accepts @${boundDomain} accounts.`);
        return;
      }
    }

    setLoggingIn(true);
    try {
      const res = await fetch(webmailPostUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "login",
          email: trimmed,
          password: loginPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Sign in failed");
      }
      setLoginPassword("");
      await loadSession();
    } catch (err: unknown) {
      setLoginError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    await fetch(webmailPostUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout" }),
    });
    setAuthenticated(false);
    setSelectedId(null);
    setSelectedDetail(null);
    setMessages([]);
    setFolders([]);
  }

  async function openMessage(msg: MaildirMessageSummary) {
    setSelectedId(msg.id);
    setLoadingDetail(true);
    try {
      const res = await fetch(
        buildWebmailUrl({
          action: "message",
          folder: msg.folder,
          id: msg.id,
        })
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json();
      if (res.ok) {
        setSelectedDetail(data.message);
      }
    } finally {
      setLoadingDetail(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setBanner(null);
    try {
      const res = await fetch(webmailPostUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          to: composeTo,
          subject: composeSubject,
          text: composeBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send failed");
      setComposeOpen(false);
      setComposeTo("");
      setComposeSubject("");
      setComposeBody("");
      setBanner({
        text: "Email sent & saved to Sent folder.",
        tone: "success",
      });
      await loadSession();
      if (activeFolder === ".Sent") {
        await loadFolderMessages(".Sent", searchQuery);
      }
    } catch (err: unknown) {
      setBanner({
        text: err instanceof Error ? err.message : "Failed to send email",
        tone: "error",
      });
    } finally {
      setSending(false);
    }
  }

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB] text-sm text-slate-500">
        <RefreshCw
          className="mr-2 h-4 w-4 animate-spin text-indigo-600"
          aria-hidden="true"
        />
        Loading WPCloud Webmail...
      </div>
    );
  }

  if (domainLockedMessage || !boundDomain) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FAFAFB] p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200/80 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-lg font-bold tracking-tight text-slate-900">
            Domain-Locked Webmail
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            {domainLockedMessage ||
              "WPCloud Webmail is strictly isolated per mail domain."}
          </p>
          <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-3 text-left text-xs text-slate-600">
            <div className="font-semibold text-slate-800">How to access</div>
            <p className="mt-1 leading-relaxed">
              Open your domain&apos;s dedicated HTTPS webmail URL in your
              browser:
            </p>
            <code className="mt-2 block rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-[11px] font-semibold text-indigo-700">
              https://webmail.&lt;your-domain&gt;
            </code>
          </div>
        </div>
      </main>
    );
  }

  if (!authenticated) {
    const showSuffixHint = !loginInput.includes("@");
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FAFAFB] p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200/80 bg-white p-8 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm shadow-indigo-500/20">
                <Mail className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-lg font-bold tracking-tight text-slate-900">
                  WPCloud Webmail
                </h1>
                <p className="text-xs text-slate-500">
                  Sign in to your{" "}
                  <span className="font-mono font-semibold text-slate-700">
                    @{boundDomain}
                  </span>{" "}
                  mailbox
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-600/15">
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Webmail • {boundDomain}</span>
          </div>

          <form onSubmit={handleLogin} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="wm-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Mailbox Username or Email
              </label>
              <div className="relative mt-1.5 flex items-center">
                <input
                  id="wm-email"
                  name="username"
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                  placeholder={`alice or alice@${boundDomain}`}
                  value={loginInput}
                  onChange={(e) => setLoginInput(e.target.value)}
                  className={`block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 font-mono text-xs text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none ${
                    showSuffixHint ? "pr-36" : ""
                  }`}
                />
                {showSuffixHint && (
                  <span className="pointer-events-none absolute right-3 max-w-[8.5rem] truncate rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-500">
                    @{boundDomain}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Enter just your username (e.g.{" "}
                <code className="font-mono">alice</code>) or full{" "}
                <code className="font-mono">alice@{boundDomain}</code>.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="wm-pass"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Mailbox Password
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
                >
                  {showPassword ? (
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
              <div className="relative mt-1.5">
                <Lock
                  className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="wm-pass"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  placeholder="Enter mailbox password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  className="block w-full rounded-xl border border-slate-200 bg-slate-50/60 pl-9 pr-3.5 py-2.5 font-mono text-xs text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {loginError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-500 disabled:opacity-60"
            >
              {loggingIn ? "Signing in..." : "Sign In to Mailbox"}
            </button>
          </form>

          <div className="mt-5 border-t border-slate-100 pt-4 text-center text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck
                className="h-3.5 w-3.5 text-emerald-600"
                aria-hidden="true"
              />
              Domain-locked access for{" "}
              <span className="font-mono font-semibold text-slate-700">
                {boundDomain}
              </span>
            </span>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#FAFAFB]">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Mail className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-slate-900">
                WPCloud Webmail
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-600/15">
                <Globe className="h-3 w-3" aria-hidden="true" />
                Webmail • {boundDomain}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-500">{email}</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadSession();
              void loadFolderMessages(activeFolder, searchQuery);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setComposeOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Compose
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </button>
        </div>
      </header>

      {banner && (
        <div
          role={banner.tone === "error" ? "alert" : "status"}
          className={`mx-5 mt-3 rounded-xl border px-4 py-2.5 text-xs font-medium ${
            banner.tone === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* 3-pane mail layout */}
      <div className="grid flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-12">
        {/* Folders */}
        <aside className="rounded-2xl border border-slate-200/80 bg-white p-3 lg:col-span-2">
          <div className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Folders
          </div>
          <nav aria-label="Mailbox folders" className="space-y-1">
            {folders.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-current={activeFolder === f.id ? "page" : undefined}
                onClick={() => {
                  setActiveFolder(f.id);
                  setSelectedId(null);
                  setSelectedDetail(null);
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold transition ${
                  activeFolder === f.id
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  {f.id === "INBOX" ? (
                    <Inbox className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">{f.label}</span>
                </span>
                <span className="ml-2 shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold tabular-nums text-slate-600">
                  {f.totalCount}
                </span>
              </button>
            ))}
          </nav>
        </aside>

        {/* Message List */}
        <section className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-3 lg:col-span-4">
          <search className="mb-3">
            <form
              onSubmit={(e) => e.preventDefault()}
              role="search"
              className="relative"
            >
              <label htmlFor="wm-search" className="visually-hidden">
                Search messages
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="wm-search"
                type="search"
                spellCheck={false}
                placeholder="Search sender, subject..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="block w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </form>
          </search>

          <div className="mb-2 flex items-center justify-between px-1 text-[11px] text-slate-500">
            <span>
              {activeFolder === "INBOX" ? "INBOX" : activeFolder.slice(1)} (
              {totalMessages})
            </span>
            {loadingMessages && (
              <RefreshCw
                className="h-3 w-3 animate-spin"
                aria-hidden="true"
              />
            )}
          </div>

          <div className="max-h-[72vh] flex-1 divide-y divide-slate-100 overflow-y-auto">
            {messages.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-slate-400">
                No messages in this folder yet.
              </div>
            ) : (
              messages.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void openMessage(m)}
                  className={`w-full px-3 py-3 text-left transition hover:bg-slate-50 ${
                    selectedId === m.id ? "bg-indigo-50/70" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate text-xs ${
                        m.unread
                          ? "font-bold text-slate-900"
                          : "font-medium text-slate-700"
                      }`}
                    >
                      {m.from}
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
                      {new Date(m.date).toLocaleDateString()}
                    </span>
                  </div>
                  <div
                    className={`mt-0.5 truncate text-xs ${
                      m.unread
                        ? "font-semibold text-slate-900"
                        : "text-slate-600"
                    }`}
                  >
                    {m.subject}
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Reading Pane */}
        <main className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-5 lg:col-span-6">
          {loadingDetail ? (
            <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
              <RefreshCw
                className="mr-2 h-4 w-4 animate-spin text-indigo-600"
                aria-hidden="true"
              />
              Loading email...
            </div>
          ) : !selectedDetail ? (
            <div className="flex flex-1 flex-col items-center justify-center text-center text-xs text-slate-400">
              <Mail
                className="mb-2 h-10 w-10 text-slate-200"
                aria-hidden="true"
              />
              Select an email from the list to read its contents and
              attachments.
            </div>
          ) : (
            <div className="flex h-full flex-col">
              <div className="border-b border-slate-100 pb-4">
                <h2 className="text-base font-bold text-slate-900">
                  {selectedDetail.subject}
                </h2>
                <div className="mt-2 space-y-1 text-xs text-slate-600">
                  <div>
                    <span className="font-semibold text-slate-700">From:</span>{" "}
                    <span className="font-mono">{selectedDetail.from}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-700">To:</span>{" "}
                    <span className="font-mono">{selectedDetail.to}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-700">Date:</span>{" "}
                    {new Date(selectedDetail.date).toLocaleString()}
                  </div>
                </div>

                {selectedDetail.attachments.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {selectedDetail.attachments.map((att) => (
                      <a
                        key={att.index}
                        href={buildWebmailUrl({
                          action: "attachment",
                          folder: selectedDetail.folder,
                          id: selectedDetail.id,
                          index: String(att.index),
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Paperclip
                          className="h-3 w-3 text-indigo-600"
                          aria-hidden="true"
                        />
                        {att.filename} (
                        {Math.max(1, Math.round(att.sizeBytes / 1024))} KB)
                        <Download className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-4 flex-1 overflow-auto">
                {selectedDetail.htmlBody ? (
                  <iframe
                    title="Email content"
                    sandbox=""
                    srcDoc={selectedDetail.htmlBody}
                    className="h-[60vh] w-full rounded-xl border border-slate-100 bg-white"
                  />
                ) : (
                  <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800">
                    {selectedDetail.textBody || "(Empty message body)"}
                  </pre>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Compose Modal */}
      <NativeModalDialog
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        title="Compose Email"
        subtitle={
          canSendSmtp
            ? `Sending from ${email}`
            : "Note: Outbound SMTP is not yet active on the mail server."
        }
      >
        <form onSubmit={handleSend} className="space-y-4">
          <div>
            <label
              htmlFor="cmp-to"
              className="block text-xs font-semibold text-slate-700"
            >
              To
            </label>
            <input
              id="cmp-to"
              type="email"
              spellCheck={false}
              required
              placeholder="recipient@example.com"
              value={composeTo}
              onChange={(e) => setComposeTo(e.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="cmp-sub"
              className="block text-xs font-semibold text-slate-700"
            >
              Subject
            </label>
            <input
              id="cmp-sub"
              type="text"
              required
              value={composeSubject}
              onChange={(e) => setComposeSubject(e.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="cmp-body"
              className="block text-xs font-semibold text-slate-700"
            >
              Message
            </label>
            <textarea
              id="cmp-body"
              rows={6}
              required
              value={composeBody}
              onChange={(e) => setComposeBody(e.target.value)}
              className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposeOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={sending}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              {sending ? "Sending..." : "Send Email"}
            </button>
          </div>
        </form>
      </NativeModalDialog>
    </div>
  );
}

export default function WebmailPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB] text-sm text-slate-500">
          <RefreshCw
            className="mr-2 h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading WPCloud Webmail...
        </div>
      }
    >
      <WebmailContent />
    </Suspense>
  );
}
