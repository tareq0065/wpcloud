import { NextRequest, NextResponse } from "next/server";
import { generateTotpCode } from "@/lib/auth";
import {
  enrichUserForAdmin,
  errorJsonResponse,
  requireScopedActor,
  sanitizeUser,
} from "@/lib/request-actor";
import {
  getAgentEngine,
  getDb,
  getLiveMailServerState,
  listMailResourcesForActor,
} from "@/lib/store";

export async function GET(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const db = await getDb();
    const mailServer = await getLiveMailServerState();

    if (auth.role === "admin") {
      const engine = getAgentEngine();
      const metrics = await engine.getServerMetrics();
      const externalNginx = await engine.inspectExternalNginxDomains();
      const auditLog = engine.getAuditLog();
      const nowMs = Date.now();

      return NextResponse.json({
        role: "admin",
        settings: {
          adminUsername: db.settings.adminUsername,
          totpEnabled: db.settings.totpEnabled,
          totpSecret: db.settings.totpSecret,
          totpCurrentCode: generateTotpCode(db.settings.totpSecret),
          panelPort: db.settings.panelPort,
          adminerPort: db.settings.adminerPort,
          panelHttps: db.settings.panelHttps,
          vpsIpv4: db.settings.vpsIpv4,
          vpsIpv6: db.settings.vpsIpv6,
          contaboReverseDnsHostname: db.settings.contaboReverseDnsHostname,
          adminDomain: db.settings.adminDomain,
          portalDomain: db.settings.portalDomain,
          letsencryptEmail: db.settings.letsencryptEmail,
          systemFromEmail: db.settings.systemFromEmail,
        },
        sites: db.sites,
        users: db.users.map((u) => enrichUserForAdmin(u, db, nowMs)),
        jobs: db.jobs,
        mailServer,
        metrics,
        externalNginx,
        auditLog,
      });
    }

    const scopedMail = await listMailResourcesForActor(auth.actor);
    const customerSites = db.sites.filter(
      (s) => (s.ownerId || "admin") === auth.actor.id
    );

    return NextResponse.json({
      role: "customer",
      user: sanitizeUser(auth.user),
      sites: customerSites,
      mailServer: {
        installed: mailServer.installed,
        serviceStatus: mailServer.serviceStatus,
        services: mailServer.services,
        webmailUrl: mailServer.webmailUrl,
        deliveryMode: mailServer.deliveryMode,
        domains: scopedMail.domains,
        mailboxes: scopedMail.mailboxes,
        syncJobs: scopedMail.syncJobs,
      },
      vpsIpv4: db.settings.vpsIpv4,
      portalDomain: db.settings.portalDomain,
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load overview", 500);
  }
}
