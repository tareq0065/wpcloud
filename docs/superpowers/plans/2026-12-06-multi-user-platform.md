# WPCloud Multi-User Platform, Dual-Domain HTTPS & Domain-Locked Webmail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evolve WPCloud into a multi-user WordPress & email hosting platform with separate Let's Encrypt HTTPS Admin and Customer Portal subdomains, domain-locked `https://webmail.<domain>`, annual renewal & auto-renew controls, real storage tracking with automatic `503` maintenance mode, mandatory-only DNS records, dedicated URL routes, and a clean UI/UX overhaul — with zero downtime or disruption to existing production websites.

**Architecture:** One Next.js 16 panel (`apps/panel`) and Node.js privileged engine (`apps/agent`) backed by atomic `panel-db.json` and shared Zod/generator primitives (`packages/shared`). Nginx reverse-proxies three distinct HTTPS surfaces (`admin`, `portal`, `webmail.<domain>`) to `127.0.0.1:7070` with trusted internal headers (`X-WPCloud-Surface`, `X-WPCloud-Webmail-Domain`), while Next.js middleware and separate HMAC-signed cookies enforce strict tenant isolation.

**Tech Stack:** TypeScript, Node.js >= 22 (`node:test`), Next.js 16 (App Router), Tailwind CSS v4, Zod, Lucide React, Nginx, PHP-FPM 8.1/8.2/8.3, MariaDB, Certbot (Let's Encrypt), Postfix/Dovecot/OpenDKIM, Bash.

**Spec:** [docs/superpowers/specs/2026-12-06-multi-user-platform-design.md](../../specs/2026-12-06-multi-user-platform-design.md)

## Global Constraints

- **Zero downtime for existing production sites:** Upgrade/install scripts and database migration must never stop Nginx, PHP-FPM, or MariaDB, never touch `/etc/nginx/sites-enabled/*` or PM2, and never modify, disable, or delete existing admin WordPress sites, databases, or certificates.
- **Open-source privacy:** Never commit personal hostnames, real VPS IPs, or credentials anywhere in code, docs, tests, or scripts; use only RFC 2606/5737 placeholders (`admin.example.com`, `portal.example.com`, `example.com`, `203.0.113.10`).
- **Strict surface & tenant isolation:** Customer accounts cannot log into the admin subdomain or access `/admin/*`, `/api/admin/*`, Server & Safety Audit, global mail-stack controls, or another user's resources. Webmail at `https://webmail.<domain>` only accepts `@<domain>` mailboxes.
- **No admin lockout:** `apps/panel/server.mjs` only switches from `0.0.0.0:7070` self-signed HTTPS fallback to `127.0.0.1:7070` behind Nginx once `adminDomain` has an active Nginx vhost and an existing Let's Encrypt certificate on disk.
- **No auto-deletion on expiry/suspension:** Expired or suspended customer accounts block customer portal login with a contact-admin message; sites and mail remain intact until the admin manually removes them. User deletion is blocked (`409`) while any sites or mail domains remain owned by that user.
- **Zero native DB dependencies:** Keep `/opt/wpcloud/data/panel-db.json` with an in-process async mutex and atomic temp-file-and-rename persistence (`Node.js >= 22`).

## Review Focus

1. **Zero-downtime legacy `panel-db.json` migration:** Loading an existing pre-upgrade `panel-db.json` (no `users`, no `ownerId`, no `webmailHostname`, no panel domains) backfills `ownerId: "admin"` without touching existing site files/Nginx configs and never triggers maintenance mode on admin sites — pinned in Task 4.
2. **Cross-surface cookie & webmail domain-spoof rejection:** Customer cookies fail on admin endpoints, admin cookies fail on customer endpoints, and webmail tokens minted for `alpha.example` fail when `X-WPCloud-Webmail-Domain` is `beta.example` or missing — pinned in Task 3.
3. **Leap-year & multi-year anniversary rollover (`autoRenew`):** A customer created on `2024-02-29` with `billingCycleYears: 1` and `autoRenew: true` rolls forward cleanly to `2025-02-28`; when `autoRenew: false` and expired, login returns `403` with the contact-admin renewal message without deleting sites — pinned in Task 1 & Task 4.
4. **Maintenance Nginx config preserves ACME HTTP-01 & isolates WP files:** Generating Nginx config with `maintenanceMode: true` keeps `location ^~ /.well-known/acme-challenge/` open, keeps HTTPS redirect if SSL is enabled, returns `503` serving `maintenance.html`, omits PHP FastCGI execution, and omits the preview port block — pinned in Task 1 & Task 2.
5. **Upload path traversal, cross-tenant upload isolation & quota pre-check:** Uploads with `../` or invalid extensions, uploads exceeding remaining `storageLimitMb - storageUsedMb`, or importing another user's uploaded file are rejected before writing or provisioning — pinned in Task 4 & Task 5.

---

### Task 1: Shared Schemas, Renewal Math, Mandatory DNS & Nginx Generators (`@wpcloud/shared`)

**Files:**
- Modify: `packages/shared/src/schemas.ts`
- Modify: `packages/shared/src/generators.ts`
- Create: `packages/shared/src/renewals.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/generators.test.mjs`

**Interfaces:**
- Consumes: existing `DomainSchema`, `NginxSiteOptionsSchema`, `PhpPoolOptionsSchema`, `SiteRecord`, `MailDomainRecord`, `MailboxRecord` in `packages/shared/src/schemas.ts`.
- Produces:
  - Schemas/types in `packages/shared/src/schemas.ts`: `UserRecord`, `UserStorageBreakdown`, `CreateUserInputSchema`, `UpdateUserInputSchema`, `CustomerNginxSiteOptionsSchema` (`clientMaxBodySizeMb <= 256`, `extraDirectives` stripped to `""`), `CustomerPhpPoolOptionsSchema` (`memoryLimitMb <= 512`, `maxExecutionTime <= 300`, `maxChildren <= 10`, `uploadMaxFilesizeMb <= 256`), `ownerId` + `maintenanceReason` on `SiteRecord`, `ownerId` + `webmailHostname` + `webmailSslEnabled` on `MailDomainRecord`, `ownerId` on `MailboxRecord`, `AgentJob`, `MailServerState["syncJobs"][number]`.
  - Renewal helpers in `packages/shared/src/renewals.ts`:
    - `computeNextRenewalDate(baseIso: string, years: number): string`
    - `evaluateUserRenewal(user: Pick<UserRecord, "renewalDate" | "billingCycleYears" | "autoRenew">, nowMs?: number): { expired: boolean; rolledOver: boolean; nextRenewalDate: string }`
  - Generators in `packages/shared/src/generators.ts`:
    - `generateMaintenanceHtml(): string`
    - `generateNginxSiteConfig(params & { maintenanceMode?: boolean; maintenanceHtmlPath?: string }): string`
    - `generatePanelNginxConfig(params: { domain: string; surface: "admin" | "portal"; panelPort: number; wpcloudRoot?: string; sslEnabled: boolean }): string`
    - `generateMailAcmeNginxConfig(hostnames: string | string[], acmeWebroot: string): string`
    - `generateMailWebmailNginxConfig(params: { domain: string; mailHostname: string; webmailHostname: string; panelPort: number; acmeWebroot: string; wpcloudRoot?: string }): string`
    - Updated `buildSiteDnsInstructions(...)` (mandatory only: `A @` + `CNAME www` when `includeWww`; no `AAAA`, no mixed MX/SPF rows)
    - Updated `buildMailDomainDnsInstructions(...)` (mandatory 6 records: `A mail`, `A webmail`, `MX @`, `TXT @` SPF, `TXT <sel>._domainkey` DKIM, `TXT _dmarc`; no `PTR`).

- [ ] **Step 1: Write failing unit tests in `packages/shared/test/generators.test.mjs`**

Update the two legacy DNS tests (`buildSiteDnsInstructions` and `buildMailDomainDnsInstructions`) to assert mandatory-only output and add new tests covering:
- `generateNginxSiteConfig` with `maintenanceMode: true` (asserts `error_page 503 /__wpcloud_maintenance.html`, `return 503`, `location ^~ /.well-known/acme-challenge/`, HTTPS redirect preserved when `sslEnabled: true`, no `fastcgi_pass`, no preview port block).
- `generatePanelNginxConfig` for `"admin"` and `"portal"` (asserts `X-WPCloud-Surface "admin"` / `"portal"`, `X-WPCloud-Webmail-Domain ""`, HTTPS `/adminer/` proxy, port 80 returns `404` when `sslEnabled: false` so admin login is never served over plain HTTP).
- `generateMailWebmailNginxConfig` (asserts `server_name webmail.client.org;`, `X-WPCloud-Surface "webmail"`, `X-WPCloud-Webmail-Domain "client.org"`, SSL cert at `/etc/letsencrypt/live/mail.client.org/fullchain.pem`).
- `CustomerPhpPoolOptionsSchema` and `CustomerNginxSiteOptionsSchema` (rejects `memoryLimitMb: 1024`, `maxChildren: 20`, `clientMaxBodySizeMb: 512`; strips `extraDirectives`).
- `computeNextRenewalDate` and `evaluateUserRenewal` (verifies `2024-02-29` + 1 year → `2025-02-28`, `autoRenew: true` rolls forward past `nowMs`, `autoRenew: false` returns `{ expired: true, rolledOver: false }`).

- [ ] **Step 2: Run tests to verify failure**

Run: `npm run typecheck && node --test packages/shared/test/generators.test.mjs`
Expected: FAIL (missing exports and legacy DNS assertions failing).

- [ ] **Step 3: Implement schemas, renewal helpers, and updated generators**

- Update `packages/shared/src/schemas.ts` with `UserStorageBreakdown`, `UserRecord`, `CreateUserInputSchema`, `UpdateUserInputSchema`, `CustomerNginxSiteOptionsSchema`, `CustomerPhpPoolOptionsSchema`, and `ownerId` / `maintenanceReason` / `webmailHostname` / `webmailSslEnabled` fields.
- Create `packages/shared/src/renewals.ts` implementing `computeNextRenewalDate` (UTC calendar arithmetic clamping day-of-month to last valid day in target month) and `evaluateUserRenewal` (advances in `billingCycleYears` increments until `> nowMs` when `autoRenew` is true).
- Update `packages/shared/src/generators.ts` implementing `generateMaintenanceHtml`, `maintenanceMode` branch in `generateNginxSiteConfig`, `generatePanelNginxConfig`, `generateMailWebmailNginxConfig`, array support in `generateMailAcmeNginxConfig`, and mandatory-only `buildSiteDnsInstructions` + `buildMailDomainDnsInstructions`.
- Re-export everything from `packages/shared/src/index.ts`.

- [ ] **Step 4: Build shared package and run tests**

Run: `npx tsc -p packages/shared/tsconfig.json && node --test packages/shared/test/generators.test.mjs`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/
git commit -m "feat(shared): add multi-user schemas, renewal helpers, maintenance & dual-domain nginx generators"
```

---

### Task 2: Agent Engine — Storage Measurement, Full Reclamation, Panel Dual-Domain SSL & Mail+Webmail SAN SSL (`@wpcloud/agent`)

**Files:**
- Modify: `apps/agent/src/engine.ts`
- Test: `apps/agent/test/multiuser.test.mjs`

**Interfaces:**
- Consumes: `generateMaintenanceHtml`, `generateNginxSiteConfig`, `generatePanelNginxConfig`, `generateMailAcmeNginxConfig`, `generateMailWebmailNginxConfig`, `SiteRecord` from `@wpcloud/shared`.
- Produces on `AgentEngine`:
  - `ensureMaintenancePage(): Promise<string>` (writes `${wpcloudRoot}/nginx/snippets/maintenance.html`)
  - `writeAndReloadNginxSite(params & { maintenanceMode?: boolean }): Promise<{ configPath: string; configContent: string }>`
  - `getDirectoryDiskUsageMb(dirPath: string): Promise<number>`
  - `getDatabasesDiskUsageMb(dbNames: string[]): Promise<number>`
  - `removeSiteResources(site: SiteRecord): Promise<{ backupPath: string }>`
  - `deleteMailboxAccount(domain: string, localPart: string): Promise<void>`
  - `deleteMailDomainResources(domain: string): Promise<void>`
  - `configurePanelDomainsNginxAndSsl(params: { adminDomain: string; portalDomain: string; letsencryptEmail: string; panelPort: number; vpsIpv4?: string; attemptSsl?: boolean }): Promise<{ adminSslReady: boolean; portalSslReady: boolean; warnings: string[] }>`
  - `hasPanelDomainCert(domain: string): Promise<boolean>`
  - `issueMailHostnameSsl(domain: string, vpsIpv4?: string, panelPort?: number): Promise<void>` (now validates both `mail.<domain>` and `webmail.<domain>`, issues SAN cert `--expand --cert-name mail.<domain> -d mail.<domain> -d webmail.<domain>`, writes HTTPS webmail proxy vhost, reloads Nginx, syncs Dovecot/Postfix SNI).

- [ ] **Step 1: Write failing tests in `apps/agent/test/multiuser.test.mjs`**

Tests using `new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true })`:
- `ensureMaintenancePage` & `writeAndReloadNginxSite({ ..., maintenanceMode: true })` writes `nginx/snippets/maintenance.html` and a `503` maintenance vhost while preserving `/.well-known/acme-challenge/`.
- `getDirectoryDiskUsageMb` accurately reports non-zero MB for a directory with files and `0` for a missing directory.
- `removeSiteResources` writes a pre-delete snapshot under `backups/<domain>/`, removes `nginx/sites/<domain>.conf`, `php/<ver>/<domain>.conf`, and `sites/<domain>/`.
- `deleteMailboxAccount` removes the matching email line from `mail/users.passwd` and deletes `mail/<domain>/<localPart>/`; `deleteMailDomainResources` removes DKIM keys, `nginx/sites/mail.<domain>.conf`, and `mail/<domain>/`.
- `configurePanelDomainsNginxAndSsl` rejects identical `adminDomain === portalDomain`, writes `01-wpcloud-admin.conf` and `02-wpcloud-portal.conf` with `X-WPCloud-Surface` headers, and leaves existing site vhosts untouched.
- `issueMailHostnameSsl` writes `nginx/sites/mail.<domain>.conf` containing `webmail.<domain>`, `X-WPCloud-Surface "webmail"`, and `X-WPCloud-Webmail-Domain "<domain>"`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx tsc -p apps/agent/tsconfig.json && node --test apps/agent/test/multiuser.test.mjs`
Expected: FAIL (methods not yet defined).

- [ ] **Step 3: Implement methods in `apps/agent/src/engine.ts`**

- Ensure `ensureDirectoryLayout()` also creates `ssl/acme-webroot` and `nginx/snippets`.
- Implement `ensureMaintenancePage`, update `writeAndReloadNginxSite` to pass `maintenanceMode` and call `ensureMaintenancePage()` when enabled.
- Implement `getDirectoryDiskUsageMb` (`du -sk` on Linux with recursive `fs.readdir`/`fs.stat` fallback) and `getDatabasesDiskUsageMb` (parameter-sanitized DB list queried via `mysql -N -B -e` on Linux; `0` in dry-run).
- Implement `removeSiteResources`, `deleteMailboxAccount`, `deleteMailDomainResources` (safe path checks, never deletes outside `wpcloudRoot`).
- Implement `hasPanelDomainCert` and `configurePanelDomainsNginxAndSsl` (collision check against `inspectExternalNginxDomains()` and existing WP site vhosts; rollback on `nginx -t` failure; installs `/etc/letsencrypt/renewal-hooks/deploy/wpcloud-reload.sh` on Linux).
- Update `issueMailHostnameSsl` for SAN `mail.<domain>` + `webmail.<domain>` cert issuance and HTTPS webmail proxy vhost generation.

- [ ] **Step 4: Build agent and run tests**

Run: `npx tsc -p apps/agent/tsconfig.json && node --test apps/agent/test/multiuser.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/agent/
git commit -m "feat(agent): add storage metering, full site/mail cleanup, dual-domain panel SSL & webmail SAN proxy"
```

---

### Task 3: Dual-Cookie Auth, Surface Middleware & Safe `server.mjs` Binding (`apps/panel`)

**Files:**
- Modify: `apps/panel/src/lib/auth.ts`
- Create: `apps/panel/src/lib/surface.ts`
- Create: `apps/panel/src/middleware.ts`
- Modify: `apps/panel/server.mjs`
- Test: `apps/panel/test/auth-and-surface.test.mjs`

**Interfaces:**
- Consumes: `PanelSettings` paths (`config/config.json`, `/etc/letsencrypt/live/<adminDomain>/fullchain.pem`).
- Produces:
  - In `apps/panel/src/lib/auth.ts`:
    - `ADMIN_SESSION_COOKIE = "wpcloud_admin_session"`, `USER_SESSION_COOKIE = "wpcloud_user_session"`, `WEBMAIL_COOKIE_NAME = "wpcloud_webmail_session"`
    - `createAdminSessionToken(username: string): string` / `verifyAdminSessionToken(token?: string | null): { sub: string; role: "admin"; exp: number } | null`
    - `createUserSessionToken(params: { userId: string; email: string }): string` / `verifyUserSessionToken(token?: string | null): { sub: string; email: string; role: "customer"; exp: number } | null`
    - `createWebmailToken(params: { email: string; domain: string; localPart: string; boundDomain: string }): string` / `verifyWebmailToken(token: string | null | undefined, expectedDomain?: string): { email: string; domain: string; localPart: string; boundDomain: string; exp: number } | null`
    - `generatePasswordResetToken(): { rawToken: string; tokenHash: string }` / `hashPasswordResetToken(rawToken: string): string`
  - In `apps/panel/src/lib/surface.ts`:
    - `type RequestSurface = "admin" | "portal" | "webmail"`
    - `classifySurface(params: { surfaceHeader?: string | null; webmailDomainHeader?: string | null; host?: string | null; pathname: string; searchDomain?: string | null; isProd: boolean }): { surface: RequestSurface; boundWebmailDomain: string | null }`
    - `evaluateSurfaceRoute(surface: RequestSurface, pathname: string): { action: "allow" | "not_found" | "redirect" | "rewrite"; target?: string }`

- [ ] **Step 1: Write failing tests in `apps/panel/test/auth-and-surface.test.mjs`**

Test using Node 22+ native TS strip (`node --test apps/panel/test/auth-and-surface.test.mjs`):
- Admin token passes `verifyAdminSessionToken` and fails `verifyUserSessionToken`; customer token passes `verifyUserSessionToken` and fails `verifyAdminSessionToken`.
- Webmail token minted for `alpha.example` passes `verifyWebmailToken(token, "alpha.example")` and returns `null` for `verifyWebmailToken(token, "beta.example")` or missing `expectedDomain` when enforced.
- `evaluateSurfaceRoute("portal", "/admin")` and `evaluateSurfaceRoute("portal", "/api/admin/users")` return `{ action: "not_found" }`.
- `evaluateSurfaceRoute("webmail", "/")` returns `{ action: "rewrite", target: "/mail" }`; `evaluateSurfaceRoute("webmail", "/api/sites")` and `evaluateSurfaceRoute("webmail", "/admin")` return `{ action: "not_found" }`.
- `evaluateSurfaceRoute("admin", "/login")` returns `{ action: "redirect", target: "/admin/login" }`; `evaluateSurfaceRoute("admin", "/")` returns `{ action: "redirect", target: "/admin" }`.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test apps/panel/test/auth-and-surface.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `auth.ts`, `surface.ts`, `middleware.ts`, and update `server.mjs`**

- Update `apps/panel/src/lib/auth.ts` with separate signed token helpers (`scope: "admin" | "customer" | "webmail"`), `boundDomain` enforcement, and reset-token crypto helpers. Keep backward-compatible check only for reading/clearing legacy `wpcloud_session` on logout so upgrades are clean.
- Create `apps/panel/src/lib/surface.ts` with pure `classifySurface` and `evaluateSurfaceRoute` functions.
- Create `apps/panel/src/middleware.ts` invoking `classifySurface` & `evaluateSurfaceRoute` on all non-static routes (`matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]`).
- Update `apps/panel/server.mjs`:
  - Check whether `adminDomain` is configured in `config/config.json`, `/opt/wpcloud/nginx/sites/01-wpcloud-admin.conf` exists, and `/etc/letsencrypt/live/${adminDomain}/fullchain.pem` exists.
  - If true: listen on `127.0.0.1:${port}` over plain HTTP (Nginx terminates Let's Encrypt TLS).
  - Otherwise: keep `0.0.0.0:${port}` self-signed HTTPS fallback (zero admin lockout).
  - Start a background `setInterval` (default 300s, `WPCLOUD_QUOTA_INTERVAL_SEC`) calling an internal loopback endpoint `POST http://127.0.0.1:${port}/api/internal/reconcile` authenticated with `X-WPCloud-Internal-Secret: <WPCLOUD_SESSION_SECRET>` (only accepted from `127.0.0.1`/`::1`) so quota sweeps and auto-renew rollovers run inside the single panel process with zero file-write races.

- [ ] **Step 4: Run tests and typecheck**

Run: `node --test apps/panel/test/auth-and-surface.test.mjs && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/panel/src/lib/auth.ts apps/panel/src/lib/surface.ts apps/panel/src/middleware.ts apps/panel/server.mjs apps/panel/test/auth-and-surface.test.mjs
git commit -m "feat(panel): add dual-cookie auth, strict surface middleware & safe nginx-backed server binding"
```

---

### Task 4: Multi-User Store, Atomic Persistence, Zero-Downtime Migration, Quotas & Renewals (`apps/panel/src/lib/store.ts`)

**Files:**
- Create: `apps/panel/src/lib/db-mutex.ts`
- Modify: `apps/panel/src/lib/store.ts`
- Test: `apps/panel/test/store-multiuser.test.mjs`

**Interfaces:**
- Consumes: `@wpcloud/shared` schemas/renewals, `AgentEngine` storage & cleanup methods, `apps/panel/src/lib/auth.ts`.
- Produces in `apps/panel/src/lib/store.ts`:
  - `export type Actor = { role: "admin"; id: "admin"; username: string } | { role: "customer"; id: string; email: string }`
  - `export interface PanelDatabase` (now includes `users: UserRecord[]` and updated `PanelSettings` with `adminDomain`, `portalDomain`, `letsencryptEmail`, `systemFromEmail`)
  - `withDbLock<T>(fn: () => Promise<T>): Promise<T>` (from `db-mutex.ts`)
  - User management: `listUsers()`, `getUserById(id)`, `getUserByEmail(email)`, `createUser(input)`, `updateUser(id, patch)`, `renewUserPlan(id, { years?: number; renewalDate?: string })`, `deleteUser(id)` (throws 409-coded error if user owns sites or mail domains), `createUserResetLink(userId)`, `requestCustomerPasswordReset(email)`, `confirmCustomerPasswordReset(rawToken, newPassword)`, `updateCustomerPassword(userId, currentPassword, newPassword)`
  - Actor-scoped site & mail operations: `canAccessOwner(actor, ownerId)`, `getActorUploadDir(actor)`, `createNewWordPressSite(input, actor, targetOwnerId?)`, `importExistingWordPressSite(input, actor, targetOwnerId?)`, `updateSiteNginxConfig(siteId, options, actor)`, `updateSitePhpConfig(siteId, options, actor)`, `toggleOrDeleteSite(siteId, action, actor)`, `addMailDomain(domain, actor)`, `createMailbox(params, actor)`, `deleteMailbox(mailboxId, actor)`, `deleteMailDomain(domainId, actor)`, `runTitanImapSync(params, actor)`
  - Quota & renewal reconciliation: `reconcileUserStorageAndMaintenance(userId)`, `reconcileAllUsersAndQuotas()`.

- [ ] **Step 1: Write failing tests in `apps/panel/test/store-multiuser.test.mjs`**

Tests using an isolated `WPCLOUD_ROOT` temp directory (`dryRun` mode on macOS/test env):
- **Legacy migration (Review Focus #1):** Write a pre-upgrade `panel-db.json` (no `users`, existing site `legacy.example` with no `ownerId`, existing mail domain with no `ownerId`/`webmailHostname`). Call `getDb()` → asserts `users` is `[]`, `legacy.example.ownerId === "admin"`, `mailDomain.webmailHostname === "webmail.legacy.example"`, `legacy.example.maintenanceReason` is not set.
- **Site limit enforcement:** Create customer with `maxSites: 2`, `storageLimitGb: 5`. Create 2 sites → succeeds. Attempt 3rd site → throws limit error. Admin creating a 3rd site → succeeds.
- **Storage exceeded → auto-maintenance → recovery:** Create customer with `storageLimitGb: 1` (1024 MB) and 1 site. Write a dummy file or simulate usage > 1024 MB in site dir and call `reconcileUserStorageAndMaintenance(user.id)` → asserts `user.storageExceeded === true`, `site.maintenanceReason === "storage_exceeded"`, Nginx config on disk contains `return 503;` and `/.well-known/acme-challenge/`. Admin's existing site is untouched. Raise limit to 2 GB and reconcile → asserts `user.storageExceeded === false`, `site.maintenanceReason === null`, Nginx config restored.
- **Annual renewal & auto-renew (Review Focus #3):** Customer with `renewalDate` in the past and `autoRenew: false` → `evaluateCustomerLoginEligibility` returns `{ allowed: false, reason: "expired" }` with contact-admin message; sites are NOT deleted. Customer with `renewalDate: "2024-02-29T00:00:00.000Z"`, `billingCycleYears: 1`, `autoRenew: true` → `reconcileAllUsersAndQuotas()` rolls `renewalDate` forward without blocking login.
- **Safe user deletion:** `deleteUser(user.id)` throws error while user owns a site; after `toggleOrDeleteSite(site.id, "delete", adminActor)`, `deleteUser(user.id)` succeeds.
- **Customer isolation & caps:** Customer cannot read/edit/delete another user's or admin's site; customer `updateSitePhpConfig` clamps/rejects `memoryLimitMb: 2048` and strips `extraDirectives`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test apps/panel/test/store-multiuser.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `db-mutex.ts` and refactor `store.ts`**

- Create `apps/panel/src/lib/db-mutex.ts` implementing an async promise-chain lock (`withDbLock`) and atomic `writeFileAtomic(filePath, content)` (`write tmp + rename`).
- Refactor `apps/panel/src/lib/store.ts` to use `writeFileAtomic`, non-destructive legacy migration on `getDb()`, full user/renewal/reset/quota/reconciliation functions, actor-scoped site/mail/upload paths, real space reclamation via `engine.removeSiteResources` / `engine.deleteMailboxAccount` / `engine.deleteMailDomainResources`, and `reconcileAllUsersAndQuotas()`.

- [ ] **Step 4: Run tests and typecheck**

Run: `node --test apps/panel/test/store-multiuser.test.mjs && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/panel/src/lib/db-mutex.ts apps/panel/src/lib/store.ts apps/panel/test/store-multiuser.test.mjs
git commit -m "feat(panel): add atomic multi-user store, zero-downtime migration, quotas, renewals & auto-maintenance"
```

---

### Task 5: Admin, Customer, Account & Domain-Locked Webmail API Routes (`apps/panel/src/app/api/**`)

**Files:**
- Create: `apps/panel/src/lib/request-actor.ts` (resolves `Actor` from request surface + matching cookie + validates active/non-expired customer)
- Create: `apps/panel/src/app/api/admin/auth/route.ts`
- Create: `apps/panel/src/app/api/admin/users/route.ts`
- Create: `apps/panel/src/app/api/admin/users/[id]/route.ts`
- Create: `apps/panel/src/app/api/internal/reconcile/route.ts`
- Create: `apps/panel/src/app/api/auth/reset-request/route.ts`
- Create: `apps/panel/src/app/api/auth/reset-confirm/route.ts`
- Create: `apps/panel/src/app/api/account/route.ts`
- Modify: `apps/panel/src/app/api/auth/route.ts`
- Modify: `apps/panel/src/app/api/overview/route.ts`
- Modify: `apps/panel/src/app/api/sites/route.ts`
- Modify: `apps/panel/src/app/api/sites/[id]/route.ts`
- Modify: `apps/panel/src/app/api/mail/route.ts`
- Modify: `apps/panel/src/app/api/upload/route.ts`
- Modify: `apps/panel/src/app/api/webmail/route.ts`

**Interfaces:**
- Consumes: `apps/panel/src/lib/auth.ts`, `apps/panel/src/lib/surface.ts`, `apps/panel/src/lib/store.ts`.
- Produces HTTP API contracts:
  - Admin Auth: `GET|POST|PUT|DELETE /api/admin/auth` (`PUT` actions: `update_settings`, `apply_panel_domains`, `change_password`, `toggle_totp`).
  - Admin Users: `GET|POST /api/admin/users`, `PATCH|DELETE /api/admin/users/[id]` (`PATCH` actions: `update`, `renew`, `generate_reset_link`, `set_password`, `reconcile_quota`).
  - Customer Auth: `GET|POST|PUT|DELETE /api/auth` (`POST` returns `403` with clear renewal-expired contact-admin message when expired; `PUT` requires `currentPassword` + `newPassword`), `POST /api/auth/reset-request`, `POST /api/auth/reset-confirm`.
  - Customer Account: `GET|DELETE /api/account` (returns user profile, limits, renewal info, storage breakdown, pending uploads; `DELETE` clears pending uploads & reconciles quota).
  - Shared Scoped APIs: `GET /api/overview` (returns full metrics/audit for admin, or user-scoped `{ user, sites, mailServer, vpsIpv4, portalDomain }` for customer — zero server internals), `POST /api/sites`, `GET|PATCH|DELETE /api/sites/[id]`, `GET|POST /api/mail` (adds `delete_mailbox`, `delete_domain`; gates `setup_mail_stack` & `update_delivery_mode` to admin), `POST /api/upload` (per-owner folder + upfront/per-chunk storage quota guard).
  - Domain-Locked Webmail: `GET|POST /api/webmail` (strictly requires & enforces `boundDomain` from `X-WPCloud-Webmail-Domain` / dev `?domain=`, rejects cross-domain emails with `403`, rejects mismatched session tokens with `401`).
  - Internal Scheduler Hook: `POST /api/internal/reconcile` (requires `X-WPCloud-Internal-Secret` matching `WPCLOUD_SESSION_SECRET`, runs `reconcileAllUsersAndQuotas()`).

- [ ] **Step 1: Implement `request-actor.ts` and all Admin + Internal API routes**

- Create `apps/panel/src/lib/request-actor.ts` exporting `requireAdminActor(req)`, `requireCustomerActor(req)`, `requireScopedActor(req)`.
- Create `/api/admin/auth/route.ts`, `/api/admin/users/route.ts`, `/api/admin/users/[id]/route.ts`, and `/api/internal/reconcile/route.ts`.

- [ ] **Step 2: Implement Customer Auth, Password Reset, Account & Scoped Site/Mail/Upload/Webmail routes**

- Create `/api/auth/reset-request/route.ts`, `/api/auth/reset-confirm/route.ts`, `/api/account/route.ts`.
- Update `/api/auth/route.ts`, `/api/overview/route.ts`, `/api/sites/route.ts`, `/api/sites/[id]/route.ts`, `/api/mail/route.ts`, `/api/upload/route.ts`, `/api/webmail/route.ts`.
- Verify `/api/upload` rejects `../`, invalid extensions, and chunks pushing `storageUsedMb + bytes > storageLimitMb` with `413`, storing under `/opt/wpcloud/data/uploads/<actor.id>/`.

- [ ] **Step 3: Typecheck & build panel API routes**

Run: `npm run typecheck`
Expected: PASS (0 TypeScript errors across `@wpcloud/shared`, `@wpcloud/agent`, and `@wpcloud/panel`).

- [ ] **Step 4: Commit**

```bash
git add apps/panel/src/lib/request-actor.ts apps/panel/src/app/api/
git commit -m "feat(api): add multi-user admin/customer endpoints, password reset, quota guards & domain-locked webmail"
```

---

### Task 6: Shared UI Shell, Dedicated Admin Routes & Redesigned Admin UX (`apps/panel/src/app/admin/**`)

*(Before editing HTML/CSS/UI components, run `modern-web-guidance` search & retrieve for accessible dialogs, forms, and responsive tables if not already retrieved.)*

**Files:**
- Create: `apps/panel/src/components/AppShell.tsx`
- Create: `apps/panel/src/components/SitesTable.tsx`
- Create: `apps/panel/src/components/UsersManager.tsx`
- Create: `apps/panel/src/components/ToastProvider.tsx`
- Modify: `apps/panel/src/components/LoginView.tsx` (clean dual-mode or dedicated Admin Login component pointing to `/api/admin/auth`)
- Refactor: `apps/panel/src/components/SiteDetailWorkspace.tsx` (6 clean tabs, mandatory-only DNS table, HTTPS `/adminer/` link, progressive disclosure, `role: "admin" | "customer"` support, maintenance banner)
- Refactor: `apps/panel/src/components/MailServerView.tsx` (clean role-aware view, hides stack/relay controls from customers, mandatory 6-record DNS table, `https://webmail.<domain>` link, mailbox & domain deletion)
- Refactor: `apps/panel/src/components/CreateAndImportWizards.tsx` (role-aware quota guard, admin owner selector, clean layout)
- Create Admin routes:
  - `apps/panel/src/app/admin/layout.tsx`
  - `apps/panel/src/app/admin/login/page.tsx`
  - `apps/panel/src/app/admin/page.tsx`
  - `apps/panel/src/app/admin/sites/page.tsx`
  - `apps/panel/src/app/admin/sites/new/page.tsx`
  - `apps/panel/src/app/admin/sites/import/page.tsx`
  - `apps/panel/src/app/admin/sites/[id]/page.tsx`
  - `apps/panel/src/app/admin/users/page.tsx`
  - `apps/panel/src/app/admin/mail/page.tsx`
  - `apps/panel/src/app/admin/server/page.tsx`
  - `apps/panel/src/app/admin/settings/page.tsx`

**Interfaces:**
- Consumes: Task 5 Admin & Scoped APIs (`/api/admin/auth`, `/api/admin/users`, `/api/overview`, `/api/sites`, `/api/mail`, `/api/upload`).
- Produces: Reusable `AppShell`, `SitesTable`, `SiteDetailWorkspace`, `MailServerView`, `CreateAndImportWizards`, `ToastProvider` consumed by both Admin routes (Task 6) and Customer Portal routes (Task 7).

- [ ] **Step 1: Create `ToastProvider.tsx`, `AppShell.tsx`, `SitesTable.tsx`, and `UsersManager.tsx`**

- `AppShell` renders a clean, calm sidebar with `<Link>` navigation, active route highlighting (`usePathname()`), mobile drawer, sticky header with breadcrumbs & single primary CTA, and optional quota widget slot (used by Customer Portal).
- `UsersManager` renders the customer table (Email, Sites `used/max`, Storage bar `used/limit GB` + over-quota badge, Renewal Date + Auto-Renew badge + Expired/Suspended status) and native `<dialog>` modals for Create User (email, name, password, maxSites, storageLimitGb, billingCycleYears, autoRenew), Edit User, Renew Plan (+1/+2/+4 yrs or custom date), Reset Password (copyable 1-hour link or set temporary password), Suspend/Activate, and Delete (with clear explanation if sites/mail remain).

- [ ] **Step 2: Refactor `SiteDetailWorkspace.tsx`, `MailServerView.tsx`, `CreateAndImportWizards.tsx`, and `LoginView.tsx`**

- Streamline `SiteDetailWorkspace` into 6 clean tabs (`Overview`, `DNS & SSL`, `WordPress & SMTP`, `PHP & Nginx`, `Database`, `Logs`), use mandatory-only DNS table + compact external-mail notice, link Adminer to `/adminer/` over HTTPS, hide raw `extraDirectives` and enforce customer PHP/Nginx caps when `role === "customer"`, and show a clear maintenance-mode alert banner when `site.maintenanceReason === "storage_exceeded"`.
- Streamline `MailServerView` so customers only see their own Mail Domains, Mandatory 6-record DNS, 1-click Mail+Webmail SSL, Mailboxes (with Delete), `Open Webmail` (`https://webmail.<domain>`), and Email Backup (IMAP sync); Admin also sees Mail Stack Setup & Direct/Relay delivery settings.
- Update `CreateAndImportWizards` to pass `ownerId` (admin optional selector), check customer quota upfront, and navigate via `router.push(...)` to `/admin/sites/[id]` or `/sites/[id]` on completion.

- [ ] **Step 3: Create all `/admin/**` App Router pages**

- Implement `admin/layout.tsx`, `admin/login/page.tsx`, `admin/page.tsx`, `admin/sites/page.tsx`, `admin/sites/new/page.tsx`, `admin/sites/import/page.tsx`, `admin/sites/[id]/page.tsx`, `admin/users/page.tsx`, `admin/mail/page.tsx`, `admin/server/page.tsx`, and `admin/settings/page.tsx` (including Panel Domains + Apply & Issue SSL, System From Email, VPS IP & Reverse DNS PTR, Admin Password with current password, TOTP 2FA).

- [ ] **Step 4: Typecheck and build Next.js panel**

Run: `npm run typecheck && npm run build`
Expected: PASS (all `/admin/**` routes compile cleanly).

- [ ] **Step 5: Commit**

```bash
git add apps/panel/src/components/ apps/panel/src/app/admin/
git commit -m "feat(ui): add dedicated admin routes, user & renewal manager, and streamlined UX"
```

---

### Task 7: Dedicated Customer Portal Routes & Domain-Locked Webmail UI (`apps/panel/src/app/**`)

**Files:**
- Modify: `apps/panel/src/app/page.tsx`
- Modify: `apps/panel/src/app/layout.tsx`
- Create: `apps/panel/src/app/login/page.tsx`
- Create: `apps/panel/src/app/forgot-password/page.tsx`
- Create: `apps/panel/src/app/reset-password/page.tsx`
- Create: `apps/panel/src/app/(portal)/layout.tsx`
- Create: `apps/panel/src/app/(portal)/dashboard/page.tsx`
- Create: `apps/panel/src/app/(portal)/sites/new/page.tsx`
- Create: `apps/panel/src/app/(portal)/sites/import/page.tsx`
- Create: `apps/panel/src/app/(portal)/sites/[id]/page.tsx`
- Create: `apps/panel/src/app/(portal)/mail-server/page.tsx`
- Create: `apps/panel/src/app/(portal)/account/page.tsx`
- Modify: `apps/panel/src/app/mail/page.tsx`

**Interfaces:**
- Consumes: `AppShell`, `SitesTable`, `SiteDetailWorkspace`, `MailServerView`, `CreateAndImportWizards`, `ToastProvider` from Task 6; Customer & Webmail APIs from Task 5.

- [ ] **Step 1: Implement Customer auth pages (`/login`, `/forgot-password`, `/reset-password`) & root redirect (`page.tsx`)**

- `/login`: semantic customer sign-in form (`email`, `password`, "Forgot password?" link), displays clear amber/rose renewal-expired contact-admin notice when `403` is returned, redirects to `/dashboard` on success.
- `/forgot-password`: submits email to `POST /api/auth/reset-request`, displays generic confirmation or contact-admin note if SMTP isn't configured.
- `/reset-password`: reads `?token=...`, validates new password + confirm, submits to `POST /api/auth/reset-confirm`, links back to `/login`.
- Root `apps/panel/src/app/page.tsx`: server-side redirect to `/admin` if `X-WPCloud-Surface === "admin"` else `/dashboard`.

- [ ] **Step 2: Implement Customer Portal route group (`(portal)/**`)**

- `(portal)/layout.tsx`: verifies customer session via `/api/auth`, renders `AppShell` with customer nav (`Dashboard`, `New Site`, `Import Site`, `Email & Backups`, `Account`) — **no Server & Safety Audit, no Users, no Admin Settings** — plus a compact storage quota bar in the sidebar.
- `(portal)/dashboard/page.tsx`: quota & annual renewal summary cards (`Sites X / Y`, `Storage X.X / Y GB`, `Renews <date>`), warning banner at ≥85% storage, prominent maintenance-mode alert banner with recovery link to `/account` & `/sites` when `storageExceeded`, and customer's `SitesTable`.
- `(portal)/sites/new/page.tsx`, `(portal)/sites/import/page.tsx`, `(portal)/sites/[id]/page.tsx`, `(portal)/mail-server/page.tsx` wrapping the shared components with `role="customer"`.
- `(portal)/account/page.tsx`: plan limits, renewal date + Auto-Renew badge, storage breakdown (Sites / Databases / Mail / Pending Uploads + "Clear Pending Uploads" button), and Change Password form (`currentPassword`, `newPassword`, `confirmPassword`).

- [ ] **Step 3: Update `apps/panel/src/app/mail/page.tsx` for strict domain-locked webmail**

- Fetch `GET /api/webmail?action=session` which returns `{ authenticated, boundDomain, email, folders, canSendSmtp }`.
- Display the bound domain badge (`Webmail • <boundDomain>`), let users sign in with username or full `user@<boundDomain>` address, show clear error if a different domain is entered, and remove any link back to the admin panel.

- [ ] **Step 4: Typecheck and build full workspace**

Run: `npm run typecheck && npm run build`
Expected: PASS (0 errors, all admin, portal, and webmail routes generated).

- [ ] **Step 5: Commit**

```bash
git add apps/panel/src/app/
git commit -m "feat(portal): add customer portal routes, password reset UI & domain-locked webmail UI"
```

---

### Task 8: Zero-Downtime Installer, Updater, `wpcloud configure-domains` CLI & Docs (`scripts/**`, `README.md`)

**Files:**
- Create: `scripts/configure-domains.sh`
- Modify: `scripts/install.sh`
- Modify: `scripts/wpcloud`
- Modify: `README.md`

**Interfaces:**
- Consumes: compiled `apps/agent/dist/engine.js` (`AgentEngine.configurePanelDomainsNginxAndSsl`) and `/opt/wpcloud/config/config.json`.
- Produces:
  - `sudo wpcloud configure-domains` CLI subcommand
  - Interactive (or env-var driven) dual-domain + Let's Encrypt setup during both `sudo ./scripts/install.sh` and `sudo wpcloud update`.

- [ ] **Step 1: Create `scripts/configure-domains.sh`**

- Reads existing `adminDomain`, `portalDomain`, `letsencryptEmail` from `/opt/wpcloud/config/config.json` (if present).
- Prompts when interactive TTY (`[ -t 0 ]`) for:
  1. Admin Panel subdomain (example placeholder: `admin.example.com`; Enter keeps existing or skips)
  2. Customer Portal subdomain (example placeholder: `portal.example.com`; Enter keeps existing or skips)
  3. Let's Encrypt email (Enter keeps existing)
- Respects `WPCLOUD_ADMIN_DOMAIN`, `WPCLOUD_PORTAL_DOMAIN`, `WPCLOUD_SSL_EMAIL` env vars for non-interactive automation.
- Ensures UFW allows 80/tcp & 443/tcp if UFW is active, enables `certbot.timer`, invokes `AgentEngine.configurePanelDomainsNginxAndSsl(...)` via system Node.js, updates `/opt/wpcloud/config/config.json` (preserving all other keys) and syncs `panel-db.json` `settings`, and prints either the live `https://<adminDomain>` & `https://<portalDomain>` URLs or the exact `A` records needed + `sudo wpcloud configure-domains` reminder.
- Never stops Nginx, PHP-FPM, or MariaDB, and never touches `/opt/wpcloud/sites/*` or `/etc/nginx/sites-enabled/*`.

- [ ] **Step 2: Update `scripts/install.sh` and `scripts/wpcloud`**

- In `scripts/install.sh`:
  - Add `/opt/wpcloud/ssl/acme-webroot` to directory creation.
  - Ensure `certbot.timer` is enabled (`systemctl enable --now certbot.timer || true`).
  - Preserve existing `adminDomain`, `portalDomain`, `letsencryptEmail` in `config.json` on upgrades (never overwrite them with blank values).
  - Run `scripts/configure-domains.sh` after build and before starting `wpcloud-panel.service` so `server.mjs` picks up the Let's Encrypt domain config cleanly.
  - Ensure Nginx is ONLY reloaded (`systemctl reload nginx`), NEVER stopped, and PHP-FPM/MariaDB/existing sites are NEVER restarted or modified during upgrades (zero production site downtime).
- In `scripts/wpcloud`:
  - Add `configure-domains` subcommand invoking `${WPCLOUD_ROOT}/app/scripts/configure-domains.sh` and restarting `wpcloud-panel.service`.
  - In `update` subcommand: after `git pull` and `run_rebuild`, invoke `${WPCLOUD_ROOT}/app/scripts/configure-domains.sh` (if interactive or domains unset) and restart `wpcloud-panel.service`.
  - Fix `reset-password` subcommand so it updates `adminPasswordHash` in `/opt/wpcloud/data/panel-db.json` in addition to `secrets.env`.

- [ ] **Step 3: Update `README.md` with generic open-source documentation**

- Document dual-subdomain setup (`admin.example.com`, `portal.example.com`), multi-user quotas, annual renewals & Auto-Renew, automatic `503` maintenance mode, domain-locked `https://webmail.<domain>`, mandatory DNS tables, and zero-downtime `sudo wpcloud update` / `sudo wpcloud configure-domains`.
- Audit repo with grep to ensure zero personal domains or IPs exist anywhere in the codebase or docs.

- [ ] **Step 4: Full Verification Gate**

Run:
```bash
bash -n scripts/install.sh scripts/wpcloud scripts/configure-domains.sh
npm run typecheck
npm run build
node --test packages/shared/test/*.test.mjs apps/agent/test/multiuser.test.mjs apps/panel/test/*.test.mjs
```
Expected: All syntax checks, TypeScript checks, production Next.js build, and unit/integration tests PASS with 0 errors.

- [ ] **Step 5: Commit**

```bash
git add scripts/ README.md
git commit -m "feat(scripts): add dual-domain Let's Encrypt setup to installer/updater with zero-downtime upgrades"
```

