import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  ADMIN_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  WEBMAIL_COOKIE_NAME,
  createAdminSessionToken,
  verifyAdminSessionToken,
  createUserSessionToken,
  verifyUserSessionToken,
  createWebmailToken,
  verifyWebmailToken,
  generatePasswordResetToken,
  hashPasswordResetToken,
} from "../src/lib/auth-core.ts";
import {
  buildPublicOrigin,
  classifySurface,
  evaluateSurfaceRoute,
} from "../src/lib/surface.ts";
import {
  applyFallbackSurfaceHeaders,
  resolvePanelBinding,
} from "../src/lib/server-binding.mjs";

test("cookie names and isolated admin vs customer token verification", () => {
  process.env.WPCLOUD_SESSION_SECRET = "test-secret-for-unit-tests-only-123456";

  assert.equal(ADMIN_SESSION_COOKIE, "wpcloud_admin_session");
  assert.equal(USER_SESSION_COOKIE, "wpcloud_user_session");
  assert.equal(WEBMAIL_COOKIE_NAME, "wpcloud_webmail_session");

  const adminToken = createAdminSessionToken("admin");
  const adminVerified = verifyAdminSessionToken(adminToken);
  assert.ok(adminVerified);
  assert.equal(adminVerified.sub, "admin");
  assert.equal(adminVerified.role, "admin");
  assert.equal(verifyUserSessionToken(adminToken), null);
  assert.equal(verifyWebmailToken(adminToken, "alpha.example"), null);

  const userToken = createUserSessionToken({
    userId: "usr_123",
    email: "Alice@Alpha.Example",
  });
  const userVerified = verifyUserSessionToken(userToken);
  assert.ok(userVerified);
  assert.equal(userVerified.sub, "usr_123");
  assert.equal(userVerified.email, "alice@alpha.example");
  assert.equal(userVerified.role, "customer");
  assert.equal(verifyAdminSessionToken(userToken), null);
  assert.equal(verifyWebmailToken(userToken, "alpha.example"), null);

  // Tampered or malformed tokens must fail cleanly
  assert.equal(verifyAdminSessionToken(`${adminToken}tamper`), null);
  assert.equal(verifyUserSessionToken(`${userToken}.extra`), null);
  assert.equal(verifyAdminSessionToken(null), null);
  assert.equal(verifyUserSessionToken(undefined), null);
});

test("expired admin, customer, and webmail tokens are rejected", (t) => {
  process.env.WPCLOUD_SESSION_SECRET = "test-secret-for-unit-tests-only-123456";

  let fakeNow = 1_700_000_000_000;
  t.mock.method(Date, "now", () => fakeNow);

  const adminToken = createAdminSessionToken("admin");
  const userToken = createUserSessionToken({
    userId: "usr_exp",
    email: "exp@alpha.example",
  });
  const webmailToken = createWebmailToken({
    email: "box@alpha.example",
    domain: "alpha.example",
    localPart: "box",
    boundDomain: "alpha.example",
  });

  assert.ok(verifyAdminSessionToken(adminToken));
  assert.ok(verifyUserSessionToken(userToken));
  assert.ok(verifyWebmailToken(webmailToken, "alpha.example"));

  // Advance past 7-day TTL
  fakeNow += 1000 * 60 * 60 * 24 * 8;
  assert.equal(verifyAdminSessionToken(adminToken), null);
  assert.equal(verifyUserSessionToken(userToken), null);
  assert.equal(verifyWebmailToken(webmailToken, "alpha.example"), null);
});

test("webmail token strictly enforces boundDomain against expectedDomain", () => {
  process.env.WPCLOUD_SESSION_SECRET = "test-secret-for-unit-tests-only-123456";

  const token = createWebmailToken({
    email: "info@alpha.example",
    domain: "alpha.example",
    localPart: "info",
    boundDomain: "alpha.example",
  });

  const ok = verifyWebmailToken(token, "alpha.example");
  assert.ok(ok);
  assert.equal(ok.email, "info@alpha.example");
  assert.equal(ok.domain, "alpha.example");
  assert.equal(ok.localPart, "info");
  assert.equal(ok.boundDomain, "alpha.example");

  assert.equal(verifyWebmailToken(token, "beta.example"), null);
  assert.equal(verifyWebmailToken(token, ""), null);
  assert.equal(verifyWebmailToken(token, null), null);
  assert.equal(verifyWebmailToken(token, undefined, true), null);

  // Token cannot be replayed across admin/customer verifiers
  assert.equal(verifyAdminSessionToken(token), null);
  assert.equal(verifyUserSessionToken(token), null);
});

test("password reset tokens generate unique hashes and verify deterministically", () => {
  const first = generatePasswordResetToken();
  const second = generatePasswordResetToken();

  assert.ok(first.rawToken.length >= 32);
  assert.notEqual(first.rawToken, first.tokenHash);
  assert.notEqual(first.rawToken, second.rawToken);
  assert.equal(first.tokenHash.length, 64);
  assert.equal(hashPasswordResetToken(first.rawToken), first.tokenHash);
  assert.notEqual(hashPasswordResetToken("wrong-token"), first.tokenHash);
});

test("evaluateSurfaceRoute enforces strict portal, webmail, and admin route boundaries", () => {
  // Portal rules
  assert.deepEqual(evaluateSurfaceRoute("portal", "/admin"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/admin/users"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/api/admin/users"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/api/overview"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/mail"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/api/webmail"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/"), {
    action: "redirect",
    target: "/dashboard",
  });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/login"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/forgot-password"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/reset-password"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/dashboard"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/sites/new"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/sites/site_1"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/mail-server"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/account"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/api/auth"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("portal", "/api/sites"), { action: "allow" });

  // Webmail rules
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/"), {
    action: "rewrite",
    target: "/mail",
  });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/mail"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/api/webmail"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/api/sites"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/admin"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/login"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/api/auth"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/api/mail"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("webmail", "/api/overview"), { action: "not_found" });

  // Admin rules
  assert.deepEqual(evaluateSurfaceRoute("admin", "/login"), {
    action: "redirect",
    target: "/admin/login",
  });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/forgot-password"), {
    action: "redirect",
    target: "/admin/login",
  });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/reset-password"), {
    action: "redirect",
    target: "/admin/login",
  });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/"), {
    action: "redirect",
    target: "/admin",
  });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/admin"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/admin/users"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/admin/sites/site_1"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/admin/users"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/sites"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/mail"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/upload"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/overview"), { action: "allow" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/dashboard"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/mail"), { action: "not_found" });
  assert.deepEqual(evaluateSurfaceRoute("admin", "/api/auth"), { action: "not_found" });
});

test("classifySurface trusts nginx headers in prod and falls back safely before SSL or in dev", () => {
  assert.deepEqual(
    classifySurface({
      surfaceHeader: "admin",
      webmailDomainHeader: "",
      host: "admin.example.com",
      pathname: "/",
      isProd: true,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );

  assert.deepEqual(
    classifySurface({
      surfaceHeader: "portal",
      webmailDomainHeader: "",
      host: "portal.example.com",
      pathname: "/admin",
      isProd: true,
    }),
    { surface: "portal", boundWebmailDomain: null }
  );

  assert.deepEqual(
    classifySurface({
      surfaceHeader: "webmail",
      webmailDomainHeader: "Alpha.Example",
      host: "webmail.alpha.example",
      pathname: "/",
      searchDomain: "beta.example",
      isProd: true,
    }),
    { surface: "webmail", boundWebmailDomain: "alpha.example" }
  );

  // In production, ?domain= must NEVER supply boundWebmailDomain when header is missing
  assert.deepEqual(
    classifySurface({
      surfaceHeader: "webmail",
      webmailDomainHeader: "",
      host: "webmail.alpha.example",
      pathname: "/",
      searchDomain: "alpha.example",
      isProd: true,
    }),
    { surface: "webmail", boundWebmailDomain: null }
  );

  // Pre-SSL production fallback on :7070 defaults to admin
  assert.deepEqual(
    classifySurface({
      surfaceHeader: null,
      webmailDomainHeader: null,
      host: "203.0.113.10:7070",
      pathname: "/",
      isProd: true,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );

  // Dev localhost classification
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/admin/users",
      isProd: false,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/mail",
      searchDomain: "alpha.example",
      isProd: false,
    }),
    { surface: "webmail", boundWebmailDomain: "alpha.example" }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/dashboard",
      isProd: false,
    }),
    { surface: "portal", boundWebmailDomain: null }
  );

  // Local dev shared API routes (/api/overview, /api/sites*, /api/mail*, /api/upload*)
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/api/overview",
      referer: "http://localhost:7070/admin",
      isProd: false,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/api/sites/site_1",
      referer: "http://localhost:7070/admin/sites/site_1",
      hasAdminCookie: true,
      hasUserCookie: true,
      isProd: false,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/api/mail",
      referer: "http://localhost:7070/mail-server",
      hasAdminCookie: true,
      hasUserCookie: false,
      isProd: false,
    }),
    { surface: "portal", boundWebmailDomain: null }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/api/overview",
      hasAdminCookie: true,
      hasUserCookie: false,
      isProd: false,
    }),
    { surface: "admin", boundWebmailDomain: null }
  );
  assert.deepEqual(
    classifySurface({
      host: "localhost:7070",
      pathname: "/api/upload",
      hasAdminCookie: true,
      hasUserCookie: true,
      isProd: false,
    }),
    { surface: "portal", boundWebmailDomain: null }
  );

  // Production strictly trusts ONLY X-WPCloud-Surface even if referer/cookies suggest admin
  assert.deepEqual(
    classifySurface({
      surfaceHeader: "portal",
      host: "portal.example.com",
      pathname: "/api/overview",
      referer: "https://admin.example.com/admin",
      hasAdminCookie: true,
      hasUserCookie: false,
      isProd: true,
    }),
    { surface: "portal", boundWebmailDomain: null }
  );
});

test("buildPublicOrigin ignores X-Forwarded-Host and rejects degenerate hosts without throwing", () => {
  assert.equal(
    buildPublicOrigin({
      host: "portal.example.com",
      forwardedHost: "attacker.example",
      forwardedProto: "https",
      fallbackProtocol: "http:",
      fallbackOrigin: "http://127.0.0.1:7070",
    }),
    "https://portal.example.com"
  );

  assert.equal(
    buildPublicOrigin({
      host: "203.0.113.10:7070",
      forwardedProto: null,
      fallbackProtocol: "https:",
      fallbackOrigin: "https://127.0.0.1:7070",
    }),
    "https://203.0.113.10:7070"
  );

  assert.equal(
    buildPublicOrigin({
      host: "[::1]:7070",
      forwardedProto: "http",
      fallbackProtocol: "http:",
      fallbackOrigin: "http://127.0.0.1:7070",
    }),
    "http://[::1]:7070"
  );

  for (const badHost of [
    "...",
    "-",
    "a..b",
    "-bad.example",
    "user@attacker.example",
    ":7070",
    "portal.example.com:99999",
    "portal.example.com/evil",
  ]) {
    assert.equal(
      buildPublicOrigin({
        host: badHost,
        forwardedProto: "https",
        fallbackProtocol: "http:",
        fallbackOrigin: "http://127.0.0.1:7070",
      }),
      "http://127.0.0.1:7070"
    );
  }

  assert.equal(
    buildPublicOrigin({
      host: "portal.example.com",
      forwardedProto: "javascript",
      fallbackProtocol: "https:",
      fallbackOrigin: "https://127.0.0.1:7070",
    }),
    "https://portal.example.com"
  );
});

test("resolvePanelBinding stays on 0.0.0.0 fallback until config, nginx vhost, and LE cert all exist", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-server-bind-"));
  const leDir = path.join(tmpRoot, "letsencrypt-live");

  try {
    // 1. Fresh install without config/nginx/cert -> 0.0.0.0 fallback
    const b1 = resolvePanelBinding({ wpcloudRoot: tmpRoot, letsencryptLiveDir: leDir });
    assert.equal(b1.hostname, "0.0.0.0");
    assert.equal(b1.behindNginx, false);

    // 2. config.json has adminDomain, but nginx vhost & LE cert missing -> 0.0.0.0 fallback
    await fs.mkdir(path.join(tmpRoot, "config"), { recursive: true });
    await fs.writeFile(
      path.join(tmpRoot, "config", "config.json"),
      JSON.stringify({ adminDomain: "admin.example.com", panelHttps: true }),
      "utf8"
    );
    const b2 = resolvePanelBinding({ wpcloudRoot: tmpRoot, letsencryptLiveDir: leDir });
    assert.equal(b2.hostname, "0.0.0.0");
    assert.equal(b2.behindNginx, false);

    // 3. Nginx vhost exists, LE cert still missing -> 0.0.0.0 fallback
    await fs.mkdir(path.join(tmpRoot, "nginx", "sites"), { recursive: true });
    await fs.writeFile(
      path.join(tmpRoot, "nginx", "sites", "01-wpcloud-admin.conf"),
      "# vhost",
      "utf8"
    );
    const b3 = resolvePanelBinding({ wpcloudRoot: tmpRoot, letsencryptLiveDir: leDir });
    assert.equal(b3.hostname, "0.0.0.0");
    assert.equal(b3.behindNginx, false);

    // 4. All three present -> safe to bind 127.0.0.1 over plain HTTP behind Nginx
    await fs.mkdir(path.join(leDir, "admin.example.com"), { recursive: true });
    await fs.writeFile(
      path.join(leDir, "admin.example.com", "fullchain.pem"),
      "CERT",
      "utf8"
    );
    const b4 = resolvePanelBinding({ wpcloudRoot: tmpRoot, letsencryptLiveDir: leDir });
    assert.equal(b4.hostname, "127.0.0.1");
    assert.equal(b4.useHttps, false);
    assert.equal(b4.behindNginx, true);
    assert.equal(b4.adminDomain, "admin.example.com");

    // 5. Invalid adminDomain path traversal guard -> 0.0.0.0 fallback
    await fs.writeFile(
      path.join(tmpRoot, "config", "config.json"),
      JSON.stringify({ adminDomain: "../etc/passwd" }),
      "utf8"
    );
    const b5 = resolvePanelBinding({ wpcloudRoot: tmpRoot, letsencryptLiveDir: leDir });
    assert.equal(b5.hostname, "0.0.0.0");
    assert.equal(b5.behindNginx, false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("applyFallbackSurfaceHeaders strips spoofed portal/webmail headers on direct :7070 fallback in production", () => {
  // Spoofed portal header on fallback listener is overwritten to admin and webmail domain deleted
  const spoofPortalReq = {
    url: "/api/auth",
    socket: { remoteAddress: "198.51.100.42" },
    headers: {
      "x-wpcloud-surface": "portal",
      "x-wpcloud-webmail-domain": "victim.example",
    },
  };
  applyFallbackSurfaceHeaders(spoofPortalReq, { dev: false, behindNginx: false });
  assert.equal(spoofPortalReq.headers["x-wpcloud-surface"], "admin");
  assert.equal(spoofPortalReq.headers["x-wpcloud-webmail-domain"], undefined);

  // Spoofed webmail header on fallback listener is overwritten to admin
  const spoofWebmailReq = {
    url: "/api/webmail",
    socket: { remoteAddress: "198.51.100.42" },
    headers: {
      "x-wpcloud-surface": "webmail",
      "x-wpcloud-webmail-domain": "victim.example",
    },
  };
  applyFallbackSurfaceHeaders(spoofWebmailReq, { dev: false, behindNginx: false });
  assert.equal(spoofWebmailReq.headers["x-wpcloud-surface"], "admin");
  assert.equal(spoofWebmailReq.headers["x-wpcloud-webmail-domain"], undefined);

  // Behind Nginx, proxy headers are preserved
  const nginxReq = {
    url: "/dashboard",
    socket: { remoteAddress: "127.0.0.1" },
    headers: {
      "x-wpcloud-surface": "portal",
      "x-wpcloud-webmail-domain": "",
    },
  };
  applyFallbackSurfaceHeaders(nginxReq, { dev: false, behindNginx: true });
  assert.equal(nginxReq.headers["x-wpcloud-surface"], "portal");

  // Loopback /api/internal/reconcile with internal secret drops any x-wpcloud-surface so reconcile works
  const reconcileReq = {
    url: "/api/internal/reconcile",
    socket: { remoteAddress: "127.0.0.1" },
    headers: {
      "x-wpcloud-internal-secret": "secret-value",
    },
  };
  applyFallbackSurfaceHeaders(reconcileReq, { dev: false, behindNginx: false });
  assert.equal(reconcileReq.headers["x-wpcloud-surface"], undefined);
});
