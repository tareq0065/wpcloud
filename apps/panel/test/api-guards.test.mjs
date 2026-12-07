import test from "node:test";
import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import module from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NextRequest } from "next/server.js";
import { NginxSiteOptionsSchema, PhpPoolOptionsSchema } from "@wpcloud/shared";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PANEL_SRC_DIR = path.resolve(__dirname, "..", "src");

function resolveCandidate(basePath) {
  const candidates = [
    basePath,
    basePath + ".ts",
    basePath + ".tsx",
    basePath + ".mjs",
    basePath + ".js",
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.js"),
  ];
  for (const c of candidates) {
    try {
      if (fsSync.statSync(c).isFile()) {
        return pathToFileURL(c).href;
      }
    } catch {}
  }
  return null;
}

// Register an ESM resolve hook so Next.js route files using `@/...`, `"next/server"`,
// and extensionless relative TS imports run directly inside `node --test`.
if (typeof module.registerHooks === "function") {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") {
        return nextResolve("next/server.js", context);
      }
      if (specifier.startsWith("@/")) {
        const resolved = resolveCandidate(
          path.join(PANEL_SRC_DIR, specifier.slice(2))
        );
        if (resolved) {
          return { url: resolved, shortCircuit: true };
        }
      }
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL &&
        context.parentURL.startsWith(pathToFileURL(PANEL_SRC_DIR).href)
      ) {
        try {
          return nextResolve(specifier, context);
        } catch (err) {
          const parentDir = path.dirname(fileURLToPath(context.parentURL));
          const resolved = resolveCandidate(path.resolve(parentDir, specifier));
          if (resolved) {
            return { url: resolved, shortCircuit: true };
          }
          throw err;
        }
      }
      return nextResolve(specifier, context);
    },
  });
} else {
  const loaderSource = `
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PANEL_SRC_DIR = ${JSON.stringify(PANEL_SRC_DIR)};

function resolveCandidate(basePath) {
  const candidates = [
    basePath,
    basePath + ".ts",
    basePath + ".tsx",
    basePath + ".mjs",
    basePath + ".js",
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.js"),
  ];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) {
        return pathToFileURL(c).href;
      }
    } catch {}
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return nextResolve("next/server.js", context);
  }
  if (specifier.startsWith("@/")) {
    const resolved = resolveCandidate(path.join(PANEL_SRC_DIR, specifier.slice(2)));
    if (resolved) {
      return { url: resolved, shortCircuit: true };
    }
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL &&
    context.parentURL.startsWith(pathToFileURL(PANEL_SRC_DIR).href)
  ) {
    try {
      return await nextResolve(specifier, context);
    } catch (err) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const resolved = resolveCandidate(path.resolve(parentDir, specifier));
      if (resolved) {
        return { url: resolved, shortCircuit: true };
      }
      throw err;
    }
  }
  return nextResolve(specifier, context);
}
`;
  module.register(
    `data:text/javascript;base64,${Buffer.from(loaderSource).toString("base64")}`,
    pathToFileURL(__filename)
  );
}

const {
  ADMIN_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  WEBMAIL_COOKIE_NAME,
  createAdminSessionToken,
  createUserSessionToken,
  createWebmailToken,
  generateTotpCode,
  verifyPassword,
} = await import("../src/lib/auth-core.ts");

const {
  requireAdminActor,
  requireCustomerActor,
  requireScopedActor,
} = await import("../src/lib/request-actor.ts");

const {
  addMailDomain,
  createMailbox,
  createNewWordPressSite,
  createUser,
  getActorUploadDir,
  getDb,
  resetStoreForTests,
  saveDb,
  updateUser,
} = await import("../src/lib/store.ts");

const adminAuthRoute = await import("../src/app/api/admin/auth/route.ts");
const adminUsersRoute = await import("../src/app/api/admin/users/route.ts");
const adminUserByIdRoute = await import("../src/app/api/admin/users/[id]/route.ts");
const internalReconcileRoute = await import("../src/app/api/internal/reconcile/route.ts");
const customerAuthRoute = await import("../src/app/api/auth/route.ts");
const resetRequestRoute = await import("../src/app/api/auth/reset-request/route.ts");
const resetConfirmRoute = await import("../src/app/api/auth/reset-confirm/route.ts");
const accountRoute = await import("../src/app/api/account/route.ts");
const overviewRoute = await import("../src/app/api/overview/route.ts");
const sitesRoute = await import("../src/app/api/sites/route.ts");
const siteByIdRoute = await import("../src/app/api/sites/[id]/route.ts");
const mailRoute = await import("../src/app/api/mail/route.ts");
const uploadRoute = await import("../src/app/api/upload/route.ts");
const webmailRoute = await import("../src/app/api/webmail/route.ts");

const ADMIN_PASS = "test-admin-password-123";
const SESSION_SECRET = "test-session-secret-for-api-guards-0001";

async function withTestEnv(fn) {
  const prevRoot = process.env.WPCLOUD_ROOT;
  const prevDryRun = process.env.WPCLOUD_DRY_RUN;
  const prevIpv4 = process.env.WPCLOUD_VPS_IPV4;
  const prevPass = process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD;
  const prevSecret = process.env.WPCLOUD_SESSION_SECRET;
  const prevEnv = process.env.NODE_ENV;

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-api-test-"));
  process.env.WPCLOUD_ROOT = tmpRoot;
  process.env.WPCLOUD_DRY_RUN = "1";
  process.env.WPCLOUD_VPS_IPV4 = "203.0.113.10";
  process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD = ADMIN_PASS;
  process.env.WPCLOUD_SESSION_SECRET = SESSION_SECRET;
  resetStoreForTests();

  try {
    await fn(tmpRoot);
  } finally {
    resetStoreForTests();
    process.env.NODE_ENV = prevEnv;
    if (prevRoot === undefined) delete process.env.WPCLOUD_ROOT;
    else process.env.WPCLOUD_ROOT = prevRoot;
    if (prevDryRun === undefined) delete process.env.WPCLOUD_DRY_RUN;
    else process.env.WPCLOUD_DRY_RUN = prevDryRun;
    if (prevIpv4 === undefined) delete process.env.WPCLOUD_VPS_IPV4;
    else process.env.WPCLOUD_VPS_IPV4 = prevIpv4;
    if (prevPass === undefined) delete process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD;
    else process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD = prevPass;
    if (prevSecret === undefined) delete process.env.WPCLOUD_SESSION_SECRET;
    else process.env.WPCLOUD_SESSION_SECRET = prevSecret;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

function makeReq(urlPath, options = {}) {
  const {
    method = "GET",
    surface,
    webmailDomain,
    cookies = {},
    json,
    formData,
    headers = {},
  } = options;

  const h = new Headers(headers);
  if (surface !== undefined) {
    h.set("x-wpcloud-surface", surface);
  }
  if (webmailDomain !== undefined) {
    h.set("x-wpcloud-webmail-domain", webmailDomain);
  }
  const cookiePairs = Object.entries(cookies).filter(
    ([, v]) => v !== undefined && v !== null && v !== ""
  );
  if (cookiePairs.length > 0) {
    h.set(
      "cookie",
      cookiePairs.map(([k, v]) => `${k}=${v}`).join("; ")
    );
  }

  let body;
  if (json !== undefined) {
    h.set("content-type", "application/json");
    body = JSON.stringify(json);
  } else if (formData !== undefined) {
    body = formData;
  }

  const fullUrl = urlPath.startsWith("http")
    ? urlPath
    : `https://panel.example.com${urlPath}`;
  return new NextRequest(fullUrl, {
    method,
    headers: h,
    body,
  });
}

function extractCookieValue(res, cookieName) {
  const c = res.cookies.get(cookieName);
  return c?.value ?? null;
}

test("request-actor enforces surface boundaries, cookie isolation, and active/non-expired customer checks", async () => {
  await withTestEnv(async () => {
    const activeUser = await createUser({
      email: "active@example.com",
      name: "Active Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const expiredUser = await createUser({
      email: "expired@example.com",
      name: "Expired Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
      renewalDate: "2024-05-01T00:00:00.000Z",
      autoRenew: false,
    });
    const suspendedUser = await createUser({
      email: "suspended@example.com",
      name: "Suspended Customer",
      password: "Password123!",
      status: "suspended",
      maxSites: 2,
      storageLimitGb: 5,
    });

    const adminToken = createAdminSessionToken("admin");
    const activeToken = createUserSessionToken({
      userId: activeUser.id,
      email: activeUser.email,
    });
    const expiredToken = createUserSessionToken({
      userId: expiredUser.id,
      email: expiredUser.email,
    });
    const suspendedToken = createUserSessionToken({
      userId: suspendedUser.id,
      email: suspendedUser.email,
    });

    // Valid admin on admin surface
    const okAdmin = requireAdminActor(
      makeReq("/api/overview", {
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
      })
    );
    assert.equal(okAdmin.actor.role, "admin");

    // Admin rejected on portal or webmail surface
    const adminOnPortal = requireAdminActor(
      makeReq("/api/admin/users", {
        surface: "portal",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
      })
    );
    assert.equal(adminOnPortal.error.status, 403);

    // Customer cookie stuffed into ADMIN_SESSION_COOKIE fails
    const custInAdminCookie = requireAdminActor(
      makeReq("/api/admin/users", {
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: activeToken },
      })
    );
    assert.equal(custInAdminCookie.error.status, 401);

    // Valid active customer on portal surface
    const okCustomer = await requireCustomerActor(
      makeReq("/api/overview", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: activeToken },
      })
    );
    assert.equal(okCustomer.actor.role, "customer");
    assert.equal(okCustomer.actor.id, activeUser.id);

    // Expired customer blocked with 403 and contact-admin message
    const blockedExpired = await requireCustomerActor(
      makeReq("/api/overview", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: expiredToken },
      })
    );
    assert.equal(blockedExpired.error.status, 403);
    const expiredBody = await blockedExpired.error.json();
    assert.equal(expiredBody.reason, "expired");
    assert.match(expiredBody.error, /2024-05-01/);
    assert.match(expiredBody.error, /administrator/i);

    // Suspended customer blocked with 403
    const blockedSuspended = await requireCustomerActor(
      makeReq("/api/overview", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: suspendedToken },
      })
    );
    assert.equal(blockedSuspended.error.status, 403);
    assert.equal((await blockedSuspended.error.json()).reason, "suspended");

    // Admin cookie cannot authenticate on portal via requireScopedActor
    const adminCookieOnPortal = await requireScopedActor(
      makeReq("/api/overview", {
        surface: "portal",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
      })
    );
    assert.equal(adminCookieOnPortal.error.status, 401);

    // Customer cookie cannot authenticate on admin via requireScopedActor
    const custCookieOnAdmin = await requireScopedActor(
      makeReq("/api/overview", {
        surface: "admin",
        cookies: { [USER_SESSION_COOKIE]: activeToken },
      })
    );
    assert.equal(custCookieOnAdmin.error.status, 401);

    // Webmail surface rejected by requireScopedActor
    const webmailScoped = await requireScopedActor(
      makeReq("/api/overview", {
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
      })
    );
    assert.equal(webmailScoped.error.status, 403);
  });
});

test("admin auth, settings sync, TOTP, user lifecycle, and internal reconcile routes work cleanly", async () => {
  await withTestEnv(async (tmpRoot) => {
    // Customer account cannot sign in via admin auth
    await createUser({
      email: "customer@example.com",
      name: "Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
    });

    const custAttemptAdmin = await adminAuthRoute.POST(
      makeReq("/api/admin/auth", {
        method: "POST",
        surface: "admin",
        json: { username: "customer@example.com", password: "Password123!" },
      })
    );
    assert.equal(custAttemptAdmin.status, 401);

    // Admin login succeeds
    const loginRes = await adminAuthRoute.POST(
      makeReq("/api/admin/auth", {
        method: "POST",
        surface: "admin",
        json: { username: "admin", password: ADMIN_PASS },
      })
    );
    assert.equal(loginRes.status, 200);
    const adminCookie = extractCookieValue(loginRes, ADMIN_SESSION_COOKIE);
    assert.ok(adminCookie);

    const sessionRes = await adminAuthRoute.GET(
      makeReq("/api/admin/auth", {
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
      })
    );
    const sessionData = await sessionRes.json();
    assert.equal(sessionData.authenticated, true);
    assert.equal(sessionData.role, "admin");
    assert.equal(sessionData.username, "admin");

    // Update settings persists to DB + config/config.json and omits adminPasswordHash
    const updateSettingsRes = await adminAuthRoute.PUT(
      makeReq("/api/admin/auth", {
        method: "PUT",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          action: "update_settings",
          vpsIpv4: "203.0.113.20",
          adminDomain: "admin.example.com",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
          systemFromEmail: "noreply@example.com",
          contaboReverseDnsHostname: "vmi.example.com",
        },
      })
    );
    assert.equal(updateSettingsRes.status, 200);
    const settingsPayload = await updateSettingsRes.json();
    assert.equal(settingsPayload.settings.adminPasswordHash, undefined);
    assert.equal(settingsPayload.settings.totpSecret, undefined);
    assert.equal(settingsPayload.settings.systemFromEmail, "noreply@example.com");

    const diskCfg = JSON.parse(
      await fs.readFile(path.join(tmpRoot, "config", "config.json"), "utf8")
    );
    assert.equal(diskCfg.adminDomain, "admin.example.com");
    assert.equal(diskCfg.portalDomain, "portal.example.com");
    assert.equal(diskCfg.letsencryptEmail, "ops@example.com");

    // Apply panel domains generates Nginx vhosts in dry-run
    const applyRes = await adminAuthRoute.PUT(
      makeReq("/api/admin/auth", {
        method: "PUT",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          action: "apply_panel_domains",
          adminDomain: "admin.example.com",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
        },
      })
    );
    assert.equal(applyRes.status, 200);
    const applyData = await applyRes.json();
    assert.equal(applyData.ok, true);
    assert.equal(applyData.panelRestartScheduled, false);
    assert.ok(applyData.sslResult);

    // Change password requires currentPassword
    const wrongCurrentRes = await adminAuthRoute.PUT(
      makeReq("/api/admin/auth", {
        method: "PUT",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          action: "change_password",
          currentPassword: "wrong-password",
          newPassword: "NewAdminPassword99!",
        },
      })
    );
    assert.equal(wrongCurrentRes.status, 403);

    const goodChangeRes = await adminAuthRoute.PUT(
      makeReq("/api/admin/auth", {
        method: "PUT",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          action: "change_password",
          currentPassword: ADMIN_PASS,
          newPassword: "NewAdminPassword99!",
        },
      })
    );
    assert.equal(goodChangeRes.status, 200);

    // Toggle TOTP and verify 2FA login flow
    const totpRes = await adminAuthRoute.PUT(
      makeReq("/api/admin/auth", {
        method: "PUT",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: { action: "toggle_totp", totpEnabled: true },
      })
    );
    const totpData = await totpRes.json();
    assert.equal(totpData.totpEnabled, true);

    const missingTotpLogin = await adminAuthRoute.POST(
      makeReq("/api/admin/auth", {
        method: "POST",
        surface: "admin",
        json: { username: "admin", password: "NewAdminPassword99!" },
      })
    );
    assert.equal(missingTotpLogin.status, 401);
    assert.equal((await missingTotpLogin.json()).requireTotp, true);

    const validTotpLogin = await adminAuthRoute.POST(
      makeReq("/api/admin/auth", {
        method: "POST",
        surface: "admin",
        json: {
          username: "admin",
          password: "NewAdminPassword99!",
          totpCode: generateTotpCode(totpData.totpSecret),
        },
      })
    );
    assert.equal(validTotpLogin.status, 200);

    // Admin Users CRUD + sanitized list + 409 delete guard
    const soonDate = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    const createRes = await adminUsersRoute.POST(
      makeReq("/api/admin/users", {
        method: "POST",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          email: "billing@example.com",
          name: "Billing User",
          password: "UserPass123!",
          maxSites: 3,
          storageLimitGb: 10,
          renewalDate: soonDate,
          autoRenew: false,
        },
      })
    );
    assert.equal(createRes.status, 201);
    const createdUser = (await createRes.json()).user;
    assert.equal(createdUser.passwordHash, undefined);
    assert.equal(createdUser.renewalStatus, "expiring_soon");

    // Admin provisions a site for billing user -> delete must return 409
    const billingSite = await createNewWordPressSite(
      {
        domain: "billing-site.example",
        siteTitle: "Billing Site",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@billing-site.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      { role: "admin", id: "admin", username: "admin" },
      createdUser.id
    );

    const listRes = await adminUsersRoute.GET(
      makeReq("/api/admin/users", {
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
      })
    );
    const listData = await listRes.json();
    const listedBilling = listData.users.find((u) => u.id === createdUser.id);
    assert.equal(listedBilling.siteCount, 1);
    assert.equal(listedBilling.passwordHash, undefined);
    assert.equal(listedBilling.resetTokenHash, undefined);

    const blockedDeleteRes = await adminUserByIdRoute.DELETE(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "DELETE",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(blockedDeleteRes.status, 409);

    // Patch actions: update, renew, generate_reset_link, set_password, reconcile_quota
    const renewRes = await adminUserByIdRoute.PATCH(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: { action: "renew", years: 2 },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(renewRes.status, 200);
    assert.equal((await renewRes.json()).user.renewalStatus, "active");

    const resetLinkRes = await adminUserByIdRoute.PATCH(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: { action: "generate_reset_link" },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(resetLinkRes.status, 200);
    const resetLinkData = await resetLinkRes.json();
    assert.match(resetLinkData.resetUrl, /https:\/\/portal\.example\.com\/reset-password\?token=/);

    const setPassRes = await adminUserByIdRoute.PATCH(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: { action: "set_password", newPassword: "TempPassword123!" },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(setPassRes.status, 200);

    const reconcileQuotaRes = await adminUserByIdRoute.PATCH(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: { action: "reconcile_quota" },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(reconcileQuotaRes.status, 200);

    // Internal reconcile rejects missing/wrong secret and proxied requests
    const noSecretRes = await internalReconcileRoute.POST(
      makeReq("/api/internal/reconcile", { method: "POST" })
    );
    assert.equal(noSecretRes.status, 403);

    const proxiedReconcileRes = await internalReconcileRoute.POST(
      makeReq("/api/internal/reconcile", {
        method: "POST",
        surface: "admin",
        headers: { "x-wpcloud-internal-secret": SESSION_SECRET },
      })
    );
    assert.equal(proxiedReconcileRes.status, 403);

    const validReconcileRes = await internalReconcileRoute.POST(
      makeReq("/api/internal/reconcile", {
        method: "POST",
        headers: { "x-wpcloud-internal-secret": SESSION_SECRET },
      })
    );
    assert.equal(validReconcileRes.status, 200);
    const recData = await validReconcileRes.json();
    assert.equal(recData.ok, true);
    assert.equal(recData.usersChecked, 2);

    // Delete billing user's site as admin -> now deleting user succeeds (200)
    const delBillingSiteRes = await siteByIdRoute.DELETE(
      makeReq(`/api/sites/${billingSite.site.id}`, {
        method: "DELETE",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
        json: {
          confirmKeyword: "DELETE",
          adminPassword: "NewAdminPassword99!",
        },
      }),
      { params: Promise.resolve({ id: billingSite.site.id }) }
    );
    assert.equal(delBillingSiteRes.status, 200);

    const okDeleteUserRes = await adminUserByIdRoute.DELETE(
      makeReq(`/api/admin/users/${createdUser.id}`, {
        method: "DELETE",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminCookie },
      }),
      { params: Promise.resolve({ id: createdUser.id }) }
    );
    assert.equal(okDeleteUserRes.status, 200);
  });
});

test("customer auth, renewal expiry block, password reset, and account pending upload cleanup", async () => {
  await withTestEnv(async () => {
    const active = await createUser({
      email: "jane@example.com",
      name: "Jane Doe",
      password: "JanePassword1!",
      maxSites: 2,
      storageLimitGb: 1,
    });
    const expired = await createUser({
      email: "late@example.com",
      name: "Late Customer",
      password: "LatePassword1!",
      maxSites: 2,
      storageLimitGb: 1,
      renewalDate: "2024-03-10T00:00:00.000Z",
      autoRenew: false,
    });

    // Admin username cannot sign in via customer /api/auth
    const adminOnPortalLogin = await customerAuthRoute.POST(
      makeReq("/api/auth", {
        method: "POST",
        surface: "portal",
        json: { email: "admin", password: ADMIN_PASS },
      })
    );
    assert.equal(adminOnPortalLogin.status, 401);

    // Expired customer gets 403 with clear message and no cookie
    const expiredLogin = await customerAuthRoute.POST(
      makeReq("/api/auth", {
        method: "POST",
        surface: "portal",
        json: { email: expired.email, password: "LatePassword1!" },
      })
    );
    assert.equal(expiredLogin.status, 403);
    assert.equal(extractCookieValue(expiredLogin, USER_SESSION_COOKIE), null);
    const expiredJson = await expiredLogin.json();
    assert.equal(expiredJson.reason, "expired");
    assert.match(expiredJson.error, /2024-03-10/);

    // Active customer signs in cleanly
    const loginRes = await customerAuthRoute.POST(
      makeReq("/api/auth", {
        method: "POST",
        surface: "portal",
        json: { email: active.email, password: "JanePassword1!" },
      })
    );
    assert.equal(loginRes.status, 200);
    const userCookie = extractCookieValue(loginRes, USER_SESSION_COOKIE);
    assert.ok(userCookie);
    const loginData = await loginRes.json();
    assert.equal(loginData.user.passwordHash, undefined);
    assert.ok(loginData.user.lastLoginAt);

    // Change password requires currentPassword
    const badChangeRes = await customerAuthRoute.PUT(
      makeReq("/api/auth", {
        method: "PUT",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: userCookie },
        json: {
          action: "change_password",
          currentPassword: "WrongPassword!",
          newPassword: "NewJanePassword2!",
        },
      })
    );
    assert.equal(badChangeRes.status, 403);

    const okChangeRes = await customerAuthRoute.PUT(
      makeReq("/api/auth", {
        method: "PUT",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: userCookie },
        json: {
          action: "change_password",
          currentPassword: "JanePassword1!",
          newPassword: "NewJanePassword2!",
        },
      })
    );
    assert.equal(okChangeRes.status, 200);

    // Reset-request returns 503 uniformly for both unknown and existing emails when mail isn't configured (no enumeration)
    const unknownResetNoMail = await resetRequestRoute.POST(
      makeReq("/api/auth/reset-request", {
        method: "POST",
        surface: "portal",
        json: { email: "nobody@example.com" },
      })
    );
    assert.equal(unknownResetNoMail.status, 503);
    const unknownNoMailData = await unknownResetNoMail.json();
    assert.equal(unknownNoMailData.mailConfigured, false);
    assert.match(unknownNoMailData.error, /administrator/i);

    const noMailRes = await resetRequestRoute.POST(
      makeReq("/api/auth/reset-request", {
        method: "POST",
        surface: "portal",
        json: { email: active.email },
      })
    );
    assert.equal(noMailRes.status, 503);
    const activeNoMailData = await noMailRes.json();
    assert.equal(activeNoMailData.mailConfigured, false);
    assert.equal(activeNoMailData.error, unknownNoMailData.error);

    // When outbound mail & sender ARE configured, both unknown and existing emails return identical generic 200 response
    const dbForMail = await getDb();
    dbForMail.mailServer.deliveryMode = "relay";
    dbForMail.mailServer.relayConfig.host = "127.0.0.1";
    dbForMail.mailServer.relayConfig.port = 1;
    dbForMail.settings.systemFromEmail = "noreply@example.com";
    await saveDb(dbForMail);

    const unknownWithMail = await resetRequestRoute.POST(
      makeReq("/api/auth/reset-request", {
        method: "POST",
        surface: "portal",
        json: { email: "nobody@example.com" },
      })
    );
    assert.equal(unknownWithMail.status, 200);
    assert.equal(
      (await unknownWithMail.json()).message,
      "If an account exists for that email, a password reset link has been sent."
    );

    const activeWithMail = await resetRequestRoute.POST(
      makeReq("/api/auth/reset-request", {
        method: "POST",
        surface: "portal",
        json: { email: active.email },
      })
    );
    assert.equal(activeWithMail.status, 200);
    assert.equal(
      (await activeWithMail.json()).message,
      "If an account exists for that email, a password reset link has been sent."
    );

    // Admin generates one-time reset link -> customer confirms -> token cannot be reused
    const adminToken = createAdminSessionToken("admin");
    const genRes = await adminUserByIdRoute.PATCH(
      makeReq(`/api/admin/users/${active.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
        json: { action: "generate_reset_link" },
      }),
      { params: Promise.resolve({ id: active.id }) }
    );
    const resetUrl = (await genRes.json()).resetUrl;
    const rawToken = new URL(resetUrl, "https://portal.example.com").searchParams.get("token");
    assert.ok(rawToken);

    const confirmRes = await resetConfirmRoute.POST(
      makeReq("/api/auth/reset-confirm", {
        method: "POST",
        surface: "portal",
        json: { token: rawToken, newPassword: "ResetJanePassword3!" },
      })
    );
    assert.equal(confirmRes.status, 200);

    const replayConfirmRes = await resetConfirmRoute.POST(
      makeReq("/api/auth/reset-confirm", {
        method: "POST",
        surface: "portal",
        json: { token: rawToken, newPassword: "AnotherPassword4!" },
      })
    );
    assert.equal(replayConfirmRes.status, 400);

    const db = await getDb();
    const updatedUser = db.users.find((u) => u.id === active.id);
    assert.equal(
      verifyPassword("ResetJanePassword3!", updatedUser.passwordHash),
      true
    );

    // Account GET + DELETE pending uploads
    const uploadDir = getActorUploadDir({
      role: "customer",
      id: active.id,
      email: active.email,
    });
    await fs.mkdir(uploadDir, { recursive: true });
    await fs.writeFile(path.join(uploadDir, "backup.zip"), "dummy-zip-bytes");

    const accGet = await accountRoute.GET(
      makeReq("/api/account", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: userCookie },
      })
    );
    assert.equal(accGet.status, 200);
    const accData = await accGet.json();
    assert.equal(accData.user.passwordHash, undefined);
    assert.equal(accData.pendingUploads.files.length, 1);
    assert.equal(accData.limits.maxSites, 2);
    assert.equal(accData.renewal.status, "active");

    const accDel = await accountRoute.DELETE(
      makeReq("/api/account", {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: userCookie },
      })
    );
    assert.equal(accDel.status, 200);
    assert.equal((await accDel.json()).pendingUploads.files.length, 0);
  });
});

test("scoped overview, sites, mail, and chunked upload quota/path-traversal guards", async () => {
  await withTestEnv(async () => {
    const alice = await createUser({
      email: "alice@example.com",
      name: "Alice",
      password: "AlicePassword1!",
      maxSites: 2,
      storageLimitGb: 1, // 1024 MB; we'll shrink to 1 MB for byte-level upload tests
    });
    const bob = await createUser({
      email: "bob@example.com",
      name: "Bob",
      password: "BobPassword1!",
      maxSites: 2,
      storageLimitGb: 2,
    });

    const adminActor = { role: "admin", id: "admin", username: "admin" };
    const aliceActor = { role: "customer", id: alice.id, email: alice.email };
    const bobActor = { role: "customer", id: bob.id, email: bob.email };

    const adminToken = createAdminSessionToken("admin");
    const aliceToken = createUserSessionToken({
      userId: alice.id,
      email: alice.email,
    });
    const bobToken = createUserSessionToken({
      userId: bob.id,
      email: bob.email,
    });

    // Seed admin and bob resources plus relay secrets
    const db = await getDb();
    db.mailServer.relayConfig.username = "secret-smtp-user";
    db.mailServer.relayConfig.password = "secret-smtp-pass";

    const adminSite = await createNewWordPressSite(
      {
        domain: "admin-core.example",
        siteTitle: "Admin Core",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@admin-core.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      adminActor
    );
    const aliceSite = await createNewWordPressSite(
      {
        domain: "alice-wp.example",
        siteTitle: "Alice WP",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@alice-wp.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      aliceActor
    );
    const bobDomain = await addMailDomain("bob-mail.example", bobActor);
    const bobMailbox = await createMailbox(
      {
        domainId: bobDomain.id,
        localPart: "bob",
        displayName: "Bob",
        password: "MailPassword123!",
        quotaMb: 256,
      },
      bobActor
    );

    // Overview scoping: customer gets zero server internals or other users' resources
    const custOverviewRes = await overviewRoute.GET(
      makeReq("/api/overview", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
      })
    );
    assert.equal(custOverviewRes.status, 200);
    const custOverview = await custOverviewRes.json();
    assert.equal(custOverview.role, "customer");
    assert.equal(custOverview.metrics, undefined);
    assert.equal(custOverview.auditLog, undefined);
    assert.equal(custOverview.externalNginx, undefined);
    assert.equal(custOverview.users, undefined);
    assert.equal(custOverview.settings, undefined);
    assert.equal(custOverview.mailServer.relayConfig, undefined);
    assert.deepEqual(
      custOverview.sites.map((s) => s.domain),
      ["alice-wp.example"]
    );
    assert.equal(custOverview.mailServer.domains.length, 0);
    assert.equal(custOverview.mailServer.mailboxes.length, 0);

    // Admin overview sees full server internals + sanitized users
    const admOverviewRes = await overviewRoute.GET(
      makeReq("/api/overview", {
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
      })
    );
    assert.equal(admOverviewRes.status, 200);
    const admOverview = await admOverviewRes.json();
    assert.equal(admOverview.role, "admin");
    assert.ok(admOverview.metrics);
    assert.ok(admOverview.auditLog);
    assert.ok(admOverview.externalNginx);
    assert.equal(admOverview.users[0].passwordHash, undefined);

    // Customer site POST enforces caps, forces ownerId, and enforces maxSites (403)
    const overCapSiteRes = await sitesRoute.POST(
      makeReq("/api/sites", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: {
          domain: "alice-cap.example",
          siteTitle: "Cap Test",
          wpAdminUser: "wpadmin",
          wpAdminEmail: "admin@alice-cap.example",
          ownerId: bob.id,
          phpOptions: { memoryLimitMb: 2048 },
        },
      })
    );
    assert.equal(overCapSiteRes.status, 400);

    const aliceSecondSiteRes = await sitesRoute.POST(
      makeReq("/api/sites", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: {
          domain: "alice-two.example",
          siteTitle: "Alice Two",
          wpAdminUser: "wpadmin",
          wpAdminEmail: "admin@alice-two.example",
          ownerId: bob.id, // must be forced to alice.id
        },
      })
    );
    assert.equal(aliceSecondSiteRes.status, 200);
    const aliceSecondSite = (await aliceSecondSiteRes.json()).site;
    assert.equal(aliceSecondSite.ownerId, alice.id);

    const aliceThirdSiteRes = await sitesRoute.POST(
      makeReq("/api/sites", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: {
          domain: "alice-three.example",
          siteTitle: "Alice Three",
          wpAdminUser: "wpadmin",
          wpAdminEmail: "admin@alice-three.example",
        },
      })
    );
    assert.equal(aliceThirdSiteRes.status, 403);

    // Disable & re-enable own site using customer password (and clean up alice-two.example)
    const disableRes = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${aliceSecondSite.id}`, {
        method: "PATCH",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: {
          action: "disable",
          confirmKeyword: "DISABLE",
          password: "AlicePassword1!",
        },
      }),
      { params: Promise.resolve({ id: aliceSecondSite.id }) }
    );
    assert.equal(disableRes.status, 200);
    assert.equal((await disableRes.json()).site.status, "disabled");

    const enableRes = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${aliceSecondSite.id}`, {
        method: "PATCH",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { action: "enable" },
      }),
      { params: Promise.resolve({ id: aliceSecondSite.id }) }
    );
    assert.equal(enableRes.status, 200);
    assert.equal((await enableRes.json()).site.status, "running");

    const delSecondSiteRes = await siteByIdRoute.DELETE(
      makeReq(`/api/sites/${aliceSecondSite.id}`, {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { confirmKeyword: "DELETE", password: "AlicePassword1!" },
      }),
      { params: Promise.resolve({ id: aliceSecondSite.id }) }
    );
    assert.equal(delSecondSiteRes.status, 200);

    // Cross-tenant site access returns 403
    const bobReadsAliceRes = await siteByIdRoute.GET(
      makeReq(`/api/sites/${aliceSite.site.id}`, {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: bobToken },
      }),
      { params: Promise.resolve({ id: aliceSite.site.id }) }
    );
    assert.equal(bobReadsAliceRes.status, 403);

    const aliceDeletesAdminRes = await siteByIdRoute.DELETE(
      makeReq(`/api/sites/${adminSite.site.id}`, {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { confirmKeyword: "DELETE", password: "AlicePassword1!" },
      }),
      { params: Promise.resolve({ id: adminSite.site.id }) }
    );
    assert.equal(aliceDeletesAdminRes.status, 403);

    // Customer deletes own site with own password (wrong password -> 403, right password -> 200)
    const wrongPassDelete = await siteByIdRoute.DELETE(
      makeReq(`/api/sites/${aliceSite.site.id}`, {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { confirmKeyword: "DELETE", password: "WrongPassword!" },
      }),
      { params: Promise.resolve({ id: aliceSite.site.id }) }
    );
    assert.equal(wrongPassDelete.status, 403);

    const okDeleteSite = await siteByIdRoute.DELETE(
      makeReq(`/api/sites/${aliceSite.site.id}`, {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { confirmKeyword: "DELETE", password: "AlicePassword1!" },
      }),
      { params: Promise.resolve({ id: aliceSite.site.id }) }
    );
    assert.equal(okDeleteSite.status, 200);

    // Mail route guards: admin-only actions blocked for customers, mobileconfig cross-tenant blocked
    const setupMailBlocked = await mailRoute.POST(
      makeReq("/api/mail", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { action: "setup_mail_stack" },
      })
    );
    assert.equal(setupMailBlocked.status, 403);

    const relayBlocked = await mailRoute.POST(
      makeReq("/api/mail", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { action: "update_delivery_mode", deliveryMode: "relay" },
      })
    );
    assert.equal(relayBlocked.status, 403);

    const mobileConfigForbidden = await mailRoute.GET(
      makeReq(`/api/mail?action=mobileconfig&mailboxId=${bobMailbox.id}`, {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
      })
    );
    assert.equal(mobileConfigForbidden.status, 403);

    const bobMailGet = await mailRoute.GET(
      makeReq("/api/mail", {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: bobToken },
      })
    );
    const bobMailData = await bobMailGet.json();
    assert.equal(bobMailData.mailServer.relayConfig, undefined);
    assert.deepEqual(
      bobMailData.mailServer.domains.map((d) => d.domain),
      ["bob-mail.example"]
    );

    // Customer cannot delete another tenant's mailbox or mail domain, but can delete own
    const crossDeleteMb = await mailRoute.POST(
      makeReq("/api/mail", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        json: { action: "delete_mailbox", mailboxId: bobMailbox.id },
      })
    );
    assert.equal(crossDeleteMb.status, 403);

    const bobDeleteMb = await mailRoute.POST(
      makeReq("/api/mail", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: bobToken },
        json: { action: "delete_mailbox", mailboxId: bobMailbox.id },
      })
    );
    assert.equal(bobDeleteMb.status, 200);

    const bobDeleteDom = await mailRoute.POST(
      makeReq("/api/mail", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: bobToken },
        json: { action: "delete_domain", domainId: bobDomain.id },
      })
    );
    assert.equal(bobDeleteDom.status, 200);

    // Upload guards: reject ../ and invalid extensions, enforce storage quota + clean up partials
    const traversalForm = new FormData();
    traversalForm.append("file", new Blob(["zip"]), "../evil.zip");
    traversalForm.append("fileName", "../evil.zip");
    const traversalRes = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: traversalForm,
      })
    );
    assert.equal(traversalRes.status, 400);

    const badExtForm = new FormData();
    badExtForm.append("file", new Blob(["<?php"]), "shell.php");
    badExtForm.append("fileName", "shell.php");
    const badExtRes = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: badExtForm,
      })
    );
    assert.equal(badExtRes.status, 400);

    // Set Alice's storage limit to 1 MB (1048576 bytes) to test chunked 413 guard
    await updateUser(alice.id, { storageLimitMb: 1 });

    // Single chunk > 1 MB rejected upfront with 413 without writing file
    const bigSingle = new FormData();
    bigSingle.append(
      "file",
      new Blob([Buffer.alloc(1_200_000, 65)]),
      "too-big.zip"
    );
    bigSingle.append("fileName", "too-big.zip");
    bigSingle.append("chunkIndex", "0");
    bigSingle.append("totalChunks", "1");
    const bigSingleRes = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: bigSingle,
      })
    );
    assert.equal(bigSingleRes.status, 413);
    const aliceUploadDir = getActorUploadDir(aliceActor);
    await assert.rejects(() => fs.access(path.join(aliceUploadDir, "too-big.zip")));

    // Multi-chunk upload: chunk 0 (600 KB) fits, chunk 1 (600 KB -> 1.2 MB) rejects 413 and deletes partial file
    const chunk0 = new FormData();
    chunk0.append("file", new Blob([Buffer.alloc(600_000, 65)]), "split.zip");
    chunk0.append("fileName", "split.zip");
    chunk0.append("chunkIndex", "0");
    chunk0.append("totalChunks", "2");
    const chunk0Res = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: chunk0,
      })
    );
    assert.equal(chunk0Res.status, 200);

    const chunk1 = new FormData();
    chunk1.append("file", new Blob([Buffer.alloc(600_000, 66)]), "split.zip");
    chunk1.append("fileName", "split.zip");
    chunk1.append("chunkIndex", "1");
    chunk1.append("totalChunks", "2");
    const chunk1Res = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: chunk1,
      })
    );
    assert.equal(chunk1Res.status, 413);
    await assert.rejects(() => fs.access(path.join(aliceUploadDir, "split.zip")));

    // Invalid negative totalSize is rejected with 400
    const badTotalSize = new FormData();
    badTotalSize.append("file", new Blob([Buffer.alloc(1000, 65)]), "bad-total.zip");
    badTotalSize.append("fileName", "bad-total.zip");
    badTotalSize.append("chunkIndex", "0");
    badTotalSize.append("totalChunks", "1");
    badTotalSize.append("totalSize", "-10");
    const badTotalRes = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: badTotalSize,
      })
    );
    assert.equal(badTotalRes.status, 400);

    // Multi-chunk upload passing totalSize = 800 KB (400 KB + 400 KB) within 1 MB free quota succeeds without double-counting chunk 0
    const tsChunk0 = new FormData();
    tsChunk0.append("file", new Blob([Buffer.alloc(400_000, 65)]), "total-ok.zip");
    tsChunk0.append("fileName", "total-ok.zip");
    tsChunk0.append("chunkIndex", "0");
    tsChunk0.append("totalChunks", "2");
    tsChunk0.append("totalSize", "800000");
    const tsChunk0Res = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: tsChunk0,
      })
    );
    assert.equal(tsChunk0Res.status, 200);

    const tsChunk1 = new FormData();
    tsChunk1.append("file", new Blob([Buffer.alloc(400_000, 66)]), "total-ok.zip");
    tsChunk1.append("fileName", "total-ok.zip");
    tsChunk1.append("chunkIndex", "1");
    tsChunk1.append("totalChunks", "2");
    tsChunk1.append("totalSize", "800000");
    const tsChunk1Res = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: tsChunk1,
      })
    );
    assert.equal(tsChunk1Res.status, 200);
    assert.equal(
      (await fs.stat(path.join(aliceUploadDir, "total-ok.zip"))).size,
      800_000
    );

    // Clean up total-ok.zip before testing next upload within 1 MB quota
    await fs.rm(path.join(aliceUploadDir, "total-ok.zip"), { force: true });
    const afterCleanupAccount = await accountRoute.DELETE(
      makeReq("/api/account", {
        method: "DELETE",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
      })
    );
    assert.equal(afterCleanupAccount.status, 200);

    // Upload within quota succeeds and saves inside alice's isolated folder
    const smallZip = new FormData();
    smallZip.append("file", new Blob([Buffer.alloc(200_000, 67)]), "good.zip");
    smallZip.append("fileName", "good.zip");
    smallZip.append("chunkIndex", "0");
    smallZip.append("totalChunks", "1");
    const smallRes = await uploadRoute.POST(
      makeReq("/api/upload", {
        method: "POST",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: aliceToken },
        formData: smallZip,
      })
    );
    assert.equal(smallRes.status, 200);
    const smallData = await smallRes.json();
    assert.match(smallData.savedPath, new RegExp(`/uploads/${alice.id}/good\\.zip$`));
    assert.equal((await fs.stat(path.join(aliceUploadDir, "good.zip"))).size, 200_000);
  });
});

test("webmail route strictly enforces boundDomain across login, session, messages, and send", async () => {
  await withTestEnv(async () => {
    const adminActor = { role: "admin", id: "admin", username: "admin" };
    const domA = await addMailDomain("alpha.example", adminActor);
    const domB = await addMailDomain("beta.example", adminActor);

    await createMailbox(
      {
        domainId: domA.id,
        localPart: "alice",
        displayName: "Alice",
        password: "AlphaMailPassword1!",
        quotaMb: 512,
      },
      adminActor
    );
    await createMailbox(
      {
        domainId: domB.id,
        localPart: "bob",
        displayName: "Bob",
        password: "BetaMailPassword1!",
        quotaMb: 512,
      },
      adminActor
    );

    // Missing boundDomain returns 403 domain-locked message
    const missingDomainRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=session", { surface: "webmail" })
    );
    assert.equal(missingDomainRes.status, 403);
    assert.match(
      (await missingDomainRes.json()).error,
      /Webmail is domain-locked/
    );

    // Cross-domain email rejected with 403
    const crossLoginRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        json: {
          action: "login",
          email: "bob@beta.example",
          password: "BetaMailPassword1!",
        },
      })
    );
    assert.equal(crossLoginRes.status, 403);
    assert.match(
      (await crossLoginRes.json()).error,
      /only accepts @alpha\.example accounts/
    );

    // Short localPart normalizes to boundDomain and signs in
    const goodLoginRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        json: {
          action: "login",
          email: "alice",
          password: "AlphaMailPassword1!",
        },
      })
    );
    assert.equal(goodLoginRes.status, 200);
    const alphaCookie = extractCookieValue(goodLoginRes, WEBMAIL_COOKIE_NAME);
    assert.ok(alphaCookie);

    // Session valid on alpha.example
    const alphaSessionRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=session", {
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaCookie },
      })
    );
    assert.equal(alphaSessionRes.status, 200);
    const alphaSession = await alphaSessionRes.json();
    assert.equal(alphaSession.authenticated, true);
    assert.equal(alphaSession.boundDomain, "alpha.example");
    assert.equal(alphaSession.email, "alice@alpha.example");

    // Replaying alphaCookie against beta.example fails cleanly
    const betaSessionRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=session", {
        surface: "webmail",
        webmailDomain: "beta.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaCookie },
      })
    );
    assert.equal(betaSessionRes.status, 200);
    assert.equal((await betaSessionRes.json()).authenticated, false);

    const betaMessagesRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=messages&folder=INBOX", {
        surface: "webmail",
        webmailDomain: "beta.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaCookie },
      })
    );
    assert.equal(betaMessagesRes.status, 401);

    const betaSendRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "beta.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaCookie },
        json: {
          action: "send",
          to: "anyone@example.org",
          subject: "Cross-domain attempt",
          text: "Blocked",
        },
      })
    );
    assert.equal(betaSendRes.status, 401);

    // Forged/mismatched token rejected as well
    const forgedToken = createWebmailToken({
      email: "alice@alpha.example",
      domain: "alpha.example",
      localPart: "alice",
      boundDomain: "alpha.example",
    });
    const forgedOnBeta = await webmailRoute.GET(
      makeReq("/api/webmail?action=messages", {
        surface: "webmail",
        webmailDomain: "beta.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: forgedToken },
      })
    );
    assert.equal(forgedOnBeta.status, 401);

    // I9: Non-empty bogus X-WPCloud-Surface rejected with 403, and suspended mailbox does NOT leak 403 before password verification
    const bogusSurfaceRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=session", {
        surface: "bogus",
        webmailDomain: "alpha.example",
      })
    );
    assert.equal(bogusSurfaceRes.status, 403);

    const suspMb = await createMailbox(
      {
        domainId: domA.id,
        localPart: "locked",
        displayName: "Locked",
        password: "LockedPassword1!",
        quotaMb: 256,
      },
      adminActor
    );
    const dbSusp = await getDb();
    const targetSusp = dbSusp.mailServer.mailboxes.find((m) => m.id === suspMb.id);
    targetSusp.status = "suspended";
    await saveDb(dbSusp);

    const suspWrongPass = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        json: {
          action: "login",
          email: "locked@alpha.example",
          password: "WrongPassword!",
        },
      })
    );
    assert.equal(suspWrongPass.status, 401);

    const suspValidPass = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        json: {
          action: "login",
          email: "locked@alpha.example",
          password: "LockedPassword1!",
        },
      })
    );
    assert.equal(suspValidPass.status, 403);
  });
});

test("HTTP route validation blocks wp_cli flag injection and non-finite mailbox quotaMb", async () => {
  await withTestEnv(async () => {
    const adminActor = { role: "admin", id: "admin", username: "admin" };
    const adminToken = createAdminSessionToken("admin");

    const siteRes = await createNewWordPressSite(
      {
        domain: "wpcli-guard.example",
        siteTitle: "WPCLI Guard",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@wpcli-guard.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      adminActor
    );

    const evilWpCli = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${siteRes.site.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
        json: {
          action: "wp_cli",
          operation: "search_replace",
          params: {
            fromUrl: "--require=/tmp/evil.php",
            toUrl: "https://wpcli-guard.example",
          },
        },
      }),
      { params: Promise.resolve({ id: siteRes.site.id }) }
    );
    assert.equal(evilWpCli.status, 400);

    const extraKeyWpCli = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${siteRes.site.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
        json: {
          action: "wp_cli",
          operation: "flush_cache",
          params: { extra: "--require=/tmp/evil.php" },
        },
      }),
      { params: Promise.resolve({ id: siteRes.site.id }) }
    );
    assert.equal(extraKeyWpCli.status, 400);

    const dom = await addMailDomain("quota-api.example", adminActor);
    for (const badQuota of ["NaN", "Infinity", "abc", 0, -5, 12.5]) {
      const badQuotaRes = await mailRoute.POST(
        makeReq("/api/mail", {
          method: "POST",
          surface: "admin",
          cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
          json: {
            action: "create_mailbox",
            domainId: dom.id,
            localPart: "box1",
            displayName: "Box 1",
            password: "MailPassword123!",
            quotaMb: badQuota,
          },
        })
      );
      assert.equal(badQuotaRes.status, 400);
    }

    // Admin-only assign_owner API route + customer forbidden check + sanitized quota response
    const customer = await createUser({
      email: "assignee@example.com",
      name: "Assignee",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 10,
      billingCycleYears: 1,
      autoRenew: false,
    });
    const customerToken = createUserSessionToken({
      userId: customer.id,
      email: customer.email,
    });

    const custAssignRes = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${siteRes.site.id}`, {
        method: "PATCH",
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: customerToken },
        json: { action: "assign_owner", ownerId: customer.id },
      }),
      { params: Promise.resolve({ id: siteRes.site.id }) }
    );
    assert.equal(custAssignRes.status, 403);

    const adminAssignRes = await siteByIdRoute.PATCH(
      makeReq(`/api/sites/${siteRes.site.id}`, {
        method: "PATCH",
        surface: "admin",
        cookies: { [ADMIN_SESSION_COOKIE]: adminToken },
        json: {
          action: "assign_owner",
          ownerId: customer.id,
          includeMailDomain: true,
        },
      }),
      { params: Promise.resolve({ id: siteRes.site.id }) }
    );
    assert.equal(adminAssignRes.status, 200);
    const assignBody = await adminAssignRes.json();
    assert.equal(assignBody.site.ownerId, customer.id);
    assert.equal(assignBody.targetUser.id, customer.id);
    assert.equal(assignBody.targetUser.siteCount, 1);
    assert.equal("passwordHash" in assignBody.targetUser, false);

    // Customer can now access their newly assigned site on the portal
    const custSiteGet = await siteByIdRoute.GET(
      makeReq(`/api/sites/${siteRes.site.id}`, {
        surface: "portal",
        cookies: { [USER_SESSION_COOKIE]: customerToken },
      }),
      { params: Promise.resolve({ id: siteRes.site.id }) }
    );
    assert.equal(custSiteGet.status, 200);
    const custSiteBody = await custSiteGet.json();
    assert.equal(custSiteBody.site.id, siteRes.site.id);
    assert.equal("users" in custSiteBody, false);
  });
});

test("/api/webmail supports drafts, flags, starred listing, move, delete, empty_folder, and enforces domain lock", async () => {
  await withTestEnv(async () => {
    const adminActor = { role: "admin", id: "admin", username: "admin" };
    const alphaDom = await addMailDomain("alpha.example", adminActor);
    await createMailbox(
      {
        domainId: alphaDom.id,
        localPart: "info",
        displayName: "Info",
        password: "AlphaPassword123!",
        quotaMb: 1024,
      },
      adminActor
    );

    const alphaToken = createWebmailToken({
      email: "info@alpha.example",
      domain: "alpha.example",
      localPart: "info",
      boundDomain: "alpha.example",
    });
    const wrongDomainToken = createWebmailToken({
      email: "info@beta.example",
      domain: "beta.example",
      localPart: "info",
      boundDomain: "beta.example",
    });

    // Cross-domain token must be rejected on all new actions
    for (const actionPayload of [
      { action: "save_draft", to: "x@example.org", subject: "Hack", html: "<p>Hi</p>" },
      { action: "flags", folder: "INBOX", id: "fake", flagged: true },
      { action: "move", folder: "INBOX", id: "fake", toFolder: ".Archive" },
      { action: "delete", folder: "INBOX", id: "fake" },
      { action: "empty_folder", folder: ".Trash" },
    ]) {
      const blocked = await webmailRoute.POST(
        makeReq("/api/webmail", {
          method: "POST",
          surface: "webmail",
          webmailDomain: "alpha.example",
          cookies: { [WEBMAIL_COOKIE_NAME]: wrongDomainToken },
          json: actionPayload,
        })
      );
      assert.equal(blocked.status, 401);
    }

    // 1. Save draft via multipart/form-data with attachment
    const draftForm = new FormData();
    draftForm.append("action", "save_draft");
    draftForm.append("to", "guest@example.org");
    draftForm.append("cc", "team@alpha.example");
    draftForm.append("subject", "Reservation Draft");
    draftForm.append("html", "<p>Hello <b>Guest</b></p>");
    draftForm.append(
      "attachments",
      new Blob(["Attachment payload"], { type: "text/plain" }),
      "notes.txt"
    );

    const saveDraftRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        formData: draftForm,
      })
    );
    assert.equal(saveDraftRes.status, 200);
    const saveDraftBody = await saveDraftRes.json();
    assert.ok(saveDraftBody.draftId);

    // 2. Update the draft in-place and confirm only 1 draft exists
    const updateDraftRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: {
          action: "save_draft",
          existingDraftId: saveDraftBody.draftId,
          to: "guest@example.org",
          subject: "Reservation Draft v2",
          html: "<p>Updated body</p>",
        },
      })
    );
    assert.equal(updateDraftRes.status, 200);
    const updatedDraftBody = await updateDraftRes.json();

    const draftsListRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=messages&folder=.Drafts", {
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
      })
    );
    assert.equal(draftsListRes.status, 200);
    const draftsList = await draftsListRes.json();
    assert.equal(draftsList.total, 1);
    assert.equal(draftsList.messages[0].subject, "Reservation Draft v2");

    // 3. Star the draft via `flags`, check starredCount + __STARRED__ virtual folder
    const starRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: {
          action: "flags",
          folder: ".Drafts",
          id: updatedDraftBody.draftId,
          flagged: true,
        },
      })
    );
    assert.equal(starRes.status, 200);
    const starBody = await starRes.json();
    assert.equal(starBody.updated.length, 1);
    assert.equal(starBody.updated[0].flagged, true);
    const starredId = starBody.updated[0].id;

    const sessionRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=session", {
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
      })
    );
    assert.equal(sessionRes.status, 200);
    const sessionBody = await sessionRes.json();
    assert.equal(sessionBody.starredCount, 1);

    const starredFolderRes = await webmailRoute.GET(
      makeReq("/api/webmail?action=messages&folder=__STARRED__", {
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
      })
    );
    assert.equal(starredFolderRes.status, 200);
    const starredFolder = await starredFolderRes.json();
    assert.equal(starredFolder.total, 1);

    // 4. Move to .Archive, delete to .Trash, reject empty INBOX, empty .Trash
    const moveRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: {
          action: "move",
          folder: ".Drafts",
          id: starredId,
          toFolder: ".Archive",
        },
      })
    );
    assert.equal(moveRes.status, 200);
    const moveBody = await moveRes.json();
    const archivedId = moveBody.moved[0].id;

    const deleteRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: {
          action: "delete",
          folder: ".Archive",
          id: archivedId,
        },
      })
    );
    assert.equal(deleteRes.status, 200);
    const deleteBody = await deleteRes.json();
    assert.equal(deleteBody.trashedCount, 1);

    const badEmptyRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: { action: "empty_folder", folder: "INBOX" },
      })
    );
    assert.equal(badEmptyRes.status, 400);

    const emptyTrashRes = await webmailRoute.POST(
      makeReq("/api/webmail", {
        method: "POST",
        surface: "webmail",
        webmailDomain: "alpha.example",
        cookies: { [WEBMAIL_COOKIE_NAME]: alphaToken },
        json: { action: "empty_folder", folder: ".Trash" },
      })
    );
    assert.equal(emptyTrashRes.status, 200);
    const emptyTrashBody = await emptyTrashRes.json();
    assert.equal(emptyTrashBody.deletedCount, 1);
  });
});
