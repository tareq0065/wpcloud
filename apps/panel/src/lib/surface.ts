export type RequestSurface = "admin" | "portal" | "webmail";

export interface SurfaceClassification {
  surface: RequestSurface;
  boundWebmailDomain: string | null;
}

export interface SurfaceRouteDecision {
  action: "allow" | "not_found" | "redirect" | "rewrite";
  target?: string;
}

const DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function normalizeDomain(value?: string | null): string | null {
  if (!value || typeof value !== "string") return null;
  const clean = value.trim().toLowerCase();
  if (!clean || !DOMAIN_REGEX.test(clean)) return null;
  return clean;
}

function extractHostname(host?: string | null): string {
  if (!host || typeof host !== "string") return "";
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx > 1) return trimmed.slice(1, closeIdx);
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  const clean = pathname.replace(/\/+$/, "");
  return clean || "/";
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function classifySurface(params: {
  surfaceHeader?: string | null;
  webmailDomainHeader?: string | null;
  host?: string | null;
  pathname: string;
  searchDomain?: string | null;
  isProd: boolean;
}): SurfaceClassification {
  const headerSurface = (params.surfaceHeader || "").trim().toLowerCase();

  if (headerSurface === "admin") {
    return { surface: "admin", boundWebmailDomain: null };
  }
  if (headerSurface === "portal") {
    return { surface: "portal", boundWebmailDomain: null };
  }
  if (headerSurface === "webmail") {
    const headerDomain = normalizeDomain(params.webmailDomainHeader);
    return {
      surface: "webmail",
      boundWebmailDomain: params.isProd
        ? headerDomain
        : headerDomain ?? normalizeDomain(params.searchDomain),
    };
  }

  // Production requests without Nginx proxy header only arrive on the pre-SSL
  // :7070 admin fallback listener before adminDomain SSL is active.
  if (params.isProd) {
    return { surface: "admin", boundWebmailDomain: null };
  }

  const pathname = normalizePathname(params.pathname);
  const hostname = extractHostname(params.host);
  if (hostname.startsWith("webmail.")) {
    const webmailDom = normalizeDomain(hostname.slice("webmail.".length));
    if (webmailDom) {
      return { surface: "webmail", boundWebmailDomain: webmailDom };
    }
  }

  if (matchesPrefix(pathname, "/admin") || matchesPrefix(pathname, "/api/admin")) {
    return { surface: "admin", boundWebmailDomain: null };
  }

  if (matchesPrefix(pathname, "/mail") || matchesPrefix(pathname, "/api/webmail")) {
    return {
      surface: "webmail",
      boundWebmailDomain: normalizeDomain(params.searchDomain),
    };
  }

  return { surface: "portal", boundWebmailDomain: null };
}

export function evaluateSurfaceRoute(
  surface: RequestSurface,
  pathname: string
): SurfaceRouteDecision {
  const cleanPath = normalizePathname(pathname);

  if (cleanPath.startsWith("/_next/") || cleanPath === "/favicon.ico") {
    return { action: "allow" };
  }

  if (surface === "webmail") {
    if (cleanPath === "/") {
      return { action: "rewrite", target: "/mail" };
    }
    if (cleanPath === "/mail" || matchesPrefix(cleanPath, "/api/webmail")) {
      return { action: "allow" };
    }
    return { action: "not_found" };
  }

  if (surface === "admin") {
    if (cleanPath === "/") {
      return { action: "redirect", target: "/admin" };
    }
    if (
      cleanPath === "/login" ||
      cleanPath === "/forgot-password" ||
      cleanPath === "/reset-password"
    ) {
      return { action: "redirect", target: "/admin/login" };
    }
    if (matchesPrefix(cleanPath, "/admin")) {
      return { action: "allow" };
    }
    if (
      matchesPrefix(cleanPath, "/api/admin") ||
      matchesPrefix(cleanPath, "/api/sites") ||
      matchesPrefix(cleanPath, "/api/mail") ||
      matchesPrefix(cleanPath, "/api/upload") ||
      cleanPath === "/api/overview"
    ) {
      return { action: "allow" };
    }
    return { action: "not_found" };
  }

  // portal surface
  if (cleanPath === "/") {
    return { action: "redirect", target: "/dashboard" };
  }

  if (
    matchesPrefix(cleanPath, "/admin") ||
    matchesPrefix(cleanPath, "/api/admin") ||
    cleanPath === "/api/overview" ||
    matchesPrefix(cleanPath, "/mail") ||
    matchesPrefix(cleanPath, "/api/webmail")
  ) {
    return { action: "not_found" };
  }

  if (
    cleanPath === "/login" ||
    cleanPath === "/forgot-password" ||
    cleanPath === "/reset-password" ||
    matchesPrefix(cleanPath, "/dashboard") ||
    matchesPrefix(cleanPath, "/sites") ||
    matchesPrefix(cleanPath, "/mail-server") ||
    matchesPrefix(cleanPath, "/account")
  ) {
    return { action: "allow" };
  }

  if (
    matchesPrefix(cleanPath, "/api/auth") ||
    matchesPrefix(cleanPath, "/api/sites") ||
    matchesPrefix(cleanPath, "/api/mail") ||
    matchesPrefix(cleanPath, "/api/upload") ||
    matchesPrefix(cleanPath, "/api/account") ||
    cleanPath === "/api/dashboard"
  ) {
    return { action: "allow" };
  }

  return { action: "not_found" };
}
