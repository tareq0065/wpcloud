import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";

export interface MaildirFolderSummary {
  id: string;
  label: string;
  totalCount: number;
  unreadCount: number;
}

export interface MaildirMessageSummary {
  id: string;
  folder: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  timestamp: number;
  unread: boolean;
  flagged: boolean;
  replied: boolean;
  draft: boolean;
  hasAttachments?: boolean;
  sizeBytes: number;
}

export interface MaildirAttachment {
  index: number;
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentId?: string;
}

export interface MaildirMessageDetail extends MaildirMessageSummary {
  cc: string;
  bcc: string;
  replyTo: string;
  messageId: string;
  inReplyTo: string;
  references: string;
  textBody: string;
  htmlBody: string;
  attachments: MaildirAttachment[];
}

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface ComposeMimeParams {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text?: string;
  html?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: OutgoingAttachment[];
  includeBccHeader?: boolean;
}

function validateFolderId(folder: string): string {
  if (!folder || folder === "INBOX") return "";
  if (!/^\.[A-Za-z0-9._ -]+$/.test(folder) || folder.includes("..")) {
    throw new Error("Invalid folder identifier");
  }
  return folder;
}

function validateMailFilename(filename: string): string {
  if (
    !filename ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..")
  ) {
    throw new Error("Invalid message identifier");
  }
  return filename;
}

async function matchOwnerFromRoot(
  targetPath: string,
  maildirRoot: string
): Promise<void> {
  try {
    const stat = await fs.stat(maildirRoot);
    if (typeof stat.uid === "number" && typeof stat.gid === "number") {
      await fs.chown(targetPath, stat.uid, stat.gid);
    }
  } catch {
    // Non-root / dry-run environments cannot chown; ignore gracefully
  }
}

async function ensureMaildirFolder(
  maildirRoot: string,
  folder: string
): Promise<string> {
  const subdir = validateFolderId(folder);
  const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;
  for (const sub of ["cur", "new", "tmp"] as const) {
    const subPath = path.join(folderDir, sub);
    await fs.mkdir(subPath, { recursive: true });
    await matchOwnerFromRoot(subPath, maildirRoot);
  }
  if (subdir) {
    await matchOwnerFromRoot(folderDir, maildirRoot);
  }
  return folderDir;
}

function decodeRfc2047(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (_m, charset: string, encoding: string, text: string) => {
      try {
        let buf: Buffer;
        if (encoding.toUpperCase() === "B") {
          buf = Buffer.from(text, "base64");
        } else {
          const qp = text
            .replace(/_/g, " ")
            .replace(/=([0-9A-Fa-f]{2})/g, (_h, hex: string) =>
              String.fromCharCode(parseInt(hex, 16))
            );
          buf = Buffer.from(qp, "latin1");
        }
        const norm = charset.toLowerCase();
        if (norm.includes("iso-8859-1") || norm.includes("latin1")) {
          return buf.toString("latin1");
        }
        return buf.toString("utf8");
      } catch {
        return text;
      }
    }
  );
}

function encodeRfc2047Header(value: string): string {
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  if (/^[\x20-\x7E]*$/.test(clean)) {
    return clean;
  }
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function parseHeaders(headerRaw: string): Record<string, string> {
  const unfolded = headerRaw.replace(/\r?\n[ \t]+/g, " ");
  const headers: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = decodeRfc2047(line.slice(colon + 1).trim());
    if (!(key in headers)) {
      headers[key] = val;
    }
  }
  return headers;
}

function splitHeaderAndBody(raw: string): { headerRaw: string; bodyRaw: string } {
  const crlfIdx = raw.indexOf("\r\n\r\n");
  if (crlfIdx !== -1) {
    return {
      headerRaw: raw.slice(0, crlfIdx),
      bodyRaw: raw.slice(crlfIdx + 4),
    };
  }
  const lfIdx = raw.indexOf("\n\n");
  if (lfIdx !== -1) {
    return {
      headerRaw: raw.slice(0, lfIdx),
      bodyRaw: raw.slice(lfIdx + 2),
    };
  }
  return { headerRaw: raw, bodyRaw: "" };
}

function decodeQuotedPrintableBuffer(input: string): Buffer {
  const cleaned = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (
      cleaned[i] === "=" &&
      i + 2 < cleaned.length &&
      /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))
    ) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeBodyBytes(bodyRaw: string, transferEncoding: string): Buffer {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === "base64") {
    return Buffer.from(bodyRaw.replace(/\s+/g, ""), "base64");
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintableBuffer(bodyRaw);
  }
  return Buffer.from(bodyRaw, "latin1");
}

function decodeTextBuffer(buf: Buffer, contentType: string): string {
  const charsetMatch = contentType.match(/charset=["']?([^"';\s]+)/i);
  const charset = (charsetMatch?.[1] || "utf-8").toLowerCase();
  if (
    charset.includes("iso-8859-1") ||
    charset.includes("latin1") ||
    charset.includes("windows-1252")
  ) {
    return buf.toString("latin1");
  }
  return buf.toString("utf8");
}

/**
 * Strips scripts, iframes, objects, and inline event handlers before rendering in a sandboxed iframe.
 */
export function sanitizeEmailHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, "")
    .replace(/<(?:object|embed|applet|meta|base)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

export function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface ExtractedMimeData {
  textBody: string;
  htmlBody: string;
  attachments: {
    filename: string;
    contentType: string;
    contentId?: string;
    data: Buffer;
  }[];
}

function extractMimeParts(rawPart: string): ExtractedMimeData {
  const { headerRaw, bodyRaw } = splitHeaderAndBody(rawPart);
  const headers = parseHeaders(headerRaw);
  const contentType = headers["content-type"] || "text/plain; charset=utf-8";
  const transferEncoding = headers["content-transfer-encoding"] || "7bit";
  const disposition = headers["content-disposition"] || "";
  const rawContentId = (headers["content-id"] || "").trim().replace(/^<|>$/g, "");

  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (boundaryMatch && contentType.toLowerCase().includes("multipart/")) {
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const marker = `--${boundary}`;
    const sections = bodyRaw.split(marker);
    const result: ExtractedMimeData = {
      textBody: "",
      htmlBody: "",
      attachments: [],
    };
    for (const sec of sections) {
      const trimmed = sec.trimStart();
      if (!trimmed || trimmed.startsWith("--")) continue;
      const sub = extractMimeParts(trimmed);
      if (sub.textBody && !result.textBody) result.textBody = sub.textBody;
      if (sub.htmlBody && !result.htmlBody) result.htmlBody = sub.htmlBody;
      result.attachments.push(...sub.attachments);
    }
    return result;
  }

  const mimeBase = contentType.split(";")[0].trim().toLowerCase();
  const dispFilenameMatch =
    disposition.match(/filename\*?=(?:utf-8''|"?)([^";\r\n]+)/i) ||
    contentType.match(/name="?([^";\r\n]+)/i);
  const filename = dispFilenameMatch
    ? decodeRfc2047(dispFilenameMatch[1].replace(/"$/g, ""))
    : "";
  const isAttachment =
    disposition.toLowerCase().includes("attachment") ||
    (filename.length > 0 && mimeBase !== "text/plain" && mimeBase !== "text/html") ||
    (rawContentId.length > 0 && mimeBase.startsWith("image/"));

  const bytes = decodeBodyBytes(bodyRaw, transferEncoding);

  if (isAttachment) {
    return {
      textBody: "",
      htmlBody: "",
      attachments: [
        {
          filename:
            filename || `attachment-${crypto.randomBytes(2).toString("hex")}`,
          contentType: mimeBase || "application/octet-stream",
          ...(rawContentId ? { contentId: rawContentId } : {}),
          data: bytes,
        },
      ],
    };
  }

  if (mimeBase === "text/html") {
    return {
      textBody: "",
      htmlBody: decodeTextBuffer(bytes, contentType),
      attachments: [],
    };
  }

  if (mimeBase === "text/plain" || mimeBase === "") {
    return {
      textBody: decodeTextBuffer(bytes, contentType),
      htmlBody: "",
      attachments: [],
    };
  }

  return {
    textBody: "",
    htmlBody: "",
    attachments: [],
  };
}

function inlineCidImages(
  html: string,
  attachments: ExtractedMimeData["attachments"]
): string {
  if (!html || attachments.length === 0) return html;
  const cidMap = new Map<string, { contentType: string; data: Buffer }>();
  for (const att of attachments) {
    if (
      att.contentId &&
      /^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(att.contentType) &&
      att.data.length <= 2 * 1024 * 1024
    ) {
      cidMap.set(att.contentId.toLowerCase(), {
        contentType: att.contentType,
        data: att.data,
      });
    }
  }
  if (cidMap.size === 0) return html;
  return html.replace(
    /src=(["'])cid:([^"']+)\1/gi,
    (match, quote: string, cid: string) => {
      const found = cidMap.get(cid.trim().toLowerCase());
      if (!found) return match;
      return `src=${quote}data:${found.contentType};base64,${found.data.toString("base64")}${quote}`;
    }
  );
}

function parseMaildirFlags(
  filename: string,
  isNewDir: boolean
): {
  unread: boolean;
  flagged: boolean;
  replied: boolean;
  draft: boolean;
} {
  if (isNewDir) {
    return { unread: true, flagged: false, replied: false, draft: false };
  }
  const flagIdx = filename.lastIndexOf(":2,");
  const flagStr = flagIdx !== -1 ? filename.slice(flagIdx + 3) : "";
  return {
    unread: !flagStr.includes("S"),
    flagged: flagStr.includes("F"),
    replied: flagStr.includes("R"),
    draft: flagStr.includes("D"),
  };
}

function buildMaildirFilenameWithFlags(
  filename: string,
  flags: { seen?: boolean; flagged?: boolean; replied?: boolean; draft?: boolean }
): string {
  const flagIdx = filename.lastIndexOf(":2,");
  const base = flagIdx !== -1 ? filename.slice(0, flagIdx) : filename;
  const existing = flagIdx !== -1 ? filename.slice(flagIdx + 3) : "";
  const flagSet = new Set(existing.split("").filter(Boolean));

  const applyFlag = (ch: string, val?: boolean) => {
    if (val === true) flagSet.add(ch);
    else if (val === false) flagSet.delete(ch);
  };

  applyFlag("D", flags.draft);
  applyFlag("F", flags.flagged);
  applyFlag("R", flags.replied);
  applyFlag("S", flags.seen);

  const sorted = Array.from(flagSet).sort().join("");
  return `${base}:2,${sorted}`;
}

async function locateMaildirMessageFile(
  maildirRoot: string,
  folder: string,
  filename: string
): Promise<{
  folderDir: string;
  filePath: string;
  isNewDir: boolean;
  safeName: string;
}> {
  const subdir = validateFolderId(folder);
  const safeName = validateMailFilename(filename);
  const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;

  const curPath = path.join(folderDir, "cur", safeName);
  try {
    await fs.access(curPath);
    return { folderDir, filePath: curPath, isNewDir: false, safeName };
  } catch {
    const newPath = path.join(folderDir, "new", safeName);
    await fs.access(newPath);
    return { folderDir, filePath: newPath, isNewDir: true, safeName };
  }
}

async function listFolderEntries(
  folderDir: string
): Promise<{ filePath: string; filename: string; isNewDir: boolean }[]> {
  const entries: { filePath: string; filename: string; isNewDir: boolean }[] = [];
  for (const sub of ["cur", "new"] as const) {
    const dir = path.join(folderDir, sub);
    try {
      const names = await fs.readdir(dir);
      for (const name of names) {
        if (name.startsWith(".")) continue;
        entries.push({
          filePath: path.join(dir, name),
          filename: name,
          isNewDir: sub === "new",
        });
      }
    } catch {
      // ignore missing cur/new
    }
  }
  return entries;
}

export async function listMaildirFolders(
  maildirRoot: string
): Promise<MaildirFolderSummary[]> {
  const folders: MaildirFolderSummary[] = [];

  const inboxEntries = await listFolderEntries(maildirRoot);
  folders.push({
    id: "INBOX",
    label: "INBOX",
    totalCount: inboxEntries.length,
    unreadCount: inboxEntries.filter(
      (e) => parseMaildirFlags(e.filename, e.isNewDir).unread
    ).length,
  });

  try {
    const dirItems = await fs.readdir(maildirRoot, { withFileTypes: true });
    const subdirs = dirItems
      .filter(
        (d) =>
          d.isDirectory() &&
          d.name.startsWith(".") &&
          d.name !== "." &&
          d.name !== ".."
      )
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const sub of subdirs) {
      const entries = await listFolderEntries(path.join(maildirRoot, sub));
      folders.push({
        id: sub,
        label: sub.slice(1).replace(/\./g, " / "),
        totalCount: entries.length,
        unreadCount: entries.filter(
          (e) => parseMaildirFlags(e.filename, e.isNewDir).unread
        ).length,
      });
    }
  } catch {
    // Maildir not created yet
  }

  return folders;
}

function parseRfc2822Timestamp(raw?: string): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  if (!cleaned) return null;
  const parsed = Date.parse(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseReceivedHeaderTimestamp(receivedHeader?: string): number | null {
  if (!receivedHeader) return null;
  const semiIdx = receivedHeader.lastIndexOf(";");
  if (semiIdx === -1) return null;
  return parseRfc2822Timestamp(receivedHeader.slice(semiIdx + 1));
}

function resolveMessageTimestamp(
  headers: Record<string, string>,
  statMtimeMs: number,
  folderId: string
): number {
  const maxSaneTs = Date.now() + 24 * 60 * 60 * 1000;
  const clamp = (ts: number | null): number | null => {
    if (ts === null) return null;
    return ts > maxSaneTs ? statMtimeMs : ts;
  };

  const isOutgoingFolder = folderId === ".Sent" || folderId === ".Drafts";
  if (!isOutgoingFolder) {
    const receivedTs = clamp(parseReceivedHeaderTimestamp(headers["received"]));
    if (receivedTs !== null) return receivedTs;
  }

  const dateTs = clamp(parseRfc2822Timestamp(headers["date"]));
  if (dateTs !== null) return dateTs;

  return statMtimeMs;
}

async function summarizeMaildirEntry(
  entry: { filePath: string; filename: string; isNewDir: boolean },
  folderId: string
): Promise<MaildirMessageSummary | null> {
  try {
    const stat = await fs.stat(entry.filePath);
    const fh = await fs.open(entry.filePath, "r");
    const buf = Buffer.alloc(Math.min(stat.size, 32768));
    await fh.read(buf, 0, buf.length, 0);
    await fh.close();

    const headerChunk = buf.toString("utf8");
    const { headerRaw } = splitHeaderAndBody(headerChunk);
    const headers = parseHeaders(headerRaw);
    const timestamp = resolveMessageTimestamp(headers, stat.mtimeMs, folderId || "INBOX");
    const flags = parseMaildirFlags(entry.filename, entry.isNewDir);
    const contentType = (headers["content-type"] || "").toLowerCase();
    const hasAttachments =
      contentType.includes("multipart/mixed") ||
      /content-disposition:\s*attachment/i.test(headerChunk);

    return {
      id: entry.filename,
      folder: folderId || "INBOX",
      from: headers["from"] || "(Unknown sender)",
      to: headers["to"] || "",
      subject: headers["subject"] || "(No subject)",
      date: new Date(timestamp).toISOString(),
      timestamp,
      unread: flags.unread,
      flagged: flags.flagged,
      replied: flags.replied,
      draft: flags.draft || folderId === ".Drafts",
      hasAttachments,
      sizeBytes: stat.size,
    };
  } catch {
    return null;
  }
}

export async function listMaildirMessages(
  maildirRoot: string,
  folder: string,
  options?: {
    limit?: number;
    offset?: number;
    query?: string;
    unreadOnly?: boolean;
  }
): Promise<{
  total: number;
  messages: MaildirMessageSummary[];
  hasMore: boolean;
  nextOffset: number;
}> {
  const summaries: MaildirMessageSummary[] = [];
  const q = (options?.query || "").trim().toLowerCase();
  const unreadOnly = Boolean(options?.unreadOnly);

  if (folder === "__STARRED__") {
    const allFolders = await listMaildirFolders(maildirRoot);
    for (const f of allFolders) {
      if (f.id === ".Trash" || f.id === ".Junk") continue;
      const subdir = validateFolderId(f.id);
      const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;
      const entries = await listFolderEntries(folderDir);
      for (const entry of entries) {
        if (!parseMaildirFlags(entry.filename, entry.isNewDir).flagged) continue;
        const summary = await summarizeMaildirEntry(entry, f.id);
        if (!summary) continue;
        if (unreadOnly && !summary.unread) continue;
        if (q) {
          const hay = `${summary.from} ${summary.to} ${summary.subject}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        summaries.push(summary);
      }
    }
  } else {
    const subdir = validateFolderId(folder);
    const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;
    const entries = await listFolderEntries(folderDir);

    for (const entry of entries) {
      const summary = await summarizeMaildirEntry(entry, folder || "INBOX");
      if (!summary) continue;
      if (unreadOnly && !summary.unread) continue;
      if (q) {
        const hay = `${summary.from} ${summary.to} ${summary.subject}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      summaries.push(summary);
    }
  }

  // Strictly received descending order (newest first), with deterministic tie-breaker
  summaries.sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    return b.id.localeCompare(a.id);
  });
  const offset = Math.max(0, options?.offset ?? 0);
  const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
  const page = summaries.slice(offset, offset + limit);
  const nextOffset = offset + page.length;

  return {
    total: summaries.length,
    messages: page,
    hasMore: nextOffset < summaries.length,
    nextOffset,
  };
}

export async function countStarredMaildirMessages(
  maildirRoot: string
): Promise<number> {
  const allFolders = await listMaildirFolders(maildirRoot);
  let count = 0;
  for (const f of allFolders) {
    if (f.id === ".Trash" || f.id === ".Junk") continue;
    const subdir = validateFolderId(f.id);
    const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;
    const entries = await listFolderEntries(folderDir);
    for (const e of entries) {
      if (parseMaildirFlags(e.filename, e.isNewDir).flagged) count++;
    }
  }
  return count;
}

export async function updateMaildirFlags(
  maildirRoot: string,
  folder: string,
  filename: string,
  flags: { seen?: boolean; flagged?: boolean; replied?: boolean; draft?: boolean }
): Promise<{ id: string; unread: boolean; flagged: boolean; replied: boolean; draft: boolean }> {
  const located = await locateMaildirMessageFile(maildirRoot, folder, filename);
  const curDir = path.join(located.folderDir, "cur");
  await fs.mkdir(curDir, { recursive: true });

  const newFilename = buildMaildirFilenameWithFlags(located.safeName, flags);
  const destPath = path.join(curDir, newFilename);

  if (located.filePath !== destPath) {
    await fs.rename(located.filePath, destPath);
    await matchOwnerFromRoot(destPath, maildirRoot);
  }

  const parsed = parseMaildirFlags(newFilename, false);
  return {
    id: newFilename,
    unread: parsed.unread,
    flagged: parsed.flagged,
    replied: parsed.replied,
    draft: parsed.draft,
  };
}

export async function moveMaildirMessage(
  maildirRoot: string,
  fromFolder: string,
  filename: string,
  toFolder: string
): Promise<{ id: string; folder: string }> {
  const located = await locateMaildirMessageFile(maildirRoot, fromFolder, filename);
  const targetDir = await ensureMaildirFolder(maildirRoot, toFolder);
  const destCur = path.join(targetDir, "cur");
  const normalizedName = located.isNewDir
    ? buildMaildirFilenameWithFlags(located.safeName, {})
    : located.safeName;

  let destName = normalizedName;
  let destPath = path.join(destCur, destName);
  if (located.filePath === destPath) {
    return { id: destName, folder: toFolder || "INBOX" };
  }

  try {
    await fs.access(destPath);
    const flagIdx = normalizedName.lastIndexOf(":2,");
    const suffix = flagIdx !== -1 ? normalizedName.slice(flagIdx) : ":2,";
    const base = flagIdx !== -1 ? normalizedName.slice(0, flagIdx) : normalizedName;
    destName = `${base}.${crypto.randomBytes(2).toString("hex")}${suffix}`;
    destPath = path.join(destCur, destName);
  } catch {
    // destination free
  }

  await fs.rename(located.filePath, destPath);
  await matchOwnerFromRoot(destPath, maildirRoot);
  return { id: destName, folder: toFolder || "INBOX" };
}

export async function deleteMaildirMessage(
  maildirRoot: string,
  folder: string,
  filename: string,
  permanent = false
): Promise<{ deletedPermanently: boolean; movedToFolder?: string; id?: string }> {
  const isTrash = folder === ".Trash";
  if (permanent || isTrash) {
    const located = await locateMaildirMessageFile(maildirRoot, folder, filename);
    await fs.rm(located.filePath, { force: true });
    return { deletedPermanently: true };
  }
  const moved = await moveMaildirMessage(maildirRoot, folder, filename, ".Trash");
  return { deletedPermanently: false, movedToFolder: moved.folder, id: moved.id };
}

export async function emptyMaildirFolder(
  maildirRoot: string,
  folder: string
): Promise<{ removedCount: number }> {
  if (folder !== ".Trash" && folder !== ".Junk") {
    throw new Error("Only Trash and Junk folders can be emptied in bulk.");
  }
  const subdir = validateFolderId(folder);
  const folderDir = path.join(maildirRoot, subdir);
  const entries = await listFolderEntries(folderDir);
  let removedCount = 0;
  for (const e of entries) {
    await fs.rm(e.filePath, { force: true });
    removedCount++;
  }
  return { removedCount };
}

export async function readMaildirMessage(
  maildirRoot: string,
  folder: string,
  filename: string,
  options?: { markRead?: boolean }
): Promise<{
  detail: MaildirMessageDetail;
  attachmentPayloads: { filename: string; contentType: string; data: Buffer }[];
}> {
  let located = await locateMaildirMessageFile(maildirRoot, folder, filename);
  let flags = parseMaildirFlags(located.safeName, located.isNewDir);

  if (options?.markRead && flags.unread) {
    const updated = await updateMaildirFlags(maildirRoot, folder, located.safeName, {
      seen: true,
    });
    located = await locateMaildirMessageFile(maildirRoot, folder, updated.id);
    flags = parseMaildirFlags(located.safeName, located.isNewDir);
  }

  const stat = await fs.stat(located.filePath);
  const raw = await fs.readFile(located.filePath, "utf8");
  const { headerRaw } = splitHeaderAndBody(raw);
  const headers = parseHeaders(headerRaw);
  const extracted = extractMimeParts(raw);

  const timestamp = resolveMessageTimestamp(headers, stat.mtimeMs, folder || "INBOX");
  const sanitizedHtml = extracted.htmlBody
    ? inlineCidImages(sanitizeEmailHtml(extracted.htmlBody), extracted.attachments)
    : "";

  return {
    detail: {
      id: located.safeName,
      folder: folder || "INBOX",
      from: headers["from"] || "(Unknown sender)",
      to: headers["to"] || "",
      cc: headers["cc"] || "",
      bcc: headers["bcc"] || "",
      replyTo: headers["reply-to"] || "",
      messageId: headers["message-id"] || "",
      inReplyTo: headers["in-reply-to"] || "",
      references: headers["references"] || "",
      subject: headers["subject"] || "(No subject)",
      date: new Date(timestamp).toISOString(),
      timestamp,
      unread: flags.unread,
      flagged: flags.flagged,
      replied: flags.replied,
      draft: flags.draft || folder === ".Drafts",
      hasAttachments: extracted.attachments.length > 0,
      sizeBytes: stat.size,
      textBody: extracted.textBody,
      htmlBody: sanitizedHtml,
      attachments: extracted.attachments.map((att, index) => ({
        index,
        filename: att.filename,
        contentType: att.contentType,
        sizeBytes: att.data.length,
        ...(att.contentId ? { contentId: att.contentId } : {}),
      })),
    },
    attachmentPayloads: extracted.attachments,
  };
}

function extractMessageIdTokens(raw?: string): string[] {
  if (!raw) return [];
  const matches = raw.match(/<[^<>\s]+>/g);
  if (!matches) return [];
  return Array.from(new Set(matches.map((m) => m.trim().toLowerCase())));
}

function normalizeThreadSubject(subject?: string): string {
  if (!subject) return "";
  let s = subject.trim().toLowerCase();
  while (/^(?:re|fwd?|aw|sv)\s*(?:\[\d+\])?:\s*/i.test(s)) {
    s = s.replace(/^(?:re|fwd?|aw|sv)\s*(?:\[\d+\])?:\s*/i, "").trim();
  }
  s = s.replace(/\s+/g, " ");
  if (!s || s === "(no subject)") return "";
  return s;
}

/**
 * Loads a Gmail-style conversation thread for the given message, pulling related
 * replies across INBOX, .Sent, .Archive, and the message's own folder.
 * Returns messages sorted chronologically (oldest -> newest).
 */
export async function readMaildirThread(
  maildirRoot: string,
  folder: string,
  filename: string,
  options?: { markRead?: boolean; selfEmail?: string }
): Promise<{
  anchor: MaildirMessageDetail;
  messages: MaildirMessageDetail[];
}> {
  const { detail: anchor } = await readMaildirMessage(
    maildirRoot,
    folder,
    filename,
    { markRead: options?.markRead }
  );

  const anchorFolder = folder || "INBOX";
  const selfLower = (options?.selfEmail || "").trim().toLowerCase();

  // Folders to search for conversation siblings
  const candidateFolders = Array.from(
    new Set(
      anchorFolder === ".Trash" || anchorFolder === ".Junk" || anchorFolder === ".Drafts"
        ? [anchorFolder]
        : [anchorFolder, "INBOX", ".Sent", ".Archive"]
    )
  );

  type HeaderMeta = {
    folder: string;
    id: string;
    msgIds: string[];
    normSubject: string;
    participants: string[];
    timestamp: number;
  };

  const scanned: HeaderMeta[] = [];
  for (const candFolder of candidateFolders) {
    let entries: { filePath: string; filename: string; isNewDir: boolean }[];
    try {
      const subdir = validateFolderId(candFolder);
      const folderDir = subdir ? path.join(maildirRoot, subdir) : maildirRoot;
      entries = await listFolderEntries(folderDir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      try {
        const stat = await fs.stat(entry.filePath);
        const fh = await fs.open(entry.filePath, "r");
        const buf = Buffer.alloc(Math.min(stat.size, 32768));
        await fh.read(buf, 0, buf.length, 0);
        await fh.close();
        const { headerRaw } = splitHeaderAndBody(buf.toString("utf8"));
        const headers = parseHeaders(headerRaw);
        const msgIds = Array.from(
          new Set([
            ...extractMessageIdTokens(headers["message-id"]),
            ...extractMessageIdTokens(headers["in-reply-to"]),
            ...extractMessageIdTokens(headers["references"]),
          ])
        );
        const participants = Array.from(
          new Set([
            ...extractEmailAddresses(headers["from"]),
            ...extractEmailAddresses(headers["to"]),
            ...extractEmailAddresses(headers["cc"]),
          ])
        );
        scanned.push({
          folder: candFolder,
          id: entry.filename,
          msgIds,
          normSubject: normalizeThreadSubject(headers["subject"]),
          participants,
          timestamp: resolveMessageTimestamp(headers, stat.mtimeMs, candFolder),
        });
      } catch {
        // skip unreadable entry
      }
    }
  }

  // Build transitive closure of Message-IDs connected to the anchor
  const threadIdSet = new Set<string>([
    ...extractMessageIdTokens(anchor.messageId),
    ...extractMessageIdTokens(anchor.inReplyTo),
    ...extractMessageIdTokens(anchor.references),
  ]);

  let grew = true;
  for (let pass = 0; pass < 4 && grew; pass++) {
    grew = false;
    for (const item of scanned) {
      if (item.msgIds.some((tok) => threadIdSet.has(tok))) {
        for (const tok of item.msgIds) {
          if (!threadIdSet.has(tok)) {
            threadIdSet.add(tok);
            grew = true;
          }
        }
      }
    }
  }

  const anchorNormSubj = normalizeThreadSubject(anchor.subject);
  const anchorCounterparts = new Set(
    [
      ...extractEmailAddresses(anchor.from),
      ...extractEmailAddresses(anchor.to),
      ...extractEmailAddresses(anchor.cc),
    ].filter((addr) => addr && addr !== selfLower)
  );

  const matched: HeaderMeta[] = [];
  for (const item of scanned) {
    if (item.folder === anchorFolder && item.id === anchor.id) continue;
    const idOverlap = item.msgIds.some((tok) => threadIdSet.has(tok));
    const subjectOverlap =
      !idOverlap &&
      anchorNormSubj.length >= 3 &&
      item.normSubject === anchorNormSubj &&
      (anchorCounterparts.size === 0 ||
        item.participants.some((p) => anchorCounterparts.has(p)));

    if (idOverlap || subjectOverlap) {
      matched.push(item);
    }
  }

  // Cap thread size to 50 most recent siblings to keep responses fast
  matched.sort((a, b) => a.timestamp - b.timestamp);
  const limited = matched.slice(-49);

  const threadMessages: MaildirMessageDetail[] = [anchor];
  const seenKeys = new Set<string>([`${anchor.folder}:${anchor.id}`]);
  const seenMessageIds = new Set<string>(
    extractMessageIdTokens(anchor.messageId)
  );

  for (const item of limited) {
    const key = `${item.folder}:${item.id}`;
    if (seenKeys.has(key)) continue;
    try {
      const { detail } = await readMaildirMessage(
        maildirRoot,
        item.folder,
        item.id,
        { markRead: false }
      );
      const mid = extractMessageIdTokens(detail.messageId)[0];
      if (mid && seenMessageIds.has(mid)) continue;
      seenKeys.add(key);
      if (mid) seenMessageIds.add(mid);
      threadMessages.push(detail);
    } catch {
      // skip vanished file
    }
  }

  // Gmail order: chronological ascending (oldest message at top, latest reply at bottom)
  threadMessages.sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.id.localeCompare(b.id);
  });

  return { anchor, messages: threadMessages };
}

function wrapBase64Lines(buf: Buffer): string {
  const b64 = buf.toString("base64");
  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    chunks.push(b64.slice(i, i + 76));
  }
  return chunks.join("\r\n");
}

export function extractEmailAddresses(headerVal?: string): string[] {
  if (!headerVal) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  for (const part of headerVal.split(/[;,]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const angleMatch = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
    const candidate = (angleMatch ? angleMatch[1] : trimmed)
      .replace(/["'<>]/g, "")
      .trim()
      .toLowerCase();
    if (
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate);
      results.push(candidate);
    }
  }
  return results;
}

export function buildRfc822Message(params: ComposeMimeParams): {
  rawMessage: string;
  messageId: string;
  recipients: string[];
} {
  const cleanFrom = params.from.replace(/[\r\n]/g, "").trim();
  const cleanTo = (params.to || "").replace(/[\r\n]/g, "").trim();
  const cleanCc = (params.cc || "").replace(/[\r\n]/g, "").trim();
  const cleanBcc = (params.bcc || "").replace(/[\r\n]/g, "").trim();
  const cleanSubject = (params.subject || "").replace(/[\r\n]+/g, " ").trim();
  const domain = cleanFrom.split("@")[1] || "localhost";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const nowStr = new Date().toUTCString();

  const htmlClean = params.html ? sanitizeEmailHtml(params.html) : "";
  const plainText =
    params.text && params.text.trim().length > 0
      ? params.text
      : htmlClean
        ? stripHtmlToPlainText(htmlClean)
        : "";
  const attachments = params.attachments || [];

  const headerLines = [
    `From: ${cleanFrom}`,
    ...(cleanTo ? [`To: ${cleanTo}`] : []),
    ...(cleanCc ? [`Cc: ${cleanCc}`] : []),
    ...(params.includeBccHeader && cleanBcc ? [`Bcc: ${cleanBcc}`] : []),
    `Subject: ${encodeRfc2047Header(cleanSubject)}`,
    `Date: ${nowStr}`,
    `Message-ID: ${messageId}`,
    ...(params.inReplyTo
      ? [`In-Reply-To: ${params.inReplyTo.replace(/[\r\n]/g, "").trim()}`]
      : []),
    ...(params.references
      ? [`References: ${params.references.replace(/[\r\n]/g, " ").trim()}`]
      : []),
    `MIME-Version: 1.0`,
  ];

  const recipients = Array.from(
    new Set([
      ...extractEmailAddresses(cleanTo),
      ...extractEmailAddresses(cleanCc),
      ...extractEmailAddresses(cleanBcc),
    ])
  );

  const buildAltBody = (): { contentTypeHeader: string; body: string } => {
    if (!htmlClean) {
      return {
        contentTypeHeader:
          "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64",
        body: wrapBase64Lines(Buffer.from(plainText, "utf8")),
      };
    }
    const altBoundary = `----=_WPCloudAlt_${crypto.randomBytes(8).toString("hex")}`;
    const body = [
      `--${altBoundary}`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrapBase64Lines(Buffer.from(plainText, "utf8")),
      `--${altBoundary}`,
      `Content-Type: text/html; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrapBase64Lines(Buffer.from(htmlClean, "utf8")),
      `--${altBoundary}--`,
      ``,
    ].join("\r\n");
    return {
      contentTypeHeader: `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      body,
    };
  };

  const alt = buildAltBody();

  if (attachments.length === 0) {
    const rawMessage = [...headerLines, alt.contentTypeHeader, ``, alt.body, ``].join(
      "\r\n"
    );
    return { rawMessage, messageId, recipients };
  }

  const mixedBoundary = `----=_WPCloudMix_${crypto.randomBytes(8).toString("hex")}`;
  const mixedParts = [
    `--${mixedBoundary}`,
    alt.contentTypeHeader,
    ``,
    alt.body,
  ];

  for (const att of attachments) {
    const safeName = att.filename.replace(/["\\\r\n]/g, "_") || "attachment";
    const safeMime = (att.contentType || "application/octet-stream").replace(
      /[\r\n;]/g,
      ""
    );
    mixedParts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeMime}; name="${safeName}"`,
      `Content-Disposition: attachment; filename="${safeName}"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrapBase64Lines(att.data)
    );
  }
  mixedParts.push(`--${mixedBoundary}--`, ``);

  const rawMessage = [
    ...headerLines,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    ``,
    ...mixedParts,
  ].join("\r\n");

  return { rawMessage, messageId, recipients };
}

export async function appendSentToMaildir(
  maildirRoot: string,
  rawRfc822: string
): Promise<string> {
  const sentDir = await ensureMaildirFolder(maildirRoot, ".Sent");
  const sentCur = path.join(sentDir, "cur");
  const filename = `${Math.floor(Date.now() / 1000)}.${crypto.randomBytes(4).toString("hex")}.wpcloud:2,S`;
  const target = path.join(sentCur, filename);
  await fs.writeFile(target, rawRfc822, "utf8");
  await matchOwnerFromRoot(target, maildirRoot);
  return filename;
}

export async function saveMaildirDraft(
  maildirRoot: string,
  params: ComposeMimeParams & { existingDraftId?: string }
): Promise<{ draftId: string }> {
  const draftsDir = await ensureMaildirFolder(maildirRoot, ".Drafts");
  const draftsCur = path.join(draftsDir, "cur");

  if (params.existingDraftId) {
    try {
      const old = await locateMaildirMessageFile(
        maildirRoot,
        ".Drafts",
        params.existingDraftId
      );
      await fs.rm(old.filePath, { force: true });
    } catch {
      // Previous draft already deleted or moved; write fresh draft
    }
  }

  const { rawMessage } = buildRfc822Message({
    ...params,
    includeBccHeader: true,
  });

  const filename = `${Math.floor(Date.now() / 1000)}.${crypto.randomBytes(4).toString("hex")}.wpcloud:2,DS`;
  const target = path.join(draftsCur, filename);
  await fs.writeFile(target, rawMessage, "utf8");
  await matchOwnerFromRoot(target, maildirRoot);
  return { draftId: filename };
}

/**
 * Lightweight RFC 5321 SMTP client over Node net/tls (STARTTLS + SSL + AUTH PLAIN/LOGIN).
 * Supports plain text + HTML multipart/alternative, Cc/Bcc, threading headers, and file attachments.
 */
export async function sendSmtpMessage(params: {
  host: string;
  port: number;
  secure?: boolean;
  username?: string;
  password?: string;
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text?: string;
  html?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: OutgoingAttachment[];
}): Promise<{ rawMessage: string; messageId: string }> {
  const cleanFrom = params.from.replace(/[\r\n]/g, "").trim();
  const domain = cleanFrom.split("@")[1] || "localhost";

  const { rawMessage, messageId, recipients } = buildRfc822Message({
    from: cleanFrom,
    to: params.to,
    cc: params.cc,
    bcc: params.bcc,
    subject: params.subject,
    text: params.text,
    html: params.html,
    inReplyTo: params.inReplyTo,
    references: params.references,
    attachments: params.attachments,
    includeBccHeader: false,
  });

  if (recipients.length === 0) {
    throw new Error("At least one valid recipient email address is required.");
  }

  const isLoopback =
    params.host === "127.0.0.1" ||
    params.host === "localhost" ||
    params.host === "::1";
  const isIpHost = net.isIP(params.host) !== 0;
  const useImplicitTls = params.secure ?? params.port === 465;

  let socket: net.Socket | tls.TLSSocket = await new Promise((resolve, reject) => {
    const s = useImplicitTls
      ? tls.connect(
          {
            host: params.host,
            port: params.port,
            ...(isIpHost ? {} : { servername: params.host }),
            rejectUnauthorized: !isLoopback,
          },
          () => resolve(s)
        )
      : net.connect({ host: params.host, port: params.port }, () => resolve(s));
    s.setTimeout(25_000);
    s.on("error", reject);
    s.on("timeout", () => {
      s.destroy(new Error(`SMTP connection timed out (${params.host}:${params.port})`));
    });
  });

  let buf = "";
  const parseBufferedResp = (): { code: number; text: string } | null => {
    const lines = buf.split("\r\n");
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i];
      if (/^\d{3} /.test(line)) {
        const consumed = lines.slice(0, i + 1).join("\r\n") + "\r\n";
        buf = buf.slice(consumed.length);
        return {
          code: Number(line.slice(0, 3)),
          text: lines.slice(0, i + 1).join("\n"),
        };
      }
    }
    return null;
  };

  const readResp = (): Promise<{ code: number; text: string }> => {
    const immediate = parseBufferedResp();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const parsed = parseBufferedResp();
        if (parsed) {
          cleanup();
          resolve(parsed);
        }
      };
      const onErr = (err: Error) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        reject(new Error("SMTP server closed connection unexpectedly."));
      };
      const onTimeout = () => {
        cleanup();
        reject(new Error("SMTP response timed out."));
      };
      const cleanup = () => {
        socket.off("data", onData);
        socket.off("error", onErr);
        socket.off("close", onClose);
        socket.off("timeout", onTimeout);
      };
      socket.on("data", onData);
      socket.on("error", onErr);
      socket.on("close", onClose);
      socket.on("timeout", onTimeout);
    });
  };

  const sendCmd = async (cmd: string, expectedCodes: number[]) => {
    socket.write(`${cmd}\r\n`);
    const r = await readResp();
    if (!expectedCodes.includes(r.code)) {
      throw new Error(`SMTP error (${r.code}): ${r.text}`);
    }
    return r;
  };

  try {
    const greeting = await readResp();
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting (${greeting.code}): ${greeting.text}`);
    }

    let ehlo = await sendCmd(`EHLO ${domain}`, [250]);

    // Use STARTTLS for remote relays; skip unnecessary STARTTLS over trusted loopback (127.0.0.1:25)
    if (!useImplicitTls && !isLoopback && ehlo.text.toUpperCase().includes("STARTTLS")) {
      await sendCmd("STARTTLS", [220]);
      socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const tlsSock = tls.connect(
          {
            socket,
            ...(isIpHost ? {} : { servername: params.host }),
            rejectUnauthorized: true,
          },
          () => resolve(tlsSock)
        );
        tlsSock.setTimeout(25_000);
        tlsSock.on("error", reject);
      });
      buf = "";
      ehlo = await sendCmd(`EHLO ${domain}`, [250]);
    }

    if (params.username && params.password) {
      const upperEhlo = ehlo.text.toUpperCase();
      if (upperEhlo.includes("LOGIN") && !upperEhlo.includes("PLAIN")) {
        await sendCmd("AUTH LOGIN", [334]);
        await sendCmd(Buffer.from(params.username, "utf8").toString("base64"), [334]);
        await sendCmd(Buffer.from(params.password, "utf8").toString("base64"), [235]);
      } else {
        const authPlain = Buffer.from(
          `\0${params.username}\0${params.password}`,
          "utf8"
        ).toString("base64");
        await sendCmd(`AUTH PLAIN ${authPlain}`, [235]);
      }
    }

    await sendCmd(`MAIL FROM:<${cleanFrom}>`, [250]);
    for (const rcpt of recipients) {
      await sendCmd(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await sendCmd("DATA", [354]);
    const normalizedCrlf = rawMessage.replace(/\r?\n/g, "\r\n");
    const dotStuffed = normalizedCrlf.replace(/^\./gm, "..");
    socket.write(`${dotStuffed}\r\n.\r\n`);
    const dataResp = await readResp();
    if (dataResp.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataResp.code}): ${dataResp.text}`);
    }
    await sendCmd("QUIT", [221]);
    return { rawMessage, messageId };
  } finally {
    socket.destroy();
  }
}
