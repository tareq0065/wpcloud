import { NextRequest, NextResponse } from "next/server.js";
import { ZodError } from "zod";
import { evaluateUserRenewal, type UserRecord } from "@wpcloud/shared";
import {
  ADMIN_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  verifyAdminSessionToken,
  verifyUserSessionToken,
} from "./auth-core.ts";
import {
  classifySurface,
  type RequestSurface,
  type SurfaceClassification,
} from "./surface.ts";
import {
  evaluateCustomerLoginEligibility,
  getUserById,
  type Actor,
  type PanelDatabase,
  type PanelSettings,
} from "./store.ts";

export type AdminActor = Extract<Actor, { role: "admin" }>;
export type CustomerActor = Extract<Actor, { role: "customer" }>;

export type RenewalStatus = "active" | "expiring_soon" | "expired" | "suspended";

export type SanitizedUser = Omit<
  UserRecord,
  "passwordHash" | "resetTokenHash" | "resetTokenExpiresAt"
>;

export interface EnrichedUser extends SanitizedUser {
  siteCount: number;
  mailDomainCount: number;
  mailboxCount: number;
  renewalStatus: RenewalStatus;
}

export type SanitizedAdminSettings = Omit<
  PanelSettings,
  "adminPasswordHash" | "totpSecret"
>;

export function getSurfaceClassificationFromRequest(
  req: NextRequest
): SurfaceClassification {
  return classifySurface({
    surfaceHeader: req.headers.get("x-wpcloud-surface"),
    webmailDomainHeader: req.headers.get("x-wpcloud-webmail-domain"),
    host: req.headers.get("host"),
    pathname: req.nextUrl.pathname,
    searchDomain: req.nextUrl.searchParams.get("domain"),
    referer: req.headers.get("referer"),
    hasAdminCookie: Boolean(req.cookies.get(ADMIN_SESSION_COOKIE)?.value),
    hasUserCookie: Boolean(req.cookies.get(USER_SESSION_COOKIE)?.value),
    isProd: process.env.NODE_ENV === "production",
  });
}

export function getSurfaceFromRequest(req: NextRequest): RequestSurface {
  return getSurfaceClassificationFromRequest(req).surface;
}

export function isRequestHttps(req: NextRequest): boolean {
  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  return req.nextUrl.protocol === "https:" || forwardedProto === "https";
}

export function getClientIpKey(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = req.headers.get("x-real-ip")?.trim();
  return forwarded || realIp || "local";
}

export function requireAdminActor(
  req: NextRequest
): { actor: AdminActor } | { error: NextResponse } {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "admin") {
    return {
      error: NextResponse.json(
        { error: "Forbidden: admin endpoints are only accessible on the admin surface." },
        { status: 403 }
      ),
    };
  }

  const token = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  const session = verifyAdminSessionToken(token);
  if (!session) {
    return {
      error: NextResponse.json(
        { error: "Admin authentication required." },
        { status: 401 }
      ),
    };
  }

  return {
    actor: {
      role: "admin",
      id: "admin",
      username: session.sub,
    },
  };
}

export async function requireCustomerActor(
  req: NextRequest
): Promise<{ actor: CustomerActor; user: UserRecord } | { error: NextResponse }> {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return {
      error: NextResponse.json(
        { error: "Forbidden: customer endpoints are only accessible on the portal surface." },
        { status: 403 }
      ),
    };
  }

  const token = req.cookies.get(USER_SESSION_COOKIE)?.value;
  const session = verifyUserSessionToken(token);
  if (!session) {
    return {
      error: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      ),
    };
  }

  const user = await getUserById(session.sub);
  if (!user) {
    return {
      error: NextResponse.json(
        { error: "Customer account not found. Please sign in again." },
        { status: 401 }
      ),
    };
  }

  const eligibility = await evaluateCustomerLoginEligibility(user);
  if (!eligibility.allowed) {
    return {
      error: NextResponse.json(
        { error: eligibility.message, reason: eligibility.reason },
        { status: 403 }
      ),
    };
  }

  return {
    actor: {
      role: "customer",
      id: eligibility.user.id,
      email: eligibility.user.email,
    },
    user: eligibility.user,
  };
}

export async function requireScopedActor(
  req: NextRequest
): Promise<
  | { role: "admin"; actor: AdminActor }
  | { role: "customer"; actor: CustomerActor; user: UserRecord }
  | { error: NextResponse }
> {
  const surface = getSurfaceFromRequest(req);
  if (surface === "admin") {
    const res = requireAdminActor(req);
    if ("error" in res) return res;
    return { role: "admin", actor: res.actor };
  }
  if (surface === "portal") {
    const res = await requireCustomerActor(req);
    if ("error" in res) return res;
    return { role: "customer", actor: res.actor, user: res.user };
  }
  return {
    error: NextResponse.json(
      { error: "Forbidden on this host surface." },
      { status: 403 }
    ),
  };
}

export function sanitizeUser(user: UserRecord): SanitizedUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    maxSites: user.maxSites,
    storageLimitMb: user.storageLimitMb,
    storageUsedMb: user.storageUsedMb,
    storageBreakdown: user.storageBreakdown,
    storageExceeded: user.storageExceeded,
    storageLastCheckedAt: user.storageLastCheckedAt,
    billingCycleYears: user.billingCycleYears,
    renewalDate: user.renewalDate,
    autoRenew: user.autoRenew,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function computeRenewalStatus(
  user: Pick<
    UserRecord,
    "status" | "renewalDate" | "billingCycleYears" | "autoRenew"
  >,
  nowMs = Date.now()
): RenewalStatus {
  if (user.status === "suspended") {
    return "suspended";
  }

  const renewal = evaluateUserRenewal(user, nowMs);
  if (renewal.expired) {
    return "expired";
  }

  const nextMs = Date.parse(renewal.nextRenewalDate);
  if (!user.autoRenew && !Number.isNaN(nextMs)) {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    if (nextMs - nowMs <= thirtyDaysMs) {
      return "expiring_soon";
    }
  }

  return "active";
}

export function enrichUserForAdmin(
  user: UserRecord,
  db: PanelDatabase,
  nowMs = Date.now()
): EnrichedUser {
  const siteCount = db.sites.filter(
    (s) => (s.ownerId || "admin") === user.id
  ).length;
  const mailDomainCount = db.mailServer.domains.filter(
    (d) => (d.ownerId || "admin") === user.id
  ).length;
  const mailboxCount = db.mailServer.mailboxes.filter(
    (m) => (m.ownerId || "admin") === user.id
  ).length;

  return {
    ...sanitizeUser(user),
    siteCount,
    mailDomainCount,
    mailboxCount,
    renewalStatus: computeRenewalStatus(user, nowMs),
  };
}

export function sanitizeAdminSettings(
  settings: PanelSettings
): SanitizedAdminSettings {
  return {
    adminUsername: settings.adminUsername,
    totpEnabled: settings.totpEnabled,
    panelPort: settings.panelPort,
    adminerPort: settings.adminerPort,
    panelHttps: settings.panelHttps,
    vpsIpv4: settings.vpsIpv4,
    vpsIpv6: settings.vpsIpv6,
    contaboReverseDnsHostname: settings.contaboReverseDnsHostname,
    adminDomain: settings.adminDomain,
    portalDomain: settings.portalDomain,
    letsencryptEmail: settings.letsencryptEmail,
    systemFromEmail: settings.systemFromEmail,
  };
}

export function getErrorStatusCode(err: unknown, fallback = 400): number {
  if (err instanceof ZodError) {
    return 400;
  }
  if (err && typeof err === "object" && "statusCode" in err) {
    const code = Number((err as { statusCode?: unknown }).statusCode);
    if (Number.isInteger(code) && code >= 400 && code <= 599) {
      return code;
    }
  }
  return fallback;
}

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ZodError) {
    const joined = err.issues
      .map((issue) => issue.message)
      .filter(Boolean)
      .join("; ");
    return joined || fallback;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export function errorJsonResponse(
  err: unknown,
  fallbackMessage: string,
  fallbackStatus = 400
): NextResponse {
  return NextResponse.json(
    { error: getErrorMessage(err, fallbackMessage) },
    { status: getErrorStatusCode(err, fallbackStatus) }
  );
}
