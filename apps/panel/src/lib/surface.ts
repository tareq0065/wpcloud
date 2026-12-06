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
const HOST_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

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

function isSharedPanelApiRoute(pathname: string): boolean {
  return (
    pathname === "/api/overview" ||
    matchesPrefix(pathname, "/api/sites") ||
    matchesPrefix(pathname, "/api/mail") ||
    matchesPrefix(pathname, "/api/upload")
  );
}

function extractRefererPathname(referer?: string | null): string | null {
  if (!referer || typeof referer !== "string") return null;
  const trimmed = referer.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    return normalizePathname(trimmed.split(/[?#]/)[0] || "/");
  }
  try {
    const parsed = new URL(trimmed);
    return normalizePathname(parsed.pathname);
  } catch {
    return null;
  }
}

function isValidHostHeader(host: string): boolean {
  if (!host || /[\s/\\@#?]/.test(host)) return false;

  if (host.startsWith("[")) {
    const closeIdx = host.indexOf("]");
    if (closeIdx <= 1) return false;
    const ipv6Inner = host.slice(1, closeIdx);
    if (!/^[0-9a-f:]+$/i.test(ipv6Inner)) return false;
    const rest = host.slice(closeIdx + 1);
    if (rest) {
      if (!/^:\d{1,5}$/.test(rest)) return false;
      const portNum = Number(rest.slice(1));
      if (portNum < 1 || portNum > 65535) return false;
    }
    return true;
  }

  let hostPart = host;
  const colonIdx = host.indexOf(":");
  if (colonIdx !== -1) {
    if (host.indexOf(":", colonIdx + 1) !== -1) return false;
    const portStr = host.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portStr)) return false;
    const portNum = Number(portStr);
    if (portNum < 1 || portNum > 65535) return false;
    hostPart = host.slice(0, colonIdx);
  }

  if (!hostPart || hostPart.length > 253) return false;
  return hostPart.split(".").every((label) => HOST_LABEL_REGEX.test(label));
}

/**
 * Builds a safe public origin from Nginx-controlled Host and X-Forwarded-Proto headers.
 * X-Forwarded-Host is intentionally ignored because Nginx proxy configs overwrite Host
 * ($host) rather than X-Forwarded-Host. Falls back cleanly to fallbackOrigin on invalid input.
 */
export function buildPublicOrigin(params: {
  host?: string | null;
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  fallbackProtocol?: string;
  fallbackOrigin: string;
}): string {
  void params.forwardedHost;

  const rawProto = params.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  const validProto =
    rawProto === "http" || rawProto === "https"
      ? rawProto
      : params.fallbackProtocol === "http:" || params.fallbackProtocol === "https:"
        ? params.fallbackProtocol.slice(0, -1)
        : null;

  const rawHost = params.host?.split(",")[0]?.trim();
  if (rawHost && validProto && isValidHostHeader(rawHost)) {
    try {
      const parsed = new URL(`${validProto}://${rawHost}`);
      if (parsed.hostname && parsed.origin !== "null") {
        return parsed.origin;
      }
    } catch {
      // Fall back to fallbackOrigin below
    }
  }

  return params.fallbackOrigin;
}

export function classifySurface(params: {
  surfaceHeader?: string | null;
  webmailDomainHeader?: string | null;
  host?: string | null;
  pathname: string;
  searchDomain?: string | null;
  referer?: string | null;
  hasAdminCookie?: boolean;
  hasUserCookie?: boolean;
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

  if (isSharedPanelApiRoute(pathname)) {
    const refererPath = extractRefererPathname(params.referer);
    if (refererPath && matchesPrefix(refererPath, "/admin")) {
      return { surface: "admin", boundWebmailDomain: null };
    }
    if (
      refererPath &&
      (matchesPrefix(refererPath, "/dashboard") ||
        matchesPrefix(refererPath, "/sites") ||
        matchesPrefix(refererPath, "/mail-server") ||
        matchesPrefix(refererPath, "/account"))
    ) {
      return { surface: "portal", boundWebmailDomain: null };
    }
    if (params.hasAdminCookie && !params.hasUserCookie) {
      return { surface: "admin", boundWebmailDomain: null };
    }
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
    cleanPath === "/api/overview" ||
    cleanPath === "/api/dashboard"
  ) {
    return { action: "allow" };
  }

  return { action: "not_found" };
}
