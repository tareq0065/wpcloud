import net from "node:net";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DomainSchema } from "@wpcloud/shared";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
  generateTotpCode,
  generateTotpSecret,
  hashPassword,
  LEGACY_SESSION_COOKIE,
  verifyAdminSessionToken,
  verifyPassword,
  verifyTotpCode,
} from "@/lib/auth";
import {
  errorJsonResponse,
  getClientIpKey,
  getSurfaceFromRequest,
  isRequestHttps,
  requireAdminActor,
  sanitizeAdminSettings,
} from "@/lib/request-actor";
import {
  applyPanelDomainsAndSsl,
  getDb,
  saveDb,
  updatePanelSettings,
} from "@/lib/store";

const MAX_FAILED_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failedAdminAttempts = new Map<string, { count: number; resetAt: number }>();

const EmailSchema = z.string().trim().email("Enter a valid email address");

export async function GET(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "admin") {
    return NextResponse.json(
      { error: "Forbidden: admin auth is only available on the admin surface." },
      { status: 403 }
    );
  }

  const token = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  const session = verifyAdminSessionToken(token);
  const db = await getDb();

  return NextResponse.json({
    authenticated: Boolean(session),
    username: session ? session.sub : null,
    role: "admin",
    totpEnabled: db.settings.totpEnabled,
  });
}

export async function POST(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "admin") {
    return NextResponse.json(
      { error: "Forbidden: admin login is only available on the admin surface." },
      { status: 403 }
    );
  }

  try {
    const clientKey = getClientIpKey(req);
    const now = Date.now();
    const record = failedAdminAttempts.get(clientKey);
    if (record && record.resetAt > now && record.count >= MAX_FAILED_ATTEMPTS) {
      return NextResponse.json(
        { error: "Too many failed login attempts. Try again later." },
        { status: 429 }
      );
    }

    const body = (await req.json()) as {
      username?: string;
      password?: string;
      totpCode?: string;
    };
    const db = await getDb();

    const username = (body.username || "").trim();
    const password = body.password || "";

    const recordFailure = () => {
      const current = failedAdminAttempts.get(clientKey);
      if (!current || current.resetAt <= now) {
        failedAdminAttempts.set(clientKey, {
          count: 1,
          resetAt: now + WINDOW_MS,
        });
      } else {
        failedAdminAttempts.set(clientKey, {
          count: current.count + 1,
          resetAt: current.resetAt,
        });
      }
    };

    if (username !== db.settings.adminUsername) {
      recordFailure();
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 }
      );
    }

    const validPass = verifyPassword(password, db.settings.adminPasswordHash);
    if (!validPass) {
      recordFailure();
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 }
      );
    }

    if (db.settings.totpEnabled) {
      if (!body.totpCode) {
        return NextResponse.json(
          {
            error: "Enter your 6-digit 2FA authenticator code.",
            requireTotp: true,
          },
          { status: 401 }
        );
      }
      if (!verifyTotpCode(db.settings.totpSecret, body.totpCode)) {
        recordFailure();
        return NextResponse.json(
          { error: "Invalid 6-digit 2FA code.", requireTotp: true },
          { status: 401 }
        );
      }
    }

    failedAdminAttempts.delete(clientKey);

    const token = createAdminSessionToken(db.settings.adminUsername);
    const res = NextResponse.json({
      ok: true,
      username: db.settings.adminUsername,
      role: "admin",
    });
    res.cookies.set(ADMIN_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isRequestHttps(req),
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    res.cookies.delete(LEGACY_SESSION_COOKIE);
    return res;
  } catch (err: unknown) {
    return errorJsonResponse(err, "Admin login failed", 400);
  }
}

export async function PUT(req: NextRequest) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const body = (await req.json()) as {
      action?: string;
      vpsIpv4?: string;
      vpsIpv6?: string;
      panelHttps?: boolean;
      contaboReverseDnsHostname?: string;
      adminDomain?: string;
      portalDomain?: string;
      letsencryptEmail?: string;
      systemFromEmail?: string;
      attemptSsl?: boolean;
      currentPassword?: string;
      newPassword?: string;
      totpEnabled?: boolean;
    };

    if (body.action === "update_settings") {
      const db = await getDb();

      let nextAdminDomain = db.settings.adminDomain;
      if (typeof body.adminDomain === "string") {
        const clean = body.adminDomain.trim().toLowerCase();
        nextAdminDomain = clean ? DomainSchema.parse(clean) : "";
      }

      let nextPortalDomain = db.settings.portalDomain;
      if (typeof body.portalDomain === "string") {
        const clean = body.portalDomain.trim().toLowerCase();
        nextPortalDomain = clean ? DomainSchema.parse(clean) : "";
      }

      if (
        nextAdminDomain &&
        nextPortalDomain &&
        nextAdminDomain === nextPortalDomain
      ) {
        return NextResponse.json(
          {
            error:
              "Admin panel domain and customer portal domain must be distinct hostnames.",
          },
          { status: 400 }
        );
      }

      let nextLeEmail: string | undefined;
      if (typeof body.letsencryptEmail === "string") {
        const clean = body.letsencryptEmail.trim();
        nextLeEmail = clean ? EmailSchema.parse(clean) : "";
      }

      let nextSystemFromEmail: string | undefined;
      if (typeof body.systemFromEmail === "string") {
        const clean = body.systemFromEmail.trim();
        nextSystemFromEmail = clean ? EmailSchema.parse(clean) : "";
      }

      let nextIpv4: string | undefined;
      if (typeof body.vpsIpv4 === "string") {
        const clean = body.vpsIpv4.trim();
        if (clean && !net.isIPv4(clean)) {
          return NextResponse.json(
            { error: "Enter a valid IPv4 address." },
            { status: 400 }
          );
        }
        nextIpv4 = clean;
      }

      let nextIpv6: string | undefined;
      if (typeof body.vpsIpv6 === "string") {
        const clean = body.vpsIpv6.trim();
        if (clean && !net.isIPv6(clean)) {
          return NextResponse.json(
            { error: "Enter a valid IPv6 address." },
            { status: 400 }
          );
        }
        nextIpv6 = clean;
      }

      const updated = await updatePanelSettings({
        ...(nextIpv4 !== undefined ? { vpsIpv4: nextIpv4 } : {}),
        ...(nextIpv6 !== undefined ? { vpsIpv6: nextIpv6 } : {}),
        ...(typeof body.panelHttps === "boolean"
          ? { panelHttps: body.panelHttps }
          : {}),
        ...(typeof body.contaboReverseDnsHostname === "string"
          ? { contaboReverseDnsHostname: body.contaboReverseDnsHostname.trim() }
          : {}),
        ...(typeof body.adminDomain === "string"
          ? { adminDomain: nextAdminDomain }
          : {}),
        ...(typeof body.portalDomain === "string"
          ? { portalDomain: nextPortalDomain }
          : {}),
        ...(nextLeEmail !== undefined
          ? { letsencryptEmail: nextLeEmail }
          : {}),
        ...(nextSystemFromEmail !== undefined
          ? { systemFromEmail: nextSystemFromEmail }
          : {}),
      });

      return NextResponse.json({
        ok: true,
        settings: sanitizeAdminSettings(updated),
      });
    }

    if (body.action === "apply_panel_domains") {
      const db = await getDb();
      const adminDomain = String(
        body.adminDomain ?? db.settings.adminDomain ?? ""
      ).trim();
      const portalDomain = String(
        body.portalDomain ?? db.settings.portalDomain ?? ""
      ).trim();
      const letsencryptEmail = String(
        body.letsencryptEmail ?? db.settings.letsencryptEmail ?? ""
      ).trim();

      if (!adminDomain || !portalDomain) {
        return NextResponse.json(
          {
            error:
              "Both adminDomain and portalDomain are required.",
          },
          { status: 400 }
        );
      }

      const result = await applyPanelDomainsAndSsl({
        adminDomain,
        portalDomain,
        letsencryptEmail,
        attemptSsl:
          typeof body.attemptSsl === "boolean" ? body.attemptSsl : true,
      });

      const sslResult = {
        adminSslReady: result.adminSslReady,
        portalSslReady: result.portalSslReady,
        warnings: result.warnings,
      };

      return NextResponse.json({
        ok: true,
        settings: sanitizeAdminSettings(result.settings),
        sslResult,
        ...sslResult,
      });
    }

    if (body.action === "change_password") {
      const currentPassword = String(body.currentPassword || "");
      const newPassword = String(body.newPassword || "");

      if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
        return NextResponse.json(
          { error: "New password must be between 8 and 128 characters." },
          { status: 400 }
        );
      }

      const db = await getDb();
      if (
        !currentPassword ||
        !verifyPassword(currentPassword, db.settings.adminPasswordHash)
      ) {
        return NextResponse.json(
          { error: "Current admin password is incorrect." },
          { status: 403 }
        );
      }

      db.settings.adminPasswordHash = hashPassword(newPassword);
      await saveDb(db);
      return NextResponse.json({ ok: true });
    }

    if (body.action === "toggle_totp") {
      const db = await getDb();
      if (!db.settings.totpSecret) {
        db.settings.totpSecret = generateTotpSecret();
      }
      db.settings.totpEnabled =
        typeof body.totpEnabled === "boolean"
          ? body.totpEnabled
          : !db.settings.totpEnabled;
      await saveDb(db);
      return NextResponse.json({
        ok: true,
        totpEnabled: db.settings.totpEnabled,
        totpSecret: db.settings.totpSecret,
        currentDemoCode: generateTotpCode(db.settings.totpSecret),
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Update failed", 400);
  }
}

export async function DELETE(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "admin") {
    return NextResponse.json(
      { error: "Forbidden on this host surface." },
      { status: 403 }
    );
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ADMIN_SESSION_COOKIE);
  res.cookies.delete(LEGACY_SESSION_COOKIE);
  return res;
}

