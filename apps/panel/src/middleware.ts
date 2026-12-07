import { NextRequest, NextResponse } from "next/server";
import {
  buildPublicOrigin,
  classifySurface,
  evaluateSurfaceRoute,
} from "@/lib/surface";

function notFoundResponse(pathname: string): NextResponse {
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return new NextResponse("Not Found", { status: 404 });
}

export function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const surfaceHeader = req.headers.get("x-wpcloud-surface");

  // Allow direct loopback calls from server.mjs to /api/internal/reconcile
  // (never via Nginx-proxied requests that carry x-wpcloud-surface).
  if (
    pathname === "/api/internal/reconcile" &&
    !surfaceHeader &&
    Boolean(req.headers.get("x-wpcloud-internal-secret"))
  ) {
    return NextResponse.next();
  }

  const isProd = process.env.NODE_ENV === "production";
  const { surface, boundWebmailDomain } = classifySurface({
    surfaceHeader,
    webmailDomainHeader: req.headers.get("x-wpcloud-webmail-domain"),
    host: req.headers.get("host"),
    pathname,
    searchDomain: req.nextUrl.searchParams.get("domain"),
    referer: req.headers.get("referer"),
    hasAdminCookie: Boolean(req.cookies.get("wpcloud_admin_session")?.value),
    hasUserCookie: Boolean(req.cookies.get("wpcloud_user_session")?.value),
    isProd,
  });

  if (surface === "webmail" && !boundWebmailDomain && isProd) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Missing webmail domain binding." },
        { status: 403 }
      );
    }
    return new NextResponse("Forbidden: missing webmail domain binding.", {
      status: 403,
    });
  }

  const decision = evaluateSurfaceRoute(surface, pathname);

  if (decision.action === "not_found") {
    return notFoundResponse(pathname);
  }

  if (decision.action === "redirect" && decision.target) {
    const publicOrigin = buildPublicOrigin({
      host: req.headers.get("host"),
      forwardedProto: req.headers.get("x-forwarded-proto"),
      fallbackProtocol: req.nextUrl.protocol,
      fallbackOrigin: req.nextUrl.origin,
    });
    let redirectUrl: URL;
    try {
      redirectUrl = new URL(decision.target, publicOrigin);
    } catch {
      redirectUrl = new URL(decision.target, req.nextUrl.origin);
    }
    return NextResponse.redirect(redirectUrl);
  }

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-wpcloud-surface", surface);
  requestHeaders.set("x-wpcloud-webmail-domain", boundWebmailDomain ?? "");

  if (decision.action === "rewrite" && decision.target) {
    const rewriteUrl = req.nextUrl.clone();
    rewriteUrl.pathname = decision.target;
    // Behind Nginx TLS termination (X-Forwarded-Proto: https -> http://127.0.0.1:<port>),
    // Next.js sets req.nextUrl.protocol = "https:". Leaving "https:" causes NextResponse.rewrite
    // to attempt an HTTPS proxy back to our plain-HTTP loopback server (EPROTO / 500).
    if (surfaceHeader && rewriteUrl.protocol === "https:") {
      rewriteUrl.protocol = "http:";
    }
    return NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
  }

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
