import { NextRequest, NextResponse } from "next/server";
import { DomainSchema } from "@wpcloud/shared";
import {
  appendSentToMaildir,
  countStarredMaildirMessages,
  deleteMaildirMessage,
  emptyMaildirFolder,
  listMaildirFolders,
  listMaildirMessages,
  moveMaildirMessage,
  readMaildirMessage,
  readMaildirThread,
  saveMaildirDraft,
  sendSmtpMessage,
  updateMaildirFlags,
  type OutgoingAttachment,
} from "@wpcloud/agent/maildir-reader";
import {
  createWebmailToken,
  verifyWebmailToken,
  WEBMAIL_COOKIE_NAME,
  type WebmailSessionPayload,
} from "@/lib/auth";
import {
  errorJsonResponse,
  getClientIpKey,
  isRequestHttps,
} from "@/lib/request-actor";
import { getAgentEngine, getDb, getLiveMailServerState } from "@/lib/store";

const MAX_FAILED_ATTEMPTS = 15;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB per outgoing message
const failedWebmailAttempts = new Map<
  string,
  { count: number; resetAt: number }
>();

function resolveBoundWebmailDomain(req: NextRequest): {
  boundDomain: string | null;
  surfaceForbidden: boolean;
} {
  const surfaceHeader = (req.headers.get("x-wpcloud-surface") || "")
    .trim()
    .toLowerCase();
  if (surfaceHeader && surfaceHeader !== "webmail") {
    return { boundDomain: null, surfaceForbidden: true };
  }

  const headerDomain = (req.headers.get("x-wpcloud-webmail-domain") || "")
    .trim()
    .toLowerCase();
  const isProd = process.env.NODE_ENV === "production";
  const candidate =
    headerDomain ||
    (!isProd
      ? (req.nextUrl.searchParams.get("domain") || "").trim().toLowerCase()
      : "");

  if (!candidate) {
    return { boundDomain: null, surfaceForbidden: false };
  }
  const parsed = DomainSchema.safeParse(candidate);
  return {
    boundDomain: parsed.success ? parsed.data : null,
    surfaceForbidden: false,
  };
}

function domainLockForbiddenResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Webmail is domain-locked. Access it at https://webmail.<your-domain>.",
    },
    { status: 403 }
  );
}

async function getVerifiedDomainSession(
  req: NextRequest,
  boundDomain: string
): Promise<WebmailSessionPayload | null> {
  const token = req.cookies.get(WEBMAIL_COOKIE_NAME)?.value;
  const session = verifyWebmailToken(token, boundDomain);
  if (!session) return null;

  const db = await getDb();
  const activeMailbox = db.mailServer.mailboxes.find(
    (m) =>
      m.email.toLowerCase() === session.email.toLowerCase() &&
      m.domain.toLowerCase() === boundDomain &&
      m.status === "active"
  );
  if (!activeMailbox) return null;

  return session;
}

function normalizeMessageTargets(
  body: Record<string, unknown>
): { folder: string; id: string }[] {
  const defaultFolder =
    typeof body.folder === "string" && body.folder.trim()
      ? body.folder.trim()
      : "INBOX";

  if (Array.isArray(body.items) && body.items.length > 0) {
    const list: { folder: string; id: string }[] = [];
    for (const raw of body.items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as { folder?: unknown; id?: unknown };
      if (typeof item.id !== "string" || !item.id.trim()) continue;
      const f =
        typeof item.folder === "string" && item.folder.trim()
          ? item.folder.trim()
          : defaultFolder;
      list.push({ folder: f, id: item.id.trim() });
    }
    return list;
  }

  if (typeof body.id === "string" && body.id.trim()) {
    return [{ folder: defaultFolder, id: body.id.trim() }];
  }

  return [];
}

async function parseWebmailPostPayload(req: NextRequest): Promise<{
  fields: Record<string, unknown>;
  attachments: OutgoingAttachment[];
}> {
  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("multipart/form-data")) {
    const formData = await req.formData();
    const fields: Record<string, unknown> = {};
    const attachments: OutgoingAttachment[] = [];
    let totalBytes = 0;

    for (const [key, value] of formData.entries()) {
      if (typeof value === "string") {
        fields[key] = value;
      } else {
        const buf = Buffer.from(await value.arrayBuffer());
        totalBytes += buf.length;
        if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
          throw new Error("Total attachments exceed the 20 MB limit.");
        }
        if (buf.length > 0 || value.name) {
          attachments.push({
            filename: value.name || "attachment",
            contentType: value.type || "application/octet-stream",
            data: buf,
          });
        }
      }
    }
    return { fields, attachments };
  }

  const json = (await req.json()) as Record<string, unknown>;
  return { fields: json || {}, attachments: [] };
}

export async function GET(req: NextRequest) {
  const { boundDomain, surfaceForbidden } = resolveBoundWebmailDomain(req);
  if (surfaceForbidden || !boundDomain) {
    return domainLockForbiddenResponse();
  }

  const action = req.nextUrl.searchParams.get("action") || "session";
  const session = await getVerifiedDomainSession(req, boundDomain);

  if (action === "session") {
    if (!session) {
      const res = NextResponse.json({
        authenticated: false,
        boundDomain,
      });
      res.cookies.delete(WEBMAIL_COOKIE_NAME);
      return res;
    }

    const engine = getAgentEngine();
    const maildirRoot = engine.getMaildirRoot(
      session.domain,
      session.localPart
    );
    const [folders, starredCount, mailServer] = await Promise.all([
      listMaildirFolders(maildirRoot),
      countStarredMaildirMessages(maildirRoot),
      getLiveMailServerState(),
    ]);
    const canSendSmtp =
      Boolean(mailServer.services?.postfix) ||
      (mailServer.deliveryMode === "relay" &&
        Boolean(mailServer.relayConfig.host));

    return NextResponse.json({
      authenticated: true,
      boundDomain,
      email: session.email,
      folders,
      starredCount,
      canSendSmtp,
      deliveryMode: mailServer.deliveryMode,
    });
  }

  if (!session) {
    const res = NextResponse.json(
      { error: "Webmail authentication required." },
      { status: 401 }
    );
    res.cookies.delete(WEBMAIL_COOKIE_NAME);
    return res;
  }

  const engine = getAgentEngine();
  const maildirRoot = engine.getMaildirRoot(session.domain, session.localPart);

  try {
    if (action === "messages") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const offset = Number(req.nextUrl.searchParams.get("offset") || 0);
      const limit = Number(req.nextUrl.searchParams.get("limit") || 50);
      const query = req.nextUrl.searchParams.get("q") || "";
      const unreadOnly = req.nextUrl.searchParams.get("unreadOnly") === "1";
      const data = await listMaildirMessages(maildirRoot, folder, {
        offset,
        limit,
        query,
        unreadOnly,
      });
      return NextResponse.json(data);
    }

    if (action === "message") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const id = req.nextUrl.searchParams.get("id") || "";
      const markRead = req.nextUrl.searchParams.get("markRead") !== "0";
      const { detail } = await readMaildirMessage(maildirRoot, folder, id, {
        markRead,
      });
      return NextResponse.json({ message: detail });
    }

    if (action === "thread") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const id = req.nextUrl.searchParams.get("id") || "";
      const markRead = req.nextUrl.searchParams.get("markRead") !== "0";
      const { anchor, messages } = await readMaildirThread(
        maildirRoot,
        folder,
        id,
        {
          markRead,
          selfEmail: session.email,
        }
      );
      return NextResponse.json({ message: anchor, thread: messages });
    }

    if (action === "attachment") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const id = req.nextUrl.searchParams.get("id") || "";
      const index = Number(req.nextUrl.searchParams.get("index") || 0);
      const { attachmentPayloads } = await readMaildirMessage(
        maildirRoot,
        folder,
        id,
        { markRead: false }
      );
      const att = attachmentPayloads[index];
      if (!att) {
        return NextResponse.json(
          { error: "Attachment not found" },
          { status: 404 }
        );
      }
      const safeName = att.filename.replace(/["\\\r\n]/g, "_");
      return new NextResponse(new Uint8Array(att.data), {
        headers: {
          "Content-Type": att.contentType || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}"`,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load mail", 400);
  }
}

export async function POST(req: NextRequest) {
  const { boundDomain, surfaceForbidden } = resolveBoundWebmailDomain(req);
  if (surfaceForbidden || !boundDomain) {
    return domainLockForbiddenResponse();
  }

  try {
    const { fields: body, attachments } = await parseWebmailPostPayload(req);
    const action = typeof body.action === "string" ? body.action : "";

    if (action === "logout") {
      const res = NextResponse.json({ ok: true, boundDomain });
      res.cookies.delete(WEBMAIL_COOKIE_NAME);
      return res;
    }

    if (action === "login") {
      const clientKey = `${getClientIpKey(req)}:${boundDomain}`;
      const now = Date.now();
      const record = failedWebmailAttempts.get(clientKey);
      if (
        record &&
        record.resetAt > now &&
        record.count >= MAX_FAILED_ATTEMPTS
      ) {
        return NextResponse.json(
          { error: "Too many failed login attempts. Try again later." },
          { status: 429 }
        );
      }

      const recordFailure = () => {
        const current = failedWebmailAttempts.get(clientKey);
        if (!current || current.resetAt <= now) {
          failedWebmailAttempts.set(clientKey, {
            count: 1,
            resetAt: now + WINDOW_MS,
          });
        } else {
          failedWebmailAttempts.set(clientKey, {
            count: current.count + 1,
            resetAt: current.resetAt,
          });
        }
      };

      const rawInput = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!rawInput || !password) {
        return NextResponse.json(
          { error: "Mailbox email/username and password are required." },
          { status: 400 }
        );
      }

      let normalizedEmail: string;
      let emailDomain: string;
      if (rawInput.includes("@")) {
        const parts = rawInput.split("@");
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          return NextResponse.json(
            { error: "Enter a valid mailbox email address." },
            { status: 400 }
          );
        }
        normalizedEmail = rawInput;
        emailDomain = parts[1];
      } else {
        normalizedEmail = `${rawInput}@${boundDomain}`;
        emailDomain = boundDomain;
      }

      if (emailDomain !== boundDomain) {
        return NextResponse.json(
          {
            error: `This webmail only accepts @${boundDomain} accounts.`,
          },
          { status: 403 }
        );
      }

      const engine = getAgentEngine();
      const auth = await engine.verifyMailboxCredentials(
        normalizedEmail,
        password
      );
      if (
        !auth.valid ||
        auth.domain?.toLowerCase() !== boundDomain ||
        !auth.localPart
      ) {
        recordFailure();
        return NextResponse.json(
          { error: "Invalid mailbox email or password." },
          { status: 401 }
        );
      }

      const db = await getDb();
      const mailbox = db.mailServer.mailboxes.find(
        (m) =>
          m.email.toLowerCase() === normalizedEmail &&
          m.domain.toLowerCase() === boundDomain
      );
      if (!mailbox) {
        recordFailure();
        return NextResponse.json(
          { error: "Invalid mailbox email or password." },
          { status: 401 }
        );
      }
      if (mailbox.status !== "active") {
        return NextResponse.json(
          {
            error:
              "This mailbox is currently suspended. Please contact your administrator.",
          },
          { status: 403 }
        );
      }

      failedWebmailAttempts.delete(clientKey);

      const token = createWebmailToken({
        email: normalizedEmail,
        domain: boundDomain,
        localPart: auth.localPart,
        boundDomain,
      });

      const res = NextResponse.json({
        ok: true,
        email: normalizedEmail,
        boundDomain,
      });
      res.cookies.set(WEBMAIL_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: isRequestHttps(req),
        path: "/",
        maxAge: 60 * 60 * 24 * 7,
      });
      return res;
    }

    // All remaining actions require a verified domain-bound webmail session
    const session = await getVerifiedDomainSession(req, boundDomain);
    if (!session) {
      const res = NextResponse.json(
        { error: "Webmail authentication required." },
        { status: 401 }
      );
      res.cookies.delete(WEBMAIL_COOKIE_NAME);
      return res;
    }

    const engine = getAgentEngine();
    const maildirRoot = engine.getMaildirRoot(
      session.domain,
      session.localPart
    );

    if (action === "send") {
      const to = String(body.to || "").trim();
      const cc = String(body.cc || "").trim();
      const bcc = String(body.bcc || "").trim();
      const subject = String(body.subject || "").trim();
      const text = String(body.text || "");
      const html = String(body.html || "");
      const inReplyTo = String(body.inReplyTo || "").trim();
      const references = String(body.references || "").trim();
      const replyFolder = String(body.replyFolder || "").trim();
      const replyId = String(body.replyId || "").trim();
      const draftId = String(body.draftId || "").trim();

      if (!to && !cc && !bcc) {
        return NextResponse.json(
          { error: "At least one recipient (To, Cc, or Bcc) is required." },
          { status: 400 }
        );
      }
      if (!subject) {
        return NextResponse.json(
          { error: "Subject is required." },
          { status: 400 }
        );
      }

      const mailServer = await getLiveMailServerState();

      let smtpHost = "127.0.0.1";
      let smtpPort = 25;
      let smtpUser: string | undefined;
      let smtpPass: string | undefined;

      if (mailServer.deliveryMode === "relay" && mailServer.relayConfig.host) {
        smtpHost = mailServer.relayConfig.host;
        smtpPort = mailServer.relayConfig.port || 587;
        smtpUser = mailServer.relayConfig.username || undefined;
        smtpPass = mailServer.relayConfig.password || undefined;
      } else if (!mailServer.services?.postfix) {
        return NextResponse.json(
          {
            error:
              "Outgoing SMTP is not active yet. Either run 'Setup IMAP/SMTP Server' in WPCloud Mail Server or configure an SMTP Relay (Brevo/SES/Mailgun).",
          },
          { status: 400 }
        );
      }

      const { rawMessage, messageId } = await sendSmtpMessage({
        host: smtpHost,
        port: smtpPort,
        username: smtpUser,
        password: smtpPass,
        from: session.email,
        to,
        cc: cc || undefined,
        bcc: bcc || undefined,
        subject,
        text,
        html: html || undefined,
        inReplyTo: inReplyTo || undefined,
        references: references || undefined,
        attachments,
      });

      const sentId = await appendSentToMaildir(maildirRoot, rawMessage);

      // Mark the original email as Replied (R flag) when replying
      let updatedReplyId = replyId;
      if (replyFolder && replyId) {
        try {
          const updated = await updateMaildirFlags(maildirRoot, replyFolder, replyId, {
            replied: true,
            seen: true,
          });
          updatedReplyId = updated.id;
        } catch {
          // Original message may have been moved; non-fatal
        }
      }

      // Remove source draft after successful send
      if (draftId) {
        try {
          await deleteMaildirMessage(maildirRoot, ".Drafts", draftId, true);
        } catch {
          // Draft may already be gone; non-fatal
        }
      }

      return NextResponse.json({
        ok: true,
        sentId,
        messageId,
        updatedReplyId: updatedReplyId || undefined,
      });
    }

    if (action === "save_draft") {
      const { draftId } = await saveMaildirDraft(maildirRoot, {
        from: session.email,
        to: String(body.to || "").trim(),
        cc: String(body.cc || "").trim() || undefined,
        bcc: String(body.bcc || "").trim() || undefined,
        subject: String(body.subject || "").trim(),
        text: String(body.text || ""),
        html: String(body.html || "") || undefined,
        inReplyTo: String(body.inReplyTo || "").trim() || undefined,
        references: String(body.references || "").trim() || undefined,
        attachments,
        existingDraftId: String(body.existingDraftId || "").trim() || undefined,
      });
      return NextResponse.json({ ok: true, draftId });
    }

    if (action === "flags") {
      const targets = normalizeMessageTargets(body);
      if (targets.length === 0) {
        return NextResponse.json(
          { error: "Select at least one message." },
          { status: 400 }
        );
      }
      const flagPatch: {
        seen?: boolean;
        flagged?: boolean;
        replied?: boolean;
      } = {};
      if (typeof body.seen === "boolean") flagPatch.seen = body.seen;
      if (typeof body.flagged === "boolean") flagPatch.flagged = body.flagged;
      if (typeof body.replied === "boolean") flagPatch.replied = body.replied;

      const updated: { oldId: string; folder: string; id: string; unread: boolean; flagged: boolean; replied: boolean }[] = [];
      for (const target of targets) {
        const res = await updateMaildirFlags(
          maildirRoot,
          target.folder,
          target.id,
          flagPatch
        );
        updated.push({
          oldId: target.id,
          folder: target.folder,
          id: res.id,
          unread: res.unread,
          flagged: res.flagged,
          replied: res.replied,
        });
      }
      return NextResponse.json({ ok: true, updated });
    }

    if (action === "move") {
      const targets = normalizeMessageTargets(body);
      const toFolder = String(body.toFolder || "").trim();
      if (targets.length === 0 || !toFolder) {
        return NextResponse.json(
          { error: "Target messages and destination folder are required." },
          { status: 400 }
        );
      }
      const moved: { oldId: string; fromFolder: string; toFolder: string; id: string }[] = [];
      for (const target of targets) {
        const res = await moveMaildirMessage(
          maildirRoot,
          target.folder,
          target.id,
          toFolder
        );
        moved.push({
          oldId: target.id,
          fromFolder: target.folder,
          toFolder: res.folder,
          id: res.id,
        });
      }
      return NextResponse.json({ ok: true, moved });
    }

    if (action === "delete") {
      const targets = normalizeMessageTargets(body);
      if (targets.length === 0) {
        return NextResponse.json(
          { error: "Select at least one message to delete." },
          { status: 400 }
        );
      }
      const permanent = Boolean(body.permanent);
      let permanentlyDeletedCount = 0;
      let trashedCount = 0;
      for (const target of targets) {
        const res = await deleteMaildirMessage(
          maildirRoot,
          target.folder,
          target.id,
          permanent
        );
        if (res.deletedPermanently) permanentlyDeletedCount++;
        else trashedCount++;
      }
      return NextResponse.json({
        ok: true,
        permanentlyDeletedCount,
        trashedCount,
      });
    }

    if (action === "empty_folder") {
      const folder = String(body.folder || "").trim();
      const res = await emptyMaildirFolder(maildirRoot, folder);
      return NextResponse.json({
        ok: true,
        deletedCount: res.removedCount,
        removedCount: res.removedCount,
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Webmail action failed", 400);
  }
}
