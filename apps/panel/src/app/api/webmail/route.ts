import { NextRequest, NextResponse } from "next/server";
import { DomainSchema } from "@wpcloud/shared";
import {
  appendSentToMaildir,
  listMaildirFolders,
  listMaildirMessages,
  readMaildirMessage,
  sendSmtpMessage,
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
  if (surfaceHeader === "admin" || surfaceHeader === "portal") {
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
    const folders = await listMaildirFolders(maildirRoot);
    const mailServer = await getLiveMailServerState();
    const canSendSmtp =
      Boolean(mailServer.services?.postfix) ||
      (mailServer.deliveryMode === "relay" &&
        Boolean(mailServer.relayConfig.host));

    return NextResponse.json({
      authenticated: true,
      boundDomain,
      email: session.email,
      folders,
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
      const data = await listMaildirMessages(maildirRoot, folder, {
        offset,
        limit,
        query,
      });
      return NextResponse.json(data);
    }

    if (action === "message") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const id = req.nextUrl.searchParams.get("id") || "";
      const { detail } = await readMaildirMessage(maildirRoot, folder, id);
      return NextResponse.json({ message: detail });
    }

    if (action === "attachment") {
      const folder = req.nextUrl.searchParams.get("folder") || "INBOX";
      const id = req.nextUrl.searchParams.get("id") || "";
      const index = Number(req.nextUrl.searchParams.get("index") || 0);
      const { attachmentPayloads } = await readMaildirMessage(
        maildirRoot,
        folder,
        id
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
    const body = (await req.json()) as {
      action?: "login" | "logout" | "send";
      email?: string;
      password?: string;
      to?: string;
      subject?: string;
      text?: string;
    };

    if (body.action === "logout") {
      const res = NextResponse.json({ ok: true, boundDomain });
      res.cookies.delete(WEBMAIL_COOKIE_NAME);
      return res;
    }

    if (body.action === "login") {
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

      const rawInput = (body.email || "").trim().toLowerCase();
      const password = body.password || "";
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

    if (body.action === "send") {
      const session = await getVerifiedDomainSession(req, boundDomain);
      if (!session) {
        const res = NextResponse.json(
          { error: "Webmail authentication required." },
          { status: 401 }
        );
        res.cookies.delete(WEBMAIL_COOKIE_NAME);
        return res;
      }

      if (!body.to || !body.subject) {
        return NextResponse.json(
          { error: "Recipient and subject are required." },
          { status: 400 }
        );
      }

      const engine = getAgentEngine();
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

      const { rawMessage } = await sendSmtpMessage({
        host: smtpHost,
        port: smtpPort,
        username: smtpUser,
        password: smtpPass,
        from: session.email,
        to: body.to,
        subject: body.subject,
        text: body.text || "",
      });

      const maildirRoot = engine.getMaildirRoot(
        session.domain,
        session.localPart
      );
      await appendSentToMaildir(maildirRoot, rawMessage);

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Webmail action failed", 400);
  }
}
