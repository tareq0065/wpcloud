"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  Archive,
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  FileEdit,
  Folder,
  FolderInput,
  Forward,
  Globe,
  Inbox,
  Lock,
  LogOut,
  Mail,
  MailOpen,
  Paperclip,
  PenSquare,
  Printer,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Star,
  Trash2,
} from "lucide-react";
import type {
  MaildirFolderSummary,
  MaildirMessageDetail,
  MaildirMessageSummary,
} from "@wpcloud/agent/maildir-reader";
import {
  WebmailComposer,
  type ComposeDraftState,
} from "@/components/WebmailComposer";
import { InfiniteScrollSentinel } from "@/components/InfiniteScrollSentinel";
import { ToastProvider, useToast } from "@/components/ToastProvider";

const STARRED_FOLDER_ID = "__STARRED__";
const PAGE_SIZE = 40;

function extractEmailAddress(raw: string): string {
  const angle = raw.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (angle) return angle[1].trim().toLowerCase();
  const bare = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return bare ? bare[0].trim().toLowerCase() : raw.trim().toLowerCase();
}

function extractAllEmailAddresses(raw: string): string[] {
  if (!raw) return [];
  const matches = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
  if (!matches) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const addr of matches) {
    const lower = addr.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(lower);
    }
  }
  return out;
}

function parseSenderDisplay(from: string): {
  name: string;
  email: string;
  initial: string;
} {
  const email = extractEmailAddress(from);
  const cleaned = from
    .replace(/<[^>]+>/g, "")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .trim();
  const name = cleaned || email || "(Unknown)";
  const initial = (name[0] || "?").toUpperCase();
  return { name, email, initial };
}

function formatMessageDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function prefixSubject(subject: string, prefix: "Re:" | "Fwd:"): string {
  const trimmed = (subject || "").trim() || "(No Subject)";
  const regex = prefix === "Re:" ? /^re:\s*/i : /^(fwd?|fw):\s*/i;
  return regex.test(trimmed) ? trimmed : `${prefix} ${trimmed}`;
}

function buildQuotedBody(
  detail: MaildirMessageDetail,
  mode: "reply" | "reply_all" | "forward"
): { html: string; text: string } {
  const dateStr = new Date(detail.date).toLocaleString();
  const originalHtml = detail.htmlBody
    ? detail.htmlBody
    : `<div style="white-space:pre-wrap;">${escapeHtml(detail.textBody || "")}</div>`;
  const originalText = detail.textBody || "";

  if (mode === "forward") {
    const html =
      `<div><br></div><div><br></div>` +
      `<div style="color:#475569;font-size:12px;border-top:1px solid #e2e8f0;padding-top:10px;margin-top:8px;">` +
      `<strong>---------- Forwarded message ----------</strong><br>` +
      `<strong>From:</strong> ${escapeHtml(detail.from)}<br>` +
      `<strong>Date:</strong> ${escapeHtml(dateStr)}<br>` +
      `<strong>Subject:</strong> ${escapeHtml(detail.subject)}<br>` +
      `<strong>To:</strong> ${escapeHtml(detail.to)}` +
      (detail.cc ? `<br><strong>Cc:</strong> ${escapeHtml(detail.cc)}` : "") +
      `</div><div style="margin-top:10px;">${originalHtml}</div>`;
    const text =
      `\n\n---------- Forwarded message ----------\n` +
      `From: ${detail.from}\n` +
      `Date: ${dateStr}\n` +
      `Subject: ${detail.subject}\n` +
      `To: ${detail.to}\n` +
      (detail.cc ? `Cc: ${detail.cc}\n` : "") +
      `\n${originalText}`;
    return { html, text };
  }

  const html =
    `<div><br></div><div><br></div>` +
    `<div style="color:#64748b;font-size:12px;margin-bottom:6px;">On ${escapeHtml(
      dateStr
    )}, ${escapeHtml(detail.from)} wrote:</div>` +
    `<blockquote style="margin:0 0 0 8px;padding-left:12px;border-left:2px solid #cbd5e1;color:#334155;">${originalHtml}</blockquote>`;
  const quotedLines = originalText
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const text = `\n\nOn ${dateStr}, ${detail.from} wrote:\n${quotedLines}`;
  return { html, text };
}

function buildEmailIframeDoc(htmlBody: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<base target="_blank" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-break: break-word;
  }
  body {
    padding: 16px 20px;
  }
  img {
    max-width: 100%;
    height: auto;
  }
  a {
    color: #4f46e5;
  }
  table {
    max-width: 100%;
  }
  pre {
    white-space: pre-wrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
  }
  blockquote {
    margin: 8px 0;
    padding-left: 12px;
    border-left: 3px solid #cbd5e1;
    color: #475569;
  }
</style>
</head>
<body>${htmlBody}</body>
</html>`;
}

function folderIcon(id: string) {
  switch (id) {
    case "INBOX":
      return Inbox;
    case STARRED_FOLDER_ID:
      return Star;
    case ".Sent":
      return Send;
    case ".Drafts":
      return FileEdit;
    case ".Archive":
      return Archive;
    case ".Junk":
      return ShieldAlert;
    case ".Trash":
      return Trash2;
    default:
      return Folder;
  }
}

function getMessageSnippet(msg: MaildirMessageDetail): string {
  const raw =
    msg.textBody ||
    msg.htmlBody
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"');
  const compact = raw.replace(/\s+/g, " ").trim();
  return compact.length > 120 ? `${compact.slice(0, 120)}…` : compact || "(No preview)";
}

function threadMessageKey(msg: { folder: string; id: string }): string {
  return `${msg.folder}:${msg.id}`;
}

function folderDisplayName(id: string, folders: MaildirFolderSummary[]): string {
  if (id === STARRED_FOLDER_ID) return "Starred";
  if (id === "INBOX") return "Inbox";
  const found = folders.find((f) => f.id === id);
  if (found) return found.label;
  return id.startsWith(".") ? id.slice(1) : id;
}

function WebmailContent() {
  const searchParams = useSearchParams();
  const devDomainParam = (searchParams.get("domain") || "").trim().toLowerCase();

  const [checking, setChecking] = useState(true);
  const [domainLockedMessage, setDomainLockedMessage] = useState("");
  const [boundDomain, setBoundDomain] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [email, setEmail] = useState("");
  const [folders, setFolders] = useState<MaildirFolderSummary[]>([]);
  const [starredCount, setStarredCount] = useState(0);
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
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [messages, setMessages] = useState<MaildirMessageSummary[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmEmptyFolder, setConfirmEmptyFolder] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const fetchSeqRef = useRef(0);
  const nextOffsetRef = useRef(0);

  // Reading pane & Gmail-style conversation thread state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] =
    useState<MaildirMessageDetail | null>(null);
  const [threadMessages, setThreadMessages] = useState<MaildirMessageDetail[]>(
    []
  );
  const [expandedThreadKeys, setExpandedThreadKeys] = useState<Set<string>>(
    new Set()
  );
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [inlineComposer, setInlineComposer] =
    useState<ComposeDraftState | null>(null);
  const [floatingComposer, setFloatingComposer] =
    useState<ComposeDraftState | null>(null);
  const inlineComposerAnchorRef = useRef<HTMLDivElement | null>(null);
  const threadBottomRef = useRef<HTMLDivElement | null>(null);

  // Floating toast notifications (no layout shift)
  const { notify } = useToast();
  const showBanner = useCallback(
    (text: string, tone: "success" | "error" | "info" = "success") => {
      notify(text, tone);
    },
    [notify]
  );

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

  const refreshMeta = useCallback(async () => {
    try {
      const res = await fetch(buildWebmailUrl({ action: "session" }));
      if (!res.ok) return;
      const data = await res.json();
      if (data.authenticated) {
        setFolders(data.folders || []);
        setStarredCount(Number(data.starredCount || 0));
        setCanSendSmtp(Boolean(data.canSendSmtp));
      } else {
        setAuthenticated(false);
      }
    } catch {
      // ignore transient refresh failure
    }
  }, [buildWebmailUrl]);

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
        setStarredCount(Number(data.starredCount || 0));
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
    async (
      folder: string,
      q: string,
      unreadFilter: boolean,
      append = false
    ) => {
      const seq = ++fetchSeqRef.current;
      const offset = append ? nextOffsetRef.current : 0;

      if (append) {
        setLoadingMoreMessages(true);
      } else {
        setLoadingMessages(true);
        setLoadingMoreMessages(false);
        nextOffsetRef.current = 0;
        if (listScrollRef.current) {
          listScrollRef.current.scrollTop = 0;
        }
      }

      try {
        const params: Record<string, string> = {
          action: "messages",
          folder,
          offset: String(offset),
          limit: String(PAGE_SIZE),
          q,
        };
        if (unreadFilter) params.unreadOnly = "1";
        const res = await fetch(buildWebmailUrl(params));
        if (seq !== fetchSeqRef.current) return;
        if (res.status === 401) {
          setAuthenticated(false);
          return;
        }
        const data = await res.json();
        if (seq !== fetchSeqRef.current) return;
        if (res.ok) {
          const incoming = (data.messages || []) as MaildirMessageSummary[];
          const total = Number(data.total || 0);
          const computedNextOffset =
            typeof data.nextOffset === "number"
              ? data.nextOffset
              : offset + incoming.length;
          const computedHasMore =
            typeof data.hasMore === "boolean"
              ? data.hasMore
              : computedNextOffset < total;

          nextOffsetRef.current = computedNextOffset;
          setTotalMessages(total);
          setHasMoreMessages(computedHasMore);

          if (append) {
            setMessages((prev) => {
              const seen = new Set(prev.map((m) => `${m.folder}:${m.id}`));
              const merged = [...prev];
              for (const item of incoming) {
                const key = `${item.folder}:${item.id}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  merged.push(item);
                }
              }
              return merged;
            });
          } else {
            setMessages(incoming);
          }
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoadingMessages(false);
          setLoadingMoreMessages(false);
        }
      }
    },
    [buildWebmailUrl]
  );

  const handleLoadMoreMessages = useCallback(async () => {
    if (!authenticated || loadingMessages || loadingMoreMessages || !hasMoreMessages) {
      return;
    }
    await loadFolderMessages(activeFolder, searchQuery, unreadOnly, true);
  }, [
    authenticated,
    loadingMessages,
    loadingMoreMessages,
    hasMoreMessages,
    loadFolderMessages,
    activeFolder,
    searchQuery,
    unreadOnly,
  ]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (authenticated) {
      setSelectedIds(new Set());
      setConfirmEmptyFolder(false);
      void loadFolderMessages(activeFolder, searchQuery, unreadOnly);
    }
  }, [authenticated, activeFolder, searchQuery, unreadOnly, loadFolderMessages]);

  // Order folders in Gmail-style order with Starred inserted right after INBOX
  const sidebarItems = useMemo(() => {
    const preferredOrder = [
      "INBOX",
      ".Sent",
      ".Drafts",
      ".Archive",
      ".Junk",
      ".Trash",
    ];
    const byId = new Map(folders.map((f) => [f.id, f]));
    const ordered: {
      id: string;
      label: string;
      badge: number;
      badgeEmphasis: boolean;
    }[] = [];

    const inbox = byId.get("INBOX");
    if (inbox) {
      ordered.push({
        id: "INBOX",
        label: "Inbox",
        badge: inbox.unreadCount > 0 ? inbox.unreadCount : inbox.totalCount,
        badgeEmphasis: inbox.unreadCount > 0,
      });
    }

    ordered.push({
      id: STARRED_FOLDER_ID,
      label: "Starred",
      badge: starredCount,
      badgeEmphasis: false,
    });

    for (const id of preferredOrder.slice(1)) {
      const f = byId.get(id);
      if (!f) continue;
      ordered.push({
        id: f.id,
        label: id === ".Junk" ? "Spam / Junk" : f.label,
        badge:
          id === ".Drafts"
            ? f.totalCount
            : f.unreadCount > 0
              ? f.unreadCount
              : f.totalCount,
        badgeEmphasis: id === ".Drafts" ? f.totalCount > 0 : f.unreadCount > 0,
      });
    }

    for (const f of folders) {
      if (preferredOrder.includes(f.id)) continue;
      ordered.push({
        id: f.id,
        label: f.label,
        badge: f.unreadCount > 0 ? f.unreadCount : f.totalCount,
        badgeEmphasis: f.unreadCount > 0,
      });
    }

    return ordered;
  }, [folders, starredCount]);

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
      setThreadMessages([]);
    setInlineComposer(null);
    setFloatingComposer(null);
    setMessages([]);
    setFolders([]);
    setSelectedIds(new Set());
  }

  function openNewCompose() {
    setFloatingComposer({
      key: `new-${Date.now()}`,
      mode: "new",
      to: "",
      cc: "",
      bcc: "",
      subject: "",
      html: "",
      text: "",
    });
  }

  function openDraftInComposer(detail: MaildirMessageDetail) {
    setFloatingComposer({
      key: `draft-${detail.id}-${Date.now()}`,
      mode: "draft",
      to: detail.to === "(No Recipient)" ? "" : detail.to,
      cc: detail.cc || "",
      bcc: detail.bcc || "",
      subject: detail.subject === "(No Subject)" ? "" : detail.subject,
      html:
        detail.htmlBody ||
        (detail.textBody
          ? `<div style="white-space:pre-wrap;">${escapeHtml(detail.textBody)}</div>`
          : ""),
      text: detail.textBody || "",
      inReplyTo: detail.inReplyTo || undefined,
      references: detail.references || undefined,
      draftId: detail.id,
    });
  }

  function startReplyOrForward(
    detail: MaildirMessageDetail,
    mode: "reply" | "reply_all" | "forward"
  ) {
    const myEmail = email.toLowerCase();
    const rawSender = extractEmailAddress(detail.replyTo || detail.from);
    // If replying to our own sent message in a thread, address the recipient instead of ourselves
    const senderAddr =
      rawSender === myEmail
        ? extractAllEmailAddresses(detail.to).find((a) => a !== myEmail) ||
          rawSender
        : rawSender;
    let to = "";
    let cc = "";

    if (mode === "reply") {
      to = senderAddr;
    } else if (mode === "reply_all") {
      to = senderAddr;
      const others = [
        ...extractAllEmailAddresses(detail.to),
        ...extractAllEmailAddresses(detail.cc),
      ].filter((addr) => addr !== myEmail && addr !== senderAddr);
      cc = Array.from(new Set(others)).join(", ");
    }

    const subject = prefixSubject(
      detail.subject,
      mode === "forward" ? "Fwd:" : "Re:"
    );
    const { html, text } = buildQuotedBody(detail, mode);
    const refs = [detail.references, detail.messageId]
      .filter(Boolean)
      .join(" ")
      .trim();

    // Anchor replyFolder/replyId on the thread's selected mailbox item when available
    const replyTarget = selectedDetail || detail;

    setInlineComposer({
      key: `${mode}-${detail.id}-${Date.now()}`,
      mode,
      to,
      cc,
      bcc: "",
      subject,
      html,
      text,
      inReplyTo: mode === "forward" ? undefined : detail.messageId || undefined,
      references: mode === "forward" ? undefined : refs || undefined,
      replyFolder: mode === "forward" ? undefined : replyTarget.folder,
      replyId: mode === "forward" ? undefined : replyTarget.id,
    });

    setTimeout(() => {
      inlineComposerAnchorRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }, 60);
  }

  async function refreshOpenThread(
    folder: string,
    id: string,
    expandLatestOnly = false
  ) {
    try {
      const res = await fetch(
        buildWebmailUrl({
          action: "thread",
          folder,
          id,
          markRead: "0",
        })
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data.message) {
        const anchor = data.message as MaildirMessageDetail;
        const thread = (
          Array.isArray(data.thread) && data.thread.length > 0
            ? data.thread
            : [anchor]
        ) as MaildirMessageDetail[];
        setSelectedId(anchor.id);
        setSelectedDetail(anchor);
        setThreadMessages(thread);

        const latest = thread[thread.length - 1];
        setExpandedThreadKeys((prev) => {
          const next = expandLatestOnly ? new Set<string>() : new Set(prev);
          next.add(threadMessageKey(anchor));
          if (latest) next.add(threadMessageKey(latest));
          return next;
        });

        setTimeout(() => {
          threadBottomRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "end",
          });
        }, 80);
      }
    } catch {
      // ignore transient reload errors
    }
  }

  async function openMessage(msg: MaildirMessageSummary) {
    setSelectedId(msg.id);
    setInlineComposer(null);
    setLoadingDetail(true);
    const isDraft = msg.folder === ".Drafts" || msg.draft;
    try {
      const res = await fetch(
        buildWebmailUrl({
          action: "thread",
          folder: msg.folder,
          id: msg.id,
          markRead: isDraft ? "0" : "1",
        })
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data.message) {
        const detail = data.message as MaildirMessageDetail;
        const thread = (
          Array.isArray(data.thread) && data.thread.length > 0
            ? data.thread
            : [detail]
        ) as MaildirMessageDetail[];
        setSelectedId(detail.id);
        setSelectedDetail(detail);
        setThreadMessages(thread);

        // Gmail-style defaults: collapse earlier replies, expand clicked + latest message
        const initialExpanded = new Set<string>([threadMessageKey(detail)]);
        const latest = thread[thread.length - 1];
        if (latest) initialExpanded.add(threadMessageKey(latest));
        setExpandedThreadKeys(initialExpanded);

        // Maildir marks-as-read by renaming the file (id changes); sync list & selection
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msg.id && m.folder === msg.folder
              ? {
                  ...m,
                  id: detail.id,
                  unread: detail.unread,
                  flagged: detail.flagged,
                  replied: detail.replied,
                }
              : m
          )
        );
        if (msg.id !== detail.id) {
          setSelectedIds((prev) => {
            if (!prev.has(msg.id)) return prev;
            const next = new Set(prev);
            next.delete(msg.id);
            next.add(detail.id);
            return next;
          });
        }
        if (msg.unread && !detail.unread) {
          void refreshMeta();
        }
        if (isDraft) {
          openDraftInComposer(detail);
        }
      }
    } finally {
      setLoadingDetail(false);
    }
  }

  async function postWebmailJson(payload: Record<string, unknown>) {
    const res = await fetch(webmailPostUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      setAuthenticated(false);
      throw new Error("Session expired. Please sign in again.");
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Webmail action failed");
    }
    return data;
  }

  async function updateFlags(
    targets: { folder: string; id: string }[],
    patch: { seen?: boolean; flagged?: boolean }
  ) {
    if (targets.length === 0) return;
    setActionBusy(true);
    try {
      const data = await postWebmailJson({
        action: "flags",
        items: targets,
        ...patch,
      });
      const updatedList = (data.updated || []) as {
        oldId: string;
        folder: string;
        id: string;
        unread: boolean;
        flagged: boolean;
        replied: boolean;
      }[];
      const byOldKey = new Map(
        updatedList.map((u) => [`${u.folder}:${u.oldId}`, u])
      );

      setMessages((prev) => {
        const mapped = prev.map((m) => {
          const hit = byOldKey.get(`${m.folder}:${m.id}`);
          if (!hit) return m;
          return {
            ...m,
            id: hit.id,
            unread: hit.unread,
            flagged: hit.flagged,
            replied: hit.replied,
          };
        });
        if (activeFolder === STARRED_FOLDER_ID && patch.flagged === false) {
          return mapped.filter((m) => m.flagged);
        }
        if (unreadOnly && patch.seen === true) {
          return mapped.filter((m) => m.unread);
        }
        return mapped;
      });

      if (selectedDetail) {
        const hit = byOldKey.get(`${selectedDetail.folder}:${selectedDetail.id}`);
        if (hit) {
          setSelectedId(hit.id);
          setSelectedDetail((prev) =>
            prev
              ? {
                  ...prev,
                  id: hit.id,
                  unread: hit.unread,
                  flagged: hit.flagged,
                  replied: hit.replied,
                }
              : null
          );
        }
      }

      setSelectedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          const match = updatedList.find((u) => u.oldId === id);
          next.add(match ? match.id : id);
        }
        return next;
      });

      void refreshMeta();
    } catch (err: unknown) {
      showBanner(
        err instanceof Error ? err.message : "Failed to update message",
        "error"
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function moveMessages(
    targets: { folder: string; id: string }[],
    toFolder: string,
    successText?: string
  ) {
    if (targets.length === 0) return;
    setActionBusy(true);
    try {
      await postWebmailJson({
        action: "move",
        items: targets,
        toFolder,
      });
      const removedKeys = new Set(targets.map((t) => `${t.folder}:${t.id}`));
      setMessages((prev) =>
        prev.filter((m) => !removedKeys.has(`${m.folder}:${m.id}`))
      );
      nextOffsetRef.current = Math.max(0, nextOffsetRef.current - targets.length);
      setTotalMessages((prev) => Math.max(0, prev - targets.length));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of targets) next.delete(t.id);
        return next;
      });
      if (
        selectedDetail &&
        removedKeys.has(`${selectedDetail.folder}:${selectedDetail.id}`)
      ) {
        setSelectedId(null);
        setSelectedDetail(null);
      setThreadMessages([]);
        setInlineComposer(null);
      }
      showBanner(
        successText ||
          `Moved ${targets.length} message${targets.length > 1 ? "s" : ""} to ${folderDisplayName(
            toFolder,
            folders
          )}.`
      );
      void refreshMeta();
    } catch (err: unknown) {
      showBanner(
        err instanceof Error ? err.message : "Failed to move message",
        "error"
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteMessages(
    targets: { folder: string; id: string }[],
    permanent = false
  ) {
    if (targets.length === 0) return;
    setActionBusy(true);
    try {
      const data = await postWebmailJson({
        action: "delete",
        items: targets,
        permanent,
      });
      const removedKeys = new Set(targets.map((t) => `${t.folder}:${t.id}`));
      setMessages((prev) =>
        prev.filter((m) => !removedKeys.has(`${m.folder}:${m.id}`))
      );
      nextOffsetRef.current = Math.max(0, nextOffsetRef.current - targets.length);
      setTotalMessages((prev) => Math.max(0, prev - targets.length));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of targets) next.delete(t.id);
        return next;
      });
      if (
        selectedDetail &&
        removedKeys.has(`${selectedDetail.folder}:${selectedDetail.id}`)
      ) {
        setSelectedId(null);
        setSelectedDetail(null);
      setThreadMessages([]);
        setInlineComposer(null);
      }
      const permCount = Number(data.permanentlyDeletedCount || 0);
      showBanner(
        permCount > 0
          ? `Permanently deleted ${permCount} message${permCount > 1 ? "s" : ""}.`
          : `Moved ${targets.length} message${targets.length > 1 ? "s" : ""} to Trash.`
      );
      void refreshMeta();
    } catch (err: unknown) {
      showBanner(
        err instanceof Error ? err.message : "Failed to delete message",
        "error"
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteSingleThreadMessage(msg: MaildirMessageDetail) {
    setActionBusy(true);
    const permanent = msg.folder === ".Trash";
    try {
      const data = await postWebmailJson({
        action: "delete",
        folder: msg.folder,
        id: msg.id,
        permanent,
      });

      const deletedKey = threadMessageKey(msg);
      const remainingThread = threadMessages.filter(
        (m) => threadMessageKey(m) !== deletedKey
      );

      // Update left message list only if that specific folder/message is displayed there
      let removedFromList = false;
      setMessages((prev) => {
        const next = prev.filter(
          (m) => !(m.folder === msg.folder && m.id === msg.id)
        );
        removedFromList = next.length !== prev.length;
        return next;
      });
      if (removedFromList) {
        nextOffsetRef.current = Math.max(0, nextOffsetRef.current - 1);
        setTotalMessages((prev) => Math.max(0, prev - 1));
      }
      setSelectedIds((prev) => {
        if (!prev.has(msg.id)) return prev;
        const next = new Set(prev);
        next.delete(msg.id);
        return next;
      });

      if (remainingThread.length === 0) {
        setSelectedId(null);
        setSelectedDetail(null);
        setThreadMessages([]);
        setInlineComposer(null);
      } else {
        setThreadMessages(remainingThread);
        const latestRemaining = remainingThread[remainingThread.length - 1];
        setExpandedThreadKeys((prev) => {
          const next = new Set(prev);
          next.delete(deletedKey);
          if (latestRemaining) next.add(threadMessageKey(latestRemaining));
          return next;
        });
        if (
          selectedDetail &&
          threadMessageKey(selectedDetail) === deletedKey &&
          latestRemaining
        ) {
          setSelectedId(latestRemaining.id);
          setSelectedDetail(latestRemaining);
        }
      }

      const permCount = Number(data.permanentlyDeletedCount || 0);
      const isReplyCard = msg.folder === ".Sent";
      showBanner(
        permCount > 0
          ? isReplyCard
            ? "Reply permanently deleted."
            : "Message permanently deleted."
          : isReplyCard
            ? "Reply moved to Trash."
            : "Message moved to Trash."
      );
      void refreshMeta();
    } catch (err: unknown) {
      showBanner(
        err instanceof Error ? err.message : "Failed to delete message",
        "error"
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function handleEmptyCurrentFolder() {
    if (activeFolder !== ".Trash" && activeFolder !== ".Junk") return;
    setActionBusy(true);
    try {
      const data = await postWebmailJson({
        action: "empty_folder",
        folder: activeFolder,
      });
      setMessages([]);
      setTotalMessages(0);
      setHasMoreMessages(false);
      nextOffsetRef.current = 0;
      setSelectedIds(new Set());
      setSelectedId(null);
      setSelectedDetail(null);
      setThreadMessages([]);
      setInlineComposer(null);
      setConfirmEmptyFolder(false);
      showBanner(
        `Permanently deleted ${Number(data.deletedCount || 0)} message(s) from ${folderDisplayName(
          activeFolder,
          folders
        )}.`
      );
      void refreshMeta();
    } catch (err: unknown) {
      showBanner(
        err instanceof Error ? err.message : "Failed to empty folder",
        "error"
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function sendOutgoingEmail(payload: {
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    text: string;
    files: File[];
    inReplyTo?: string;
    references?: string;
    replyFolder?: string;
    replyId?: string;
    draftId?: string;
  }) {
    let res: Response;
    if (payload.files.length > 0) {
      const form = new FormData();
      form.append("action", "send");
      form.append("to", payload.to);
      form.append("cc", payload.cc);
      form.append("bcc", payload.bcc);
      form.append("subject", payload.subject);
      form.append("html", payload.html);
      form.append("text", payload.text);
      if (payload.inReplyTo) form.append("inReplyTo", payload.inReplyTo);
      if (payload.references) form.append("references", payload.references);
      if (payload.replyFolder) form.append("replyFolder", payload.replyFolder);
      if (payload.replyId) form.append("replyId", payload.replyId);
      if (payload.draftId) form.append("draftId", payload.draftId);
      for (const file of payload.files) {
        form.append("attachments", file, file.name);
      }
      res = await fetch(webmailPostUrl, { method: "POST", body: form });
    } else {
      res = await fetch(webmailPostUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          to: payload.to,
          cc: payload.cc,
          bcc: payload.bcc,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          inReplyTo: payload.inReplyTo,
          references: payload.references,
          replyFolder: payload.replyFolder,
          replyId: payload.replyId,
          draftId: payload.draftId,
        }),
      });
    }

    if (res.status === 401) {
      setAuthenticated(false);
      throw new Error("Session expired. Please sign in again.");
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to send email");
    }

    const isReply = Boolean(payload.replyFolder && payload.replyId);
    showBanner(isReply ? "Reply sent." : "Email sent & saved to Sent folder.");
    void refreshMeta();

    const nextAnchorId =
      typeof data.updatedReplyId === "string" && data.updatedReplyId
        ? data.updatedReplyId
        : payload.replyId;

    if (isReply && payload.replyFolder && nextAnchorId) {
      // Sync renamed replied-to message ID & replied badge in message list
      setMessages((prev) =>
        prev.map((m) =>
          m.folder === payload.replyFolder && m.id === payload.replyId
            ? { ...m, id: nextAnchorId, replied: true, unread: false }
            : m
        )
      );
      // Reload the open thread so the newly sent reply appears immediately below (Gmail-style)
      await refreshOpenThread(payload.replyFolder, nextAnchorId);
    }

    if (activeFolder === ".Sent" || activeFolder === ".Drafts") {
      void loadFolderMessages(activeFolder, searchQuery, unreadOnly);
    }
  }

  async function saveDraftToServer(payload: {
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    text: string;
    files: File[];
    inReplyTo?: string;
    references?: string;
    existingDraftId?: string;
  }): Promise<string | null> {
    let res: Response;
    if (payload.files.length > 0) {
      const form = new FormData();
      form.append("action", "save_draft");
      form.append("to", payload.to);
      form.append("cc", payload.cc);
      form.append("bcc", payload.bcc);
      form.append("subject", payload.subject);
      form.append("html", payload.html);
      form.append("text", payload.text);
      if (payload.inReplyTo) form.append("inReplyTo", payload.inReplyTo);
      if (payload.references) form.append("references", payload.references);
      if (payload.existingDraftId) {
        form.append("existingDraftId", payload.existingDraftId);
      }
      for (const file of payload.files) {
        form.append("attachments", file, file.name);
      }
      res = await fetch(webmailPostUrl, { method: "POST", body: form });
    } else {
      res = await fetch(webmailPostUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          to: payload.to,
          cc: payload.cc,
          bcc: payload.bcc,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          inReplyTo: payload.inReplyTo,
          references: payload.references,
          existingDraftId: payload.existingDraftId,
        }),
      });
    }
    if (res.status === 401) {
      setAuthenticated(false);
      throw new Error("Session expired.");
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to save draft");
    }
    void refreshMeta();
    if (activeFolder === ".Drafts") {
      void loadFolderMessages(".Drafts", searchQuery, unreadOnly);
    }
    return typeof data.draftId === "string" ? data.draftId : null;
  }

  async function discardComposerDraft(
    draftId: string | undefined,
    which: "inline" | "floating"
  ) {
    if (which === "inline") setInlineComposer(null);
    else setFloatingComposer(null);

    if (draftId) {
      try {
        await postWebmailJson({
          action: "delete",
          folder: ".Drafts",
          id: draftId,
          permanent: true,
        });
        showBanner("Draft discarded.");
        void refreshMeta();
        if (activeFolder === ".Drafts") {
          void loadFolderMessages(".Drafts", searchQuery, unreadOnly);
          if (selectedDetail?.id === draftId) {
            setSelectedId(null);
            setSelectedDetail(null);
      setThreadMessages([]);
          }
        }
      } catch {
        // ignore if already removed
      }
    }
  }

  function handlePrintSelected() {
    if (!selectedDetail) return;
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
    const bodyHtml = selectedDetail.htmlBody
      ? selectedDetail.htmlBody
      : `<pre style="white-space:pre-wrap;font-family:sans-serif;">${escapeHtml(
          selectedDetail.textBody || ""
        )}</pre>`;
    iframe.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><title>${escapeHtml(
      selectedDetail.subject
    )}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0f172a;padding:24px;line-height:1.5;}h1{font-size:18px;margin:0 0 12px;}dl{font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;padding-bottom:12px;margin-bottom:16px;}img{max-width:100%;height:auto;}</style></head><body><h1>${escapeHtml(
      selectedDetail.subject
    )}</h1><dl><div><strong>From:</strong> ${escapeHtml(
      selectedDetail.from
    )}</div><div><strong>To:</strong> ${escapeHtml(
      selectedDetail.to
    )}</div>${
      selectedDetail.cc
        ? `<div><strong>Cc:</strong> ${escapeHtml(selectedDetail.cc)}</div>`
        : ""
    }<div><strong>Date:</strong> ${escapeHtml(
      new Date(selectedDetail.date).toLocaleString()
    )}</div></dl>${bodyHtml}</body></html>`;
    iframe.onload = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => iframe.remove(), 1500);
      }
    };
    document.body.appendChild(iframe);
  }

  const selectedMessageTargets = useMemo(
    () =>
      messages
        .filter((m) => selectedIds.has(m.id))
        .map((m) => ({ folder: m.folder, id: m.id })),
    [messages, selectedIds]
  );

  const allSelected =
    messages.length > 0 && selectedIds.size === messages.length;

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(messages.map((m) => m.id)));
    }
  }

  function toggleSelectOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

  const moveTargetFolders = folders.filter(
    (f) => f.id !== (selectedDetail?.folder || "")
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#F6F8FC]">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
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
              void refreshMeta();
              void loadFolderMessages(activeFolder, searchQuery, unreadOnly);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingMessages ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </button>
        </div>
      </header>

      {/* 3-pane Gmail-style layout */}
      <div className="grid flex-1 grid-cols-1 gap-3 p-3.5 lg:grid-cols-12">
        {/* Left Sidebar: Compose + Folders */}
        <aside className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-3 shadow-2xs lg:col-span-2">
          <button
            type="button"
            onClick={openNewCompose}
            className="mb-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 px-4 py-3 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition hover:bg-indigo-500 active:scale-[0.99]"
          >
            <PenSquare className="h-4 w-4" aria-hidden="true" />
            Compose
          </button>

          <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Mailboxes
          </div>
          <nav aria-label="Mailbox folders" className="space-y-0.5">
            {sidebarItems.map((item) => {
              const Icon = folderIcon(item.id);
              const isActive = activeFolder === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => {
                    setActiveFolder(item.id);
                    setSelectedId(null);
                    setSelectedDetail(null);
      setThreadMessages([]);
                    setInlineComposer(null);
                  }}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition ${
                    isActive
                      ? "bg-indigo-50 font-bold text-indigo-700"
                      : "font-medium text-slate-700 hover:bg-slate-100/80"
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        item.id === STARRED_FOLDER_ID && isActive
                          ? "fill-amber-400 text-amber-500"
                          : ""
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge > 0 && (
                    <span
                      className={`ml-2 shrink-0 rounded-full px-2 py-0.5 text-[10px] tabular-nums ${
                        item.badgeEmphasis
                          ? "bg-indigo-600 font-bold text-white"
                          : "bg-slate-100 font-semibold text-slate-600"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Middle Pane: Message List */}
        <section
          className={`flex flex-col rounded-2xl border border-slate-200/80 bg-white p-3 shadow-2xs lg:col-span-4 ${
            selectedDetail ? "hidden lg:flex" : "flex"
          }`}
        >
          {/* Search + Unread toggle */}
          <div className="mb-2.5 flex items-center gap-2">
            <search className="flex-1">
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
            <button
              type="button"
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly((prev) => !prev)}
              className={`shrink-0 rounded-xl border px-2.5 py-2 text-[11px] font-semibold transition ${
                unreadOnly
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              Unread
            </button>
          </div>

          {/* Select-all & Bulk Actions Toolbar */}
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-1 pb-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleSelectAll}
                title={allSelected ? "Deselect all" : "Select all"}
                aria-label={allSelected ? "Deselect all messages" : "Select all messages"}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                {allSelected ? (
                  <CheckSquare className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                ) : (
                  <Square className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <span className="text-[11px] font-semibold text-slate-600">
                {selectedIds.size > 0
                  ? `${selectedIds.size} selected`
                  : `${folderDisplayName(activeFolder, folders)} (${totalMessages})`}
              </span>
            </div>

            {selectedIds.size > 0 ? (
              <div className="flex items-center gap-0.5" role="toolbar" aria-label="Bulk message actions">
                <button
                  type="button"
                  disabled={actionBusy}
                  title="Mark read"
                  aria-label="Mark selected as read"
                  onClick={() =>
                    void updateFlags(selectedMessageTargets, { seen: true })
                  }
                  className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  title="Mark unread"
                  aria-label="Mark selected as unread"
                  onClick={() =>
                    void updateFlags(selectedMessageTargets, { seen: false })
                  }
                  className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  title="Star"
                  aria-label="Star selected"
                  onClick={() =>
                    void updateFlags(selectedMessageTargets, { flagged: true })
                  }
                  className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-amber-500"
                >
                  <Star className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {activeFolder !== ".Archive" && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    title="Archive"
                    aria-label="Archive selected"
                    onClick={() =>
                      void moveMessages(selectedMessageTargets, ".Archive")
                    }
                    className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  >
                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
                {activeFolder !== ".Junk" && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    title="Report spam"
                    aria-label="Move selected to Spam"
                    onClick={() =>
                      void moveMessages(selectedMessageTargets, ".Junk")
                    }
                    className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-amber-600"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={actionBusy}
                  title={activeFolder === ".Trash" ? "Delete forever" : "Delete"}
                  aria-label={
                    activeFolder === ".Trash"
                      ? "Delete selected permanently"
                      : "Move selected to Trash"
                  }
                  onClick={() =>
                    void deleteMessages(
                      selectedMessageTargets,
                      activeFolder === ".Trash"
                    )
                  }
                  className="rounded-lg p-1.5 text-slate-600 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              loadingMessages && (
                <RefreshCw
                  className="h-3.5 w-3.5 animate-spin text-indigo-600"
                  aria-hidden="true"
                />
              )
            )}
          </div>

          {/* Empty Trash / Empty Junk Banner */}
          {(activeFolder === ".Trash" || activeFolder === ".Junk") &&
            messages.length > 0 && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900">
                <span>
                  {activeFolder === ".Trash"
                    ? "Trash messages"
                    : "Spam / Junk messages"}
                </span>
                {!confirmEmptyFolder ? (
                  <button
                    type="button"
                    onClick={() => setConfirmEmptyFolder(true)}
                    className="font-bold text-rose-700 hover:underline"
                  >
                    Empty {activeFolder === ".Trash" ? "Trash" : "Junk"} now
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleEmptyCurrentFolder()}
                      className="rounded-md bg-rose-600 px-2 py-0.5 font-semibold text-white hover:bg-rose-500"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmEmptyFolder(false)}
                      className="rounded-md border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-600"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}

          {/* Message Rows (Reusable Infinite Scroll across all folders) */}
          <div
            ref={listScrollRef}
            className="max-h-[72vh] flex-1 divide-y divide-slate-100 overflow-y-auto"
          >
            {messages.length === 0 && !loadingMessages ? (
              <div className="px-4 py-14 text-center text-xs text-slate-400">
                {searchQuery || unreadOnly
                  ? "No messages match your filter."
                  : "No messages in this folder yet."}
              </div>
            ) : (
              messages.map((m) => {
                const sender = parseSenderDisplay(
                  activeFolder === ".Sent" || activeFolder === ".Drafts"
                    ? m.to || m.from
                    : m.from
                );
                const isSelectedRow = selectedId === m.id;
                const isChecked = selectedIds.has(m.id);
                const isDraftRow = m.folder === ".Drafts" || m.draft;

                return (
                  <div
                    key={`${m.folder}:${m.id}`}
                    className={`group flex items-start gap-2 px-2.5 py-2.5 transition ${
                      isSelectedRow
                        ? "bg-indigo-50/80"
                        : isChecked
                          ? "bg-sky-50/60"
                          : m.unread
                            ? "bg-white hover:bg-slate-50"
                            : "bg-slate-50/35 hover:bg-slate-100/60"
                    }`}
                  >
                    {/* Checkbox + Star */}
                    <div className="flex shrink-0 items-center gap-1 pt-0.5">
                      <button
                        type="button"
                        onClick={() => toggleSelectOne(m.id)}
                        aria-label={
                          isChecked ? "Deselect message" : "Select message"
                        }
                        className="rounded p-0.5 text-slate-400 hover:text-slate-700"
                      >
                        {isChecked ? (
                          <CheckSquare
                            className="h-3.5 w-3.5 text-indigo-600"
                            aria-hidden="true"
                          />
                        ) : (
                          <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void updateFlags([{ folder: m.folder, id: m.id }], {
                            flagged: !m.flagged,
                          })
                        }
                        title={m.flagged ? "Remove star" : "Add star"}
                        aria-label={m.flagged ? "Unstar message" : "Star message"}
                        className="rounded p-0.5 text-slate-400 hover:text-amber-500"
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${
                            m.flagged
                              ? "fill-amber-400 text-amber-500"
                              : ""
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    {/* Message body click target */}
                    <button
                      type="button"
                      onClick={() => void openMessage(m)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {m.unread && (
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-600"
                              aria-hidden="true"
                            />
                          )}
                          {isDraftRow && (
                            <span className="shrink-0 rounded bg-rose-100 px-1.5 py-0.2 text-[10px] font-bold text-rose-700">
                              Draft
                            </span>
                          )}
                          {m.replied && (
                            <Reply
                              className="h-3 w-3 shrink-0 text-indigo-500"
                              aria-label="Replied"
                            />
                          )}
                          <span
                            className={`truncate text-xs ${
                              m.unread
                                ? "font-bold text-slate-900"
                                : "font-medium text-slate-700"
                            }`}
                          >
                            {activeFolder === ".Sent" ? `To: ${sender.name}` : sender.name}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums text-slate-400">
                          {m.hasAttachments && (
                            <Paperclip
                              className="h-3 w-3 text-slate-400"
                              aria-label="Has attachments"
                            />
                          )}
                          {formatMessageDate(m.date)}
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

                    {/* Hover quick actions */}
                    <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      {m.folder !== ".Archive" && (
                        <button
                          type="button"
                          title="Archive"
                          aria-label="Archive message"
                          onClick={() =>
                            void moveMessages(
                              [{ folder: m.folder, id: m.id }],
                              ".Archive"
                            )
                          }
                          className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800"
                        >
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        title={m.folder === ".Trash" ? "Delete forever" : "Delete"}
                        aria-label="Delete message"
                        onClick={() =>
                          void deleteMessages(
                            [{ folder: m.folder, id: m.id }],
                            m.folder === ".Trash"
                          )
                        }
                        className="rounded p-1 text-slate-400 hover:bg-rose-100 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        title={m.unread ? "Mark read" : "Mark unread"}
                        aria-label={m.unread ? "Mark as read" : "Mark as unread"}
                        onClick={() =>
                          void updateFlags([{ folder: m.folder, id: m.id }], {
                            seen: m.unread,
                          })
                        }
                        className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800"
                      >
                        {m.unread ? (
                          <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            <InfiniteScrollSentinel
              rootRef={listScrollRef}
              hasMore={hasMoreMessages}
              loading={loadingMoreMessages}
              onLoadMore={handleLoadMoreMessages}
              loadingLabel="Loading older messages..."
              loadMoreLabel="Load more messages"
              endLabel={
                messages.length > 0 && !loadingMessages
                  ? `Showing all ${totalMessages} message${totalMessages === 1 ? "" : "s"}`
                  : undefined
              }
            />
          </div>
        </section>

        {/* Right Pane: Reading Pane + Action Toolbar + Inline Reply */}
        <main
          className={`flex flex-col rounded-2xl border border-slate-200/80 bg-white shadow-2xs lg:col-span-6 ${
            selectedDetail ? "flex" : "hidden lg:flex"
          }`}
        >
          {loadingDetail ? (
            <div className="flex flex-1 items-center justify-center p-8 text-xs text-slate-500">
              <RefreshCw
                className="mr-2 h-4 w-4 animate-spin text-indigo-600"
                aria-hidden="true"
              />
              Loading email...
            </div>
          ) : !selectedDetail ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-slate-400">
              <Mail
                className="mb-3 h-10 w-10 text-slate-200"
                aria-hidden="true"
              />
              <p className="font-medium text-slate-500">No message selected</p>
              <p className="mt-1 text-[11px]">
                Select an email from the list to read, reply, archive, or manage
                attachments.
              </p>
            </div>
          ) : (
            <div className="flex h-full flex-col">
              {/* Reading Pane Top Action Toolbar */}
              <div
                role="toolbar"
                aria-label="Message actions"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2 rounded-t-2xl"
              >
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(null);
                      setSelectedDetail(null);
      setThreadMessages([]);
                      setInlineComposer(null);
                    }}
                    title="Back to list"
                    aria-label="Back to message list"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 lg:hidden"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </button>

                  {selectedDetail.folder !== "INBOX" &&
                    selectedDetail.folder !== ".Sent" &&
                    selectedDetail.folder !== ".Drafts" && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void moveMessages(
                            [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                            "INBOX",
                            "Moved back to Inbox."
                          )
                        }
                        title="Move to Inbox"
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200/70"
                      >
                        <Inbox className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Move to Inbox</span>
                      </button>
                    )}

                  {selectedDetail.folder !== ".Archive" && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void moveMessages(
                          [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                          ".Archive",
                          "Archived conversation."
                        )
                      }
                      title="Archive"
                      aria-label="Archive"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
                    >
                      <Archive className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}

                  {selectedDetail.folder !== ".Junk" && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void moveMessages(
                          [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                          ".Junk",
                          "Reported as spam."
                        )
                      }
                      title="Report spam"
                      aria-label="Report spam"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-amber-100/80 hover:text-amber-700"
                    >
                      <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      void deleteMessages(
                        [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                        selectedDetail.folder === ".Trash"
                      )
                    }
                    title={
                      selectedDetail.folder === ".Trash"
                        ? "Delete forever"
                        : "Delete"
                    }
                    aria-label={
                      selectedDetail.folder === ".Trash"
                        ? "Delete forever"
                        : "Move to Trash"
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-rose-100 hover:text-rose-600"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>

                  <span
                    className="mx-1 h-4 w-px bg-slate-200"
                    aria-hidden="true"
                  />

                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      void updateFlags(
                        [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                        { seen: selectedDetail.unread }
                      )
                    }
                    title={
                      selectedDetail.unread ? "Mark as read" : "Mark as unread"
                    }
                    aria-label={
                      selectedDetail.unread ? "Mark as read" : "Mark as unread"
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
                  >
                    {selectedDetail.unread ? (
                      <MailOpen className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Mail className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      void updateFlags(
                        [{ folder: selectedDetail.folder, id: selectedDetail.id }],
                        { flagged: !selectedDetail.flagged }
                      )
                    }
                    title={selectedDetail.flagged ? "Unstar" : "Star"}
                    aria-label={
                      selectedDetail.flagged ? "Remove star" : "Add star"
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-amber-500"
                  >
                    <Star
                      className={`h-4 w-4 ${
                        selectedDetail.flagged
                          ? "fill-amber-400 text-amber-500"
                          : ""
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  {/* Move to folder selector */}
                  {moveTargetFolders.length > 0 && (
                    <label className="relative ml-1 inline-flex items-center">
                      <FolderInput
                        className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-slate-500"
                        aria-hidden="true"
                      />
                      <select
                        aria-label="Move message to folder"
                        value=""
                        disabled={actionBusy}
                        onChange={(e) => {
                          const target = e.target.value;
                          if (target) {
                            void moveMessages(
                              [
                                {
                                  folder: selectedDetail.folder,
                                  id: selectedDetail.id,
                                },
                              ],
                              target
                            );
                          }
                        }}
                        className="h-8 rounded-lg border border-slate-200 bg-white pl-7 pr-2 text-xs font-medium text-slate-700 hover:border-slate-300 focus:border-indigo-500 focus:outline-none"
                      >
                        <option value="">Move to…</option>
                        {moveTargetFolders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                {/* Right actions: Reply / Reply All / Forward / Print */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      startReplyOrForward(
                        threadMessages[threadMessages.length - 1] ||
                          selectedDetail,
                        "reply"
                      )
                    }
                    title="Reply"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200"
                  >
                    <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Reply</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      startReplyOrForward(
                        threadMessages[threadMessages.length - 1] ||
                          selectedDetail,
                        "reply_all"
                      )
                    }
                    title="Reply All"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200"
                  >
                    <ReplyAll className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden xl:inline">Reply All</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      startReplyOrForward(
                        threadMessages[threadMessages.length - 1] ||
                          selectedDetail,
                        "forward"
                      )
                    }
                    title="Forward"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200"
                  >
                    <Forward className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden xl:inline">Forward</span>
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintSelected}
                    title="Print email"
                    aria-label="Print email"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
                  >
                    <Printer className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Scrollable Gmail-style Conversation Thread + Bottom Reply Box */}
              <div className="flex-1 overflow-y-auto p-5">
                {(() => {
                  const displayThread =
                    threadMessages.length > 0 ? threadMessages : [selectedDetail];
                  const latestThreadMsg =
                    displayThread[displayThread.length - 1] || selectedDetail;
                  const allExpanded = displayThread.every((m) =>
                    expandedThreadKeys.has(threadMessageKey(m))
                  );

                  return (
                    <>
                      {/* Subject, Thread Count & Folder badge */}
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-lg font-bold tracking-tight text-slate-900">
                            {selectedDetail.subject}
                          </h2>
                          {displayThread.length > 1 && (
                            <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 ring-1 ring-indigo-600/15">
                              {displayThread.length} messages
                            </span>
                          )}
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                            {folderDisplayName(selectedDetail.folder, folders)}
                          </span>
                          {selectedDetail.replied && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Replied
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {displayThread.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (allExpanded) {
                                  setExpandedThreadKeys(
                                    new Set([threadMessageKey(latestThreadMsg)])
                                  );
                                } else {
                                  setExpandedThreadKeys(
                                    new Set(displayThread.map(threadMessageKey))
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                            >
                              {allExpanded ? (
                                <>
                                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                  Collapse all
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                  Expand all
                                </>
                              )}
                            </button>
                          )}
                          {(selectedDetail.folder === ".Drafts" ||
                            selectedDetail.draft) && (
                            <button
                              type="button"
                              onClick={() => openDraftInComposer(selectedDetail)}
                              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                            >
                              <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
                              Edit Draft
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Stacked Gmail Conversation Messages (oldest -> newest) */}
                      <div className="space-y-3">
                        {displayThread.map((msg, idx) => {
                          const key = threadMessageKey(msg);
                          const isExpanded =
                            displayThread.length === 1 ||
                            expandedThreadKeys.has(key);
                          const sender = parseSenderDisplay(msg.from);
                          const isSentByMe =
                            msg.folder === ".Sent" ||
                            sender.email === email.toLowerCase();
                          const isLast = idx === displayThread.length - 1;

                          const toggleExpand = () => {
                            if (displayThread.length === 1) return;
                            setExpandedThreadKeys((prev) => {
                              const next = new Set(prev);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          };

                          if (!isExpanded) {
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={toggleExpand}
                                className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 text-left transition hover:border-slate-300 hover:bg-slate-100/70"
                              >
                                <div className="flex min-w-0 items-center gap-3">
                                  <div
                                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                      isSentByMe
                                        ? "bg-emerald-100 text-emerald-700"
                                        : "bg-indigo-100 text-indigo-700"
                                    }`}
                                  >
                                    {sender.initial}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate text-xs font-bold text-slate-900">
                                        {isSentByMe ? "You" : sender.name}
                                      </span>
                                      {isSentByMe && (
                                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                          Sent
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-0.5 truncate text-xs text-slate-500">
                                      {getMessageSnippet(msg)}
                                    </p>
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-slate-500">
                                  {msg.attachments.length > 0 && (
                                    <Paperclip
                                      className="h-3.5 w-3.5 text-slate-400"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>{formatMessageDate(msg.date)}</span>
                                </div>
                              </button>
                            );
                          }

                          return (
                            <article
                              key={key}
                              className={`overflow-hidden rounded-2xl border bg-white ${
                                isLast && displayThread.length > 1
                                  ? "border-indigo-200/80 shadow-xs"
                                  : "border-slate-200/80"
                              }`}
                            >
                              {/* Message Header */}
                              <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5">
                                <div
                                  onClick={
                                    displayThread.length > 1
                                      ? toggleExpand
                                      : undefined
                                  }
                                  className={`flex min-w-0 flex-1 items-start gap-3 ${
                                    displayThread.length > 1 ? "cursor-pointer" : ""
                                  }`}
                                >
                                  <div
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                      isSentByMe
                                        ? "bg-emerald-100 text-emerald-700"
                                        : "bg-indigo-100 text-indigo-700"
                                    }`}
                                  >
                                    {sender.initial}
                                  </div>
                                  <div className="min-w-0 space-y-0.5 text-xs text-slate-600">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-bold text-slate-900">
                                        {isSentByMe ? `${sender.name} (You)` : sender.name}
                                      </span>
                                      <span className="truncate font-mono text-[11px] text-slate-500">
                                        &lt;{sender.email}&gt;
                                      </span>
                                      {isSentByMe && (
                                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-600/15">
                                          Sent
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate text-[11px] text-slate-500">
                                      <span className="font-semibold text-slate-600">
                                        To:
                                      </span>{" "}
                                      <span className="font-mono">{msg.to}</span>
                                    </div>
                                    {msg.cc && (
                                      <div className="truncate text-[11px] text-slate-500">
                                        <span className="font-semibold text-slate-600">
                                          Cc:
                                        </span>{" "}
                                        <span className="font-mono">{msg.cc}</span>
                                      </div>
                                    )}
                                    {msg.bcc && (
                                      <div className="truncate text-[11px] text-slate-500">
                                        <span className="font-semibold text-slate-600">
                                          Bcc:
                                        </span>{" "}
                                        <span className="font-mono">{msg.bcc}</span>
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <span className="mr-1 text-[11px] tabular-nums text-slate-500">
                                    {new Date(msg.date).toLocaleString()}
                                  </span>
                                  <button
                                    type="button"
                                    title="Reply to this message"
                                    aria-label="Reply to this message"
                                    onClick={() => startReplyOrForward(msg, "reply")}
                                    className="rounded-lg p-1.5 text-slate-500 hover:bg-indigo-50 hover:text-indigo-700"
                                  >
                                    <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Forward this message"
                                    aria-label="Forward this message"
                                    onClick={() => startReplyOrForward(msg, "forward")}
                                    className="rounded-lg p-1.5 text-slate-500 hover:bg-indigo-50 hover:text-indigo-700"
                                  >
                                    <Forward className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={actionBusy}
                                    title={
                                      msg.folder === ".Trash"
                                        ? "Delete this message forever"
                                        : "Delete this message"
                                    }
                                    aria-label={
                                      msg.folder === ".Trash"
                                        ? "Delete this message forever"
                                        : "Delete this message"
                                    }
                                    onClick={() =>
                                      void deleteSingleThreadMessage(msg)
                                    }
                                    className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>

                              {/* Attachments */}
                              {msg.attachments.length > 0 && (
                                <div className="flex flex-wrap gap-2 border-b border-slate-100 bg-slate-50/40 px-4 py-2.5">
                                  {msg.attachments.map((att) => (
                                    <a
                                      key={att.index}
                                      href={buildWebmailUrl({
                                        action: "attachment",
                                        folder: msg.folder,
                                        id: msg.id,
                                        index: String(att.index),
                                      })}
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100"
                                    >
                                      <Paperclip
                                        className="h-3.5 w-3.5 text-indigo-600"
                                        aria-hidden="true"
                                      />
                                      <span className="max-w-[200px] truncate">
                                        {att.filename}
                                      </span>
                                      <span className="text-slate-400">
                                        ({Math.max(1, Math.round(att.sizeBytes / 1024))} KB)
                                      </span>
                                      <Download
                                        className="h-3.5 w-3.5 text-slate-500"
                                        aria-hidden="true"
                                      />
                                    </a>
                                  ))}
                                </div>
                              )}

                              {/* Message Body */}
                              <div className="p-3">
                                {msg.htmlBody ? (
                                  <iframe
                                    title={`Email content: ${msg.subject}`}
                                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                                    srcDoc={buildEmailIframeDoc(msg.htmlBody)}
                                    className={`w-full rounded-xl border border-slate-100 bg-white ${
                                      displayThread.length > 1
                                        ? "h-[38vh]"
                                        : "h-[52vh]"
                                    }`}
                                  />
                                ) : (
                                  <pre className="min-h-[120px] whitespace-pre-wrap rounded-xl bg-slate-50/40 p-4 font-sans text-sm leading-relaxed text-slate-800">
                                    {msg.textBody || "(Empty message body)"}
                                  </pre>
                                )}
                              </div>
                            </article>
                          );
                        })}
                        <div ref={threadBottomRef} />
                      </div>

                      {/* Gmail-style Bottom Reply / Reply All / Forward Bar */}
                      {!inlineComposer && (
                        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                          <button
                            type="button"
                            onClick={() =>
                              startReplyOrForward(latestThreadMsg, "reply")
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                            Reply
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              startReplyOrForward(latestThreadMsg, "reply_all")
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <ReplyAll className="h-3.5 w-3.5" aria-hidden="true" />
                            Reply All
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              startReplyOrForward(latestThreadMsg, "forward")
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <Forward className="h-3.5 w-3.5" aria-hidden="true" />
                            Forward
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()}

                {/* Inline Reply / Forward Composer */}
                <div ref={inlineComposerAnchorRef}>
                  {inlineComposer && (
                    <WebmailComposer
                      variant="inline"
                      draft={inlineComposer}
                      canSendSmtp={canSendSmtp}
                      onSend={async (payload) => {
                        await sendOutgoingEmail(payload);
                        setInlineComposer(null);
                      }}
                      onSaveDraft={saveDraftToServer}
                      onDiscard={(draftId) =>
                        discardComposerDraft(draftId, "inline")
                      }
                      onClose={() => setInlineComposer(null)}
                      onPopOut={(current) => {
                        setInlineComposer(null);
                        setFloatingComposer({
                          ...current,
                          key: `popout-${Date.now()}`,
                        });
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Gmail-style Bottom-Right Floating Composer */}
      {floatingComposer && (
        <WebmailComposer
          variant="floating"
          draft={floatingComposer}
          canSendSmtp={canSendSmtp}
          onSend={async (payload) => {
            await sendOutgoingEmail(payload);
            setFloatingComposer(null);
          }}
          onSaveDraft={saveDraftToServer}
          onDiscard={(draftId) => discardComposerDraft(draftId, "floating")}
          onClose={() => setFloatingComposer(null)}
        />
      )}
    </div>
  );
}

export default function WebmailPage() {
  return (
    <ToastProvider position="bottom-left">
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB] text-sm text-slate-500">
            Loading WPCloud Webmail...
          </div>
        }
      >
        <WebmailContent />
      </Suspense>
    </ToastProvider>
  );
}
