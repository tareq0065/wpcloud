import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  CustomerNginxSiteOptionsSchema,
  CustomerPhpPoolOptionsSchema,
  NginxSiteOptionsSchema,
  PhpPoolOptionsSchema,
  WpCliOperationSchema,
  WpCliParamsSchema,
  WpSmtpConfigSchema,
} from "@wpcloud/shared";
import { verifyPassword } from "@/lib/auth";
import {
  enrichUserForAdmin,
  errorJsonResponse,
  requireScopedActor,
} from "@/lib/request-actor";
import {
  assignSiteOwner,
  canAccessOwner,
  checkSiteDnsAndProtectEmail,
  executeSiteWpCli,
  getDb,
  getSiteForActor,
  getSiteGeneratedConfigs,
  issueSiteLetsEncryptSsl,
  toggleOrDeleteSite,
  updateSiteNginxConfig,
  updateSitePhpConfig,
  updateSiteSmtpConfig,
} from "@/lib/store";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    const db = await getDb();
    const rawSite = db.sites.find((s) => s.id === id);
    if (!rawSite) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!canAccessOwner(auth.actor, rawSite.ownerId)) {
      return NextResponse.json(
        { error: "Forbidden: you do not have access to this site." },
        { status: 403 }
      );
    }

    const configs = await getSiteGeneratedConfigs(id, auth.actor);
    const dnsReport = await checkSiteDnsAndProtectEmail(id, auth.actor);
    const site = (await getSiteForActor(id, auth.actor)) || rawSite;

    const nowMs = Date.now();
    const matchingMailDomain = db.mailServer.domains.find(
      (d) => d.domain.toLowerCase() === site.domain.toLowerCase()
    );

    return NextResponse.json({
      site,
      ...configs,
      dnsReport,
      vpsIpv4: db.settings.vpsIpv4,
      ...(auth.actor.role === "admin"
        ? {
            vpsIpv6: db.settings.vpsIpv6,
            adminerPort: db.settings.adminerPort,
            users: db.users.map((u) => enrichUserForAdmin(u, db, nowMs)),
            hasMatchingMailDomain: Boolean(
              matchingMailDomain &&
                (matchingMailDomain.ownerId || "admin") ===
                  (site.ownerId || "admin")
            ),
          }
        : {
            portalDomain: db.settings.portalDomain,
          }),
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load site", 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as Record<string, unknown>;

    if (body.action === "update_nginx") {
      const options =
        auth.actor.role === "customer"
          ? CustomerNginxSiteOptionsSchema.parse(body.nginxOptions)
          : NginxSiteOptionsSchema.parse(body.nginxOptions);
      const res = await updateSiteNginxConfig(id, options, auth.actor);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "update_php") {
      const options =
        auth.actor.role === "customer"
          ? CustomerPhpPoolOptionsSchema.parse(body.phpOptions)
          : PhpPoolOptionsSchema.parse(body.phpOptions);
      const res = await updateSitePhpConfig(id, options, auth.actor);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "check_dns") {
      const dnsReport = await checkSiteDnsAndProtectEmail(id, auth.actor);
      return NextResponse.json({ ok: true, dnsReport });
    }

    if (body.action === "issue_ssl") {
      const res = await issueSiteLetsEncryptSsl(
        id,
        Boolean(body.force),
        auth.actor
      );
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "update_smtp") {
      const smtpConfig = WpSmtpConfigSchema.parse(body.smtpConfig);
      const res = await updateSiteSmtpConfig(id, smtpConfig, auth.actor);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "wp_cli") {
      const operation = WpCliOperationSchema.parse(body.operation);
      const params =
        body.params === undefined
          ? undefined
          : WpCliParamsSchema.parse(body.params);
      if (
        operation === "search_replace" &&
        (!params?.fromUrl || !params?.toUrl)
      ) {
        return NextResponse.json(
          { error: "Both source and target strings are required" },
          { status: 400 }
        );
      }
      const res = await executeSiteWpCli(id, operation, params, auth.actor);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "disable") {
      if (String(body.confirmKeyword || "").trim() !== "DISABLE") {
        return NextResponse.json(
          { error: 'Type "DISABLE" exactly to confirm disabling this site.' },
          { status: 400 }
        );
      }

      const db = await getDb();
      const targetSite = db.sites.find((s) => s.id === id);
      if (!targetSite) {
        return NextResponse.json({ error: "Site not found" }, { status: 404 });
      }
      if (!canAccessOwner(auth.actor, targetSite.ownerId)) {
        return NextResponse.json(
          { error: "Forbidden: you do not have access to this site." },
          { status: 403 }
        );
      }

      const submittedPassword = String(
        body.password || body.adminPassword || ""
      );
      if (auth.role === "admin") {
        if (
          !submittedPassword ||
          !verifyPassword(submittedPassword, db.settings.adminPasswordHash)
        ) {
          return NextResponse.json(
            { error: "Invalid admin password." },
            { status: 403 }
          );
        }
      } else {
        if (
          !submittedPassword ||
          !verifyPassword(submittedPassword, auth.user.passwordHash)
        ) {
          return NextResponse.json(
            { error: "Invalid account password." },
            { status: 403 }
          );
        }
      }

      await toggleOrDeleteSite(id, "disable", auth.actor);
      const updatedSite = await getSiteForActor(id, auth.actor);
      return NextResponse.json({ ok: true, site: updatedSite });
    }

    if (body.action === "enable") {
      await toggleOrDeleteSite(id, "enable", auth.actor);
      const updatedSite = await getSiteForActor(id, auth.actor);
      return NextResponse.json({ ok: true, site: updatedSite });
    }

    if (body.action === "assign_owner") {
      if (auth.actor.role !== "admin") {
        return NextResponse.json(
          { error: "Forbidden: only administrators can reassign site ownership." },
          { status: 403 }
        );
      }
      const ownerId = z.string().trim().min(1).parse(body.ownerId);
      const includeMailDomain =
        typeof body.includeMailDomain === "boolean"
          ? body.includeMailDomain
          : true;
      const res = await assignSiteOwner(id, ownerId, auth.actor, {
        includeMailDomain,
      });
      const db = await getDb();
      const nowMs = Date.now();
      return NextResponse.json({
        ok: true,
        site: res.site,
        previousOwnerId: res.previousOwnerId,
        mailDomainTransferred: res.mailDomainTransferred,
        mailboxesTransferred: res.mailboxesTransferred,
        targetUser: res.targetUser
          ? enrichUserForAdmin(res.targetUser, db, nowMs)
          : null,
        previousUser: res.previousUser
          ? enrichUserForAdmin(res.previousUser, db, nowMs)
          : null,
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Action failed", 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      confirmKeyword?: string;
      password?: string;
      adminPassword?: string;
    };

    if (String(body.confirmKeyword || "").trim() !== "DELETE") {
      return NextResponse.json(
        { error: 'Type "DELETE" exactly to confirm deleting this site.' },
        { status: 400 }
      );
    }

    const db = await getDb();
    const targetSite = db.sites.find((s) => s.id === id);
    if (!targetSite) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!canAccessOwner(auth.actor, targetSite.ownerId)) {
      return NextResponse.json(
        { error: "Forbidden: you do not have access to this site." },
        { status: 403 }
      );
    }

    const submittedPassword = String(body.password || body.adminPassword || "");
    if (auth.role === "admin") {
      if (
        !submittedPassword ||
        !verifyPassword(submittedPassword, db.settings.adminPasswordHash)
      ) {
        return NextResponse.json(
          { error: "Invalid admin password." },
          { status: 403 }
        );
      }
    } else {
      if (
        !submittedPassword ||
        !verifyPassword(submittedPassword, auth.user.passwordHash)
      ) {
        return NextResponse.json(
          { error: "Invalid account password." },
          { status: 403 }
        );
      }
    }

    const res = await toggleOrDeleteSite(id, "delete", auth.actor);
    return NextResponse.json({ ok: true, ...res });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Delete failed", 400);
  }
}
