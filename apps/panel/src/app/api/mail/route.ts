import { NextRequest, NextResponse } from "next/server";
import {
  buildMailDomainDnsInstructions,
  generateAppleMailMobileConfig,
  type MailDomainRecord,
  type MailServerState,
} from "@wpcloud/shared";
import { errorJsonResponse, requireScopedActor } from "@/lib/request-actor";
import {
  addMailDomain,
  canAccessOwner,
  createMailbox,
  deleteMailDomain,
  deleteMailbox,
  getAgentEngine,
  getDb,
  getLiveMailServerState,
  issueMailDomainSsl,
  listMailResourcesForActor,
  parseMailboxQuotaMb,
  runTitanImapSync,
  updateMailDeliveryMode,
  type Actor,
} from "@/lib/store";

async function buildMailStateResponse(
  actor: Actor,
  liveMail: MailServerState,
  vpsIpv4: string
) {
  if (actor.role === "admin") {
    const domainDnsMap: Record<
      string,
      ReturnType<typeof buildMailDomainDnsInstructions>
    > = {};
    for (const dom of liveMail.domains) {
      domainDnsMap[dom.id] = buildMailDomainDnsInstructions(dom, vpsIpv4);
    }
    return {
      mailServer: liveMail,
      vpsIpv4,
      domainDnsMap,
    };
  }

  const scoped = await listMailResourcesForActor(actor);
  const domainDnsMap: Record<
    string,
    ReturnType<typeof buildMailDomainDnsInstructions>
  > = {};
  for (const dom of scoped.domains) {
    domainDnsMap[dom.id] = buildMailDomainDnsInstructions(dom, vpsIpv4);
  }

  return {
    mailServer: {
      installed: liveMail.installed,
      serviceStatus: liveMail.serviceStatus,
      services: liveMail.services,
      webmailUrl: liveMail.webmailUrl,
      deliveryMode: liveMail.deliveryMode,
      domains: scoped.domains,
      mailboxes: scoped.mailboxes,
      syncJobs: scoped.syncJobs,
    },
    vpsIpv4,
    domainDnsMap,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const db = await getDb();

    if (req.nextUrl.searchParams.get("action") === "mobileconfig") {
      const mailboxId = req.nextUrl.searchParams.get("mailboxId") || "";
      const mb = db.mailServer.mailboxes.find((m) => m.id === mailboxId);
      if (!mb) {
        return NextResponse.json(
          { error: "Mailbox not found" },
          { status: 404 }
        );
      }
      const dom: MailDomainRecord | undefined = db.mailServer.domains.find(
        (d) => d.id === mb.domainId
      );
      const effectiveOwnerId = mb.ownerId || dom?.ownerId || "admin";
      if (!canAccessOwner(auth.actor, effectiveOwnerId)) {
        return NextResponse.json(
          { error: "Forbidden: you do not have access to this mailbox." },
          { status: 403 }
        );
      }

      const mailHostname = dom?.mailHostname || `mail.${mb.domain}`;
      const xml = generateAppleMailMobileConfig({
        email: mb.email,
        displayName: mb.displayName,
        mailHostname,
        domain: mb.domain,
      });
      const safeFilename = `${mb.email.replace(
        /[^a-zA-Z0-9._@-]/g,
        "_"
      )}.mobileconfig`;
      return new NextResponse(xml, {
        headers: {
          "Content-Type": "application/x-apple-aspen-config",
          "Content-Disposition": `attachment; filename="${safeFilename}"`,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const liveMail = await getLiveMailServerState();
    const payload = await buildMailStateResponse(
      auth.actor,
      liveMail,
      db.settings.vpsIpv4
    );
    return NextResponse.json(payload);
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load mail state", 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const body = (await req.json()) as Record<string, unknown>;

    if (body.action === "add_domain") {
      const targetOwnerId =
        auth.actor.role === "admin" &&
        typeof body.ownerId === "string" &&
        body.ownerId.trim()
          ? body.ownerId.trim()
          : undefined;
      const record = await addMailDomain(
        String(body.domain || ""),
        auth.actor,
        targetOwnerId
      );
      return NextResponse.json({ ok: true, domain: record });
    }

    if (body.action === "create_mailbox") {
      const mb = await createMailbox(
        {
          domainId: String(body.domainId || ""),
          localPart: String(body.localPart || ""),
          displayName: String(body.displayName || ""),
          password: String(body.password || ""),
          quotaMb: parseMailboxQuotaMb(body.quotaMb),
        },
        auth.actor
      );
      return NextResponse.json({ ok: true, mailbox: mb });
    }

    if (body.action === "delete_mailbox") {
      const result = await deleteMailbox(
        String(body.mailboxId || ""),
        auth.actor
      );
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.action === "delete_domain") {
      const result = await deleteMailDomain(
        String(body.domainId || ""),
        auth.actor
      );
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.action === "update_delivery_mode") {
      if (auth.actor.role !== "admin") {
        return NextResponse.json(
          {
            error:
              "Forbidden: only administrators can configure outbound mail delivery mode.",
          },
          { status: 403 }
        );
      }
      const mailServer = await updateMailDeliveryMode({
        deliveryMode: body.deliveryMode === "relay" ? "relay" : "direct",
        relayConfig:
          body.relayConfig && typeof body.relayConfig === "object"
            ? (body.relayConfig as Partial<MailServerState["relayConfig"]>)
            : undefined,
      });
      return NextResponse.json({ ok: true, mailServer });
    }

    if (body.action === "setup_mail_stack") {
      if (auth.actor.role !== "admin") {
        return NextResponse.json(
          {
            error:
              "Forbidden: only administrators can install or configure the server mail stack.",
          },
          { status: 403 }
        );
      }
      const engine = getAgentEngine();
      await engine.setupMailServerStack();
      const mailServer = await getLiveMailServerState();
      return NextResponse.json({ ok: true, mailServer });
    }

    if (body.action === "titan_imapsync") {
      const syncJob = await runTitanImapSync(
        {
          sourceHost: String(body.sourceHost || "imap.titan.email"),
          sourcePort: body.sourcePort ? Number(body.sourcePort) : 993,
          sourceEmail: String(body.sourceEmail || ""),
          sourcePassword: String(body.sourcePassword || ""),
          targetEmail: String(body.targetEmail || ""),
        },
        auth.actor
      );
      return NextResponse.json({ ok: true, syncJob });
    }

    if (body.action === "issue_mail_ssl") {
      const domain = await issueMailDomainSsl(
        String(body.domainId || ""),
        auth.actor
      );
      const db = await getDb();
      const liveMail = await getLiveMailServerState();
      const scoped = await buildMailStateResponse(
        auth.actor,
        liveMail,
        db.settings.vpsIpv4
      );
      return NextResponse.json({
        ok: true,
        domain,
        mailServer: scoped.mailServer,
      });
    }

    return NextResponse.json({ error: "Unknown mail action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Mail action failed", 400);
  }
}
