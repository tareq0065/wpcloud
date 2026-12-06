import { NextRequest, NextResponse } from "next/server";
import { classifySurface, evaluateSurfaceRoute } from "@/lib/surface";

function buildPublicOrigin(req: NextRequest): string {
  const protoHeader = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const hostHeader =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim();

  const validProto = protoHeader === "http" || protoHeader === "https" ? protoHeader : null;
  const validHost =
    hostHeader && /^[a-z0-9.\[\]:-]+$/i.test(hostHeader) ? hostHeader : null;

  if (validProto && validHost) {
    return `${validProto}://${validHost}`;
  }
  if (validHost) {
    return `${req.nextUrl.protocol}//${validHost}`;
  }
  return req.nextUrl.origin;
}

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
    host: req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
    pathname,
    searchDomain: req.nextUrl.searchParams.get("domain"),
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
    const redirectUrl = new URL(decision.target, buildPublicOrigin(req));
    return NextResponse.redirect(redirectUrl);
  }

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-wpcloud-surface", surface);
  requestHeaders.set("x-wpcloud-webmail-domain", boundWebmailDomain ?? "");

  if (decision.action === "rewrite" && decision.target) {
    const rewriteUrl = req.nextUrl.clone();
    rewriteUrl.pathname = decision.target;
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
