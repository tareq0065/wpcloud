# WPCloud Multi-User Platform, Dual-Domain HTTPS & Domain-Locked Webmail Design

**Date:** 2026-12-06  
**Status:** Ready for Approval  
**Scope:** Project-sized architectural upgrade

---

## 1. Intent & Why

WPCloud was originally built as a single-admin VPS panel accessed via `https://<vps-ip>:7070` with a self-signed certificate, a single state-switched page (`/`), and a global webmail login (`/mail`).

The goal of this upgrade is to evolve WPCloud into a clean, multi-user WordPress and email hosting platform for manually onboarded hosting customers, while keeping the server owner's operations strictly separated and 100% preserving all existing admin-managed sites and data:

- **Server owner (Admin)** manages the server, users, quotas, annual renewals, and their own sites on a dedicated admin subdomain (e.g. `https://admin.example.com`) with auto-renewing Let's Encrypt HTTPS.
- **Customers** are manually created by the admin (payment handled manually out-of-band on an annual cycle) and sign in on a separate customer portal subdomain (e.g. `https://portal.example.com`). They add/import WordPress sites within their limits, configure mandatory DNS/SSL and mail records, run email backups, manage their password, and regularly use their own domain-locked webmail at `https://webmail.<domain>`.
- **Zero disruption**: Upgrading an existing live WPCloud installation must never delete, overwrite, or conflict with existing admin sites, databases, Nginx vhosts, SSL certificates, or mail data.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Dual-Subdomain Panel + Auto-Renewing Let's Encrypt HTTPS**: Prompt for an Admin Panel subdomain, a Customer Portal subdomain, and a Let's Encrypt email during `install.sh` and `wpcloud update`, serving both over standard HTTPS (port 443) via Nginx reverse proxy with automatic certificate renewal.
2. **Strict Admin vs. Customer Isolation**: Separate hostnames, separate session cookies, separate route trees, and strict `ownerId` authorization on every API endpoint. Customers can never log into the admin panel or see Server & Safety Audit, global mail-stack controls, or other users' resources.
3. **Admin User, Quota & Annual Renewal Management**: Admin registers customers by email with a configurable site/domain limit (e.g. `2`), total storage limit in GB (e.g. `20 GB`), annual renewal date/term (1 year, 2 years, 4 years, etc.), and an **Auto-Renew** toggle. Expired accounts (when Auto-Renew is off) block customer login and ask the customer to contact the admin to renew/pay — without ever auto-deleting their sites. Admin can inspect all customer sites and manually remove sites/mail before deleting an account.
4. **Automatic Storage Tracking & Maintenance Enforcement**: Continuously track each customer's total disk usage (site files + MariaDB databases + mailboxes + pending uploads). Block new uploads/imports/sites/IMAP backups when over quota, automatically serve a static `503` maintenance page on over-quota customer sites without modifying WordPress files or breaking SSL renewals, and automatically restore sites when usage drops below the limit or admin increases the quota.
5. **Domain-Locked HTTPS Webmail (`https://webmail.<domain>`)**: Every mail domain gets secure HTTPS webmail at `https://webmail.<domain>` that only accepts mailboxes belonging to `<domain>` and never exposes panel routes or other domains.
6. **Customer Password Self-Service**: Customers can change their password when signed in and reset forgotten passwords (via email reset link when server SMTP/mail + sender address are configured, plus admin-generated one-time reset link or temporary password).
7. **Dedicated URL Routes & UI/UX Overhaul**: Replace the monolithic single-page state switch with dedicated Next.js App Router pages and a clean, calm, intuitive UI for both Admin and Customer portals.
8. **Mandatory-Only DNS & Mail Records**: Show only the DNS records strictly required to make sites and email work, removing optional/server-wide noise from per-domain tables.
9. **Open-Source Safety**: Never commit personal hostnames, real VPS IPs, or secrets into the repository; always use RFC 2606/5737 placeholders (`example.com`, `203.0.113.10`).

### Non-Goals
- Public self-registration or signup flows (admin creates all customer accounts).
- Automated online payment gateways or invoicing (payments are collected manually out-of-band).
- Giving customers raw Nginx `extraDirectives` editing or server audit/shell diagnostics.
- Replacing `panel-db.json` with a native SQLite/PostgreSQL database engine.

### Anti-Goals (Failure Conditions)
- Deleting, disabling, or conflicting with existing admin-owned WordPress sites, external `/etc/nginx/sites-enabled/*` vhosts, or PM2 processes during upgrade or operation.
- Auto-deleting a customer's sites or emails upon renewal expiry or suspension.
- Allowing any customer credential to authenticate on the admin subdomain or access any admin API/page.
- Allowing a mailbox from `domain-a.com` to sign into `https://webmail.domain-b.com`.
- Locking the admin out by disabling fallback `:7070` before `adminDomain` has working Let's Encrypt HTTPS.
- Corrupting WordPress files/databases when enforcing storage-exceeded maintenance mode, or breaking Let's Encrypt renewals while a site is in maintenance mode.

---

## 3. Approaches Considered

### Approach 1: Single Panel Domain (`/admin` vs `/`) + `https://mail.<domain>` Webmail
- One Next.js app behind one Nginx vhost (`panel.example.com`) with `/admin/*` for admin and `/*` for customers; webmail piggybacks on `https://mail.<domain>` so customers add no extra DNS record.
- *Trade-off*: Fewer DNS records and certificates, but admin and customers share a base hostname and `mail.` serves both IMAP/SMTP and browser webmail.

### Approach 2: Separate Admin & Customer Panel Subdomains + `https://webmail.<domain>` *(Selected)*
- Two dedicated Nginx vhosts and Let's Encrypt certificates for the panel (`admin.example.com` for admin, `portal.example.com` for customers), plus `https://webmail.<domain>` for each mail domain (covered by a SAN Let's Encrypt certificate alongside `mail.<domain>`).
- *Trade-off*: Requires two panel `A` records for the server owner and one additional `webmail` `A` record per customer mail domain, in exchange for complete hostname separation between admin, customer portal, and domain-locked webmail.

### Persistence Layer *(Engineering Call)*
- Keep `/opt/wpcloud/data/panel-db.json` rather than introducing native SQLite (`better-sqlite3`), upgrading persistence with an in-process async write mutex and atomic temp-file-and-rename writes (`panel-db.json.tmp` → `panel-db.json`).
- *Reason*: Avoids native C++ compilation issues across Ubuntu/Node 22+ upgrades and guarantees lossless, in-place migration of existing production installations.

---

## 4. Detailed Architecture

### 4.1 Dual-Domain Panel Hosting & Auto-Renewing Let's Encrypt HTTPS

#### Runtime, Safe Fallback & Nginx Topology *(Transition Rule: Engineering Call)*
- **Safe binding rule (no admin lockout)**:
  - `apps/panel/server.mjs` switches to `127.0.0.1:${PANEL_PORT}` (plain HTTP behind Nginx) **only when** `adminDomain` is configured, its Let's Encrypt certificate exists on disk (`/etc/letsencrypt/live/<adminDomain>/fullchain.pem`), and its Nginx vhost exists in `/opt/wpcloud/nginx/sites/01-wpcloud-admin.conf`.
  - Until that condition is met, `server.mjs` continues listening on `0.0.0.0:${PANEL_PORT}` over self-signed HTTPS (or HTTP in local dev) so the admin is never locked out while DNS propagates.
  - Once active on `127.0.0.1:${PANEL_PORT}`, external clients cannot bypass Nginx or spoof `X-WPCloud-Surface` / `X-WPCloud-Webmail-Domain` headers.
- **Nginx vhosts** live strictly inside `/opt/wpcloud/nginx/sites/` (included via `/etc/nginx/conf.d/wpcloud.conf`, preserving the non-interference guarantee for `/etc/nginx/sites-enabled/*`):
  - `01-wpcloud-admin.conf` (`adminDomain`):
    - Port 80: serves `/.well-known/acme-challenge/` from `/opt/wpcloud/ssl/acme-webroot`; redirects `/` to `https://<adminDomain>` once SSL cert exists (returns `404` on `/` before SSL cert exists so admin login is never exposed over plain HTTP).
    - Port 443 (once cert exists): TLS 1.2/1.3, `client_max_body_size 128M`, proxies to `http://127.0.0.1:<panelPort>` with:
      - `proxy_set_header Host $host;`
      - `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`
      - `proxy_set_header X-Forwarded-Proto https;`
      - `proxy_set_header X-WPCloud-Surface "admin";`
      - `proxy_set_header X-WPCloud-Webmail-Domain "";`
    - Also proxies `/adminer/` over HTTPS to `/opt/wpcloud/adminer` PHP-FPM (avoiding plain-HTTP `:7071`). *(Engineering Call)*
  - `02-wpcloud-portal.conf` (`portalDomain`):
    - Same port 80 ACME + 443 TLS proxy structure, setting `X-WPCloud-Surface "portal"` and `X-WPCloud-Webmail-Domain ""`, plus HTTPS `/adminer/` proxy so customers can access Adminer securely over HTTPS.
- `adminDomain` and `portalDomain` must be distinct valid hostnames and must not collide with any external Nginx vhost or managed WordPress site.

#### Let's Encrypt Issuance & Auto-Renewal
- Certificates are issued via `certbot certonly --webroot -w /opt/wpcloud/ssl/acme-webroot -d <domain> --non-interactive --agree-tos --keep-until-expiring -m <email>`.
- Auto-renewal:
  - `install.sh` ensures `certbot.timer` is enabled (`systemctl enable --now certbot.timer`).
  - Installs `/etc/letsencrypt/renewal-hooks/deploy/wpcloud-reload.sh` (executable) which validates `nginx -t`, reloads `nginx`, and reloads `dovecot`/`postfix` if active.

#### Setup, Update & Live Settings Flows
- Both `sudo ./scripts/install.sh` and `sudo wpcloud update` (plus `sudo wpcloud configure-domains`) run a shared domain-configuration helper:
  - Loads existing `adminDomain`, `portalDomain`, `letsencryptEmail` from `/opt/wpcloud/config/config.json`.
  - Prompts interactively when attached to a TTY (pressing Enter keeps existing values; non-interactive runs honor `WPCLOUD_ADMIN_DOMAIN`, `WPCLOUD_PORTAL_DOMAIN`, `WPCLOUD_SSL_EMAIL`).
  - Persists into `/opt/wpcloud/config/config.json` and syncs into `panel-db.json`.
  - Writes ACME/HTTPS Nginx vhosts, runs `nginx -t`, reloads Nginx, checks live DNS `A` records against `PUBLIC_IPV4`, and runs `certbot` for each domain whose DNS already resolves to the VPS.
  - If DNS hasn't propagated yet, keeps the HTTP ACME challenge active, prints the exact `A` records needed, and instructs running `sudo wpcloud configure-domains` later — never aborting the install/update.
  - Opens TCP ports 80 and 443 in UFW if active.
- In `/admin/settings`, admin can also edit `adminDomain`, `portalDomain`, `letsencryptEmail`, and click **Apply & Issue SSL** (calling the same `AgentEngine` helper; restarts panel binding only after cert issuance and `nginx -t` succeed). *(Engineering Call)*

---

### 4.2 Surface Enforcement & Routing Guard (`apps/panel/src/middleware.ts`)

Incoming requests are classified into three surfaces:
1. **`admin`**: `X-WPCloud-Surface === "admin"` (or fallback IP `:7070` before `adminDomain` is active).
2. **`portal`**: `X-WPCloud-Surface === "portal"`.
3. **`webmail`**: `X-WPCloud-Surface === "webmail"` with `X-WPCloud-Webmail-Domain: <domain>`.

*(In local dev on `localhost`, `/admin/*` and `/api/admin/*` map to `admin`, `/mail` and `/api/webmail` map to `webmail` using `?domain=` for dev testing, and all other routes map to `portal`.)*

Strict surface rules in production:
- **On `admin` surface**:
  - Allowed pages: `/admin`, `/admin/login`, `/admin/sites`, `/admin/sites/new`, `/admin/sites/import`, `/admin/sites/[id]`, `/admin/users`, `/admin/mail`, `/admin/server`, `/admin/settings`.
  - `/` redirects to `/admin`; customer auth pages (`/login`, `/forgot-password`, `/reset-password`) redirect to `/admin/login`.
  - Allowed APIs: `/api/admin/*`, `/api/sites/*`, `/api/mail`, `/api/upload`, `/api/overview`.
- **On `portal` surface**:
  - Allowed pages: `/login`, `/forgot-password`, `/reset-password`, `/dashboard`, `/sites/new`, `/sites/import`, `/sites/[id]`, `/mail-server`, `/account`.
  - `/` redirects to `/dashboard` (or `/login`).
  - `/admin`, `/admin/*`, and `/api/admin/*` return `404 Not Found`.
- **On `webmail` surface (`webmail.<domain>`)**:
  - `/` rewrites internally to `/mail`.
  - Only `/mail`, `/_next/*`, `/favicon.ico`, and `/api/webmail` are allowed; all other pages and APIs return `404 Not Found`.

---

### 4.3 Multi-User Data Model, Annual Renewals & Zero-Disruption Migration

#### Data Structures (`packages/shared/src/schemas.ts`)
- **`UserRecord`**:
  - `id: string` (`usr_<timestamp/random>`)
  - `email: string` (unique, lowercase, trimmed)
  - `name: string`
  - `passwordHash: string` (scrypt `salt:hash`)
  - `role: "customer"`
  - `status: "active" | "suspended"` (admin manual toggle; effective login state also checks renewal expiry)
  - `maxSites: number` (integer ≥ 1; governs max sites/domains for this user)
  - `storageLimitMb: number` (stored in MB; UI accepts GB, e.g. `20 GB` → `20480 MB`)
  - `storageUsedMb: number`
  - `storageBreakdown: { sitesMb: number; databasesMb: number; mailMb: number; uploadsMb: number }`
  - `storageExceeded: boolean`
  - `storageLastCheckedAt?: string`
  - **Annual Renewal & Auto-Renew Fields**:
    - `billingCycleYears: number` (default `1`; configurable by admin, e.g. `1`, `2`, `3`, `4` years)
    - `renewalDate: string` (ISO date string — defaults to the same month/day `billingCycleYears` from creation, editable by admin)
    - `autoRenew: boolean` (default `false`; when `true`, whenever `now >= renewalDate`, the system automatically rolls `renewalDate` forward by `billingCycleYears` years on the same anniversary date so the account is never blocked until admin turns `autoRenew` off)
  - `resetTokenHash?: string`
  - `resetTokenExpiresAt?: string`
  - `createdAt: string`
  - `updatedAt: string`
  - `lastLoginAt?: string`
- **Ownership & Lifecycle Additions**:
  - `SiteRecord`: `ownerId: string` (default `"admin"`), `maintenanceReason?: "manual" | "storage_exceeded" | null`.
  - `MailDomainRecord`: `ownerId: string` (default `"admin"`), `webmailHostname: string` (`webmail.<domain>`), `webmailSslEnabled?: boolean`.
  - `MailboxRecord`: `ownerId: string` (default `"admin"`).
  - `AgentJob`: `ownerId?: string` (default `"admin"`).
  - `MailServerState.syncJobs[i]`: `ownerId?: string` (default `"admin"`).
- **`PanelSettings` Additions**:
  - `adminDomain: string`
  - `portalDomain: string`
  - `letsencryptEmail: string`
  - `systemFromEmail: string` *(Engineering Call: explicit verified sender address for password reset emails)*

#### Annual Renewal & Account Deletion Rules
- **Renewal evaluation** (runs during periodic sweep and on every customer login/request):
  - If `user.autoRenew === true` and `Date.now() >= Date.parse(user.renewalDate)`: advance `user.renewalDate` forward by `user.billingCycleYears` years (preserving anniversary month/day, clamping Feb 29 → Feb 28 in non-leap years) and persist. Account remains `active`.
  - If `user.autoRenew === false` and `Date.now() >= Date.parse(user.renewalDate)`:
    - Customer is treated as **renewal expired**.
    - Customer portal login and active customer API requests are blocked with HTTP `403` and the clear message: *"Your annual hosting plan expired on `<date>`. Please contact your administrator to renew and complete payment."*
    - **No sites, databases, or emails are auto-deleted.**
  - Admin can at any time:
    - Click **Renew Plan** (extends `renewalDate` by +1 / +2 / +4 years or a chosen date, immediately restoring portal login).
    - Toggle **Auto-Renew** on/off and set the term (`1`, `2`, `3`, `4`+ years).
    - Manually suspend/unsuspend an account (blocks customer portal login with *"Your account is currently suspended. Please contact your administrator."*).
- **Deleting a customer account**:
  - **Blocked while resources exist**: `DELETE /api/admin/users/[id]` checks if the user owns any sites or mail domains. If any remain, returns `409 Conflict` listing the count and linking admin to inspect/delete those sites and mail domains first. Once the user has 0 sites and 0 mail domains, deletes the user record and cleans up `/opt/wpcloud/data/uploads/<userId>/`.

#### Automatic Zero-Disruption Migration
On `getDb()` load of an existing `panel-db.json`:
1. Initialize `users: []` if missing.
2. Backfill `settings.adminDomain`, `settings.portalDomain`, `settings.letsencryptEmail` from `/opt/wpcloud/config/config.json` and `settings.systemFromEmail = ""`.
3. Backfill `ownerId = "admin"` on every existing `site`, `mailDomain`, `mailbox`, `job`, and `syncJob` lacking `ownerId`.
4. Backfill `webmailHostname = "webmail." + dom.domain` on every existing `MailDomainRecord`.
5. Never alter existing site files, Nginx configs, PHP pools, databases, SSL certs, or preview ports during migration.

#### Authentication, RBAC & Resource Limits
- **Admin session**: `wpcloud_admin_session` cookie (`scope: "admin"`), minted only by `POST /api/admin/auth` (admin username + password + optional TOTP 2FA). Customer credentials are never accepted here.
- **Customer session**: `wpcloud_user_session` cookie (`scope: "customer"`, `sub: user.id`, `email: user.email`), minted only by `POST /api/auth` on the portal surface. Admin credentials are never accepted here. Re-validates user existence, `status === "active"`, and non-expired renewal on every request.
- **Resource scoping**: Every customer API call filters and verifies `resource.ownerId === actor.userId`. Customers cannot access `/admin/*`, Server & Safety Audit, global mail-stack setup/delivery-relay settings, or other users' resources.
- **Site & Domain Limit**:
  - Creating or importing a site as a customer requires `customerSiteCount < user.maxSites` and `!user.storageExceeded && user.storageUsedMb < user.storageLimitMb`.
  - Adding a mail domain as a customer is allowed for any of their existing site domains, or a standalone domain if the union of their unique site + mail domains is `< user.maxSites` and not owned by another account.
  - Admin is unlimited and can create/import sites under `"admin"` or assign ownership to a customer.
- **Upload Isolation**: `/api/upload` writes to `/opt/wpcloud/data/uploads/<ownerId>/` and checks remaining storage quota before accepting chunks; import only reads from the caller's upload folder.
- **Customer PHP/Nginx Safety Caps** *(Engineering Call)*:
  - Customers can toggle safe Nginx options (`includeWww`, `canonicalHost`, `httpsRedirect`, `blockXmlRpc`, `enableGzip`, `enableHsts`, `staticCacheDays`, `clientMaxBodySizeMb <= 256`) and safe PHP options (`phpVersion` 8.1/8.2/8.3, `memoryLimitMb <= 512`, `maxExecutionTime <= 300`, `maxChildren <= 10`).
  - Raw `extraDirectives` and higher resource limits remain admin-only to prevent one customer from starving or misconfiguring the shared VPS.

---

### 4.4 Storage Tracking, Space Reclamation & Auto-Maintenance

#### Storage Measurement
For each customer (`user.id`):
1. **Sites (`sitesMb`)**: Actual disk usage of `/opt/wpcloud/sites/<domain>` for all sites owned by `user.id`.
2. **Databases (`databasesMb`)**: Actual MariaDB size from `information_schema.TABLES` for all `site.dbName` owned by `user.id`.
3. **Mail (`mailMb`)**: Actual disk usage of `/opt/wpcloud/mail/<domain>` for all mail domains owned by `user.id` (also refreshing each mailbox's `usedMb`).
4. **Uploads (`uploadsMb`)**: Actual disk usage of `/opt/wpcloud/data/uploads/<user.id>`.

`storageUsedMb = sitesMb + databasesMb + mailMb + uploadsMb`.

#### Real Space Reclamation & Over-Quota Recovery *(Engineering Call)*
- Currently `toggleOrDeleteSite(..., "delete")` only removes the Nginx `.conf` and DB record without deleting files or the MariaDB DB. Under quotas, deleting a site must actually free space so an over-quota customer can recover:
  - Deleting a site (by admin with admin password, or by a customer on their own site with customer password + `"DELETE"` confirmation):
    1. Saves a pre-delete metadata snapshot to admin-only `/opt/wpcloud/backups/<domain>/` (outside customer quota).
    2. Removes Nginx `.conf`, reloads Nginx, removes PHP-FPM pool symlink/config & reloads PHP-FPM, removes `/opt/wpcloud/sites/<domain>`, drops the site's MariaDB database & DB user, and removes preview firewall rule if present.
    3. Immediately recalculates the owner's storage quota so remaining sites automatically exit maintenance mode if usage is now ≤ limit.
  - Also provide customer-accessible delete actions for their own **mailboxes** (removing Dovecot entry & Maildir), **mail domains** (when no mailboxes remain or with confirmation), and **pending uploads** in `/account`.

#### Auto-Maintenance Enforcement
- Static maintenance page written to `/opt/wpcloud/nginx/snippets/maintenance.html` (clean HTML served with HTTP `503 Service Unavailable` and `Retry-After: 3600`).
- `generateNginxSiteConfig` supports `maintenanceMode?: boolean`:
  - Preserves HTTP → HTTPS redirect and `location ^~ /.well-known/acme-challenge/` so Let's Encrypt auto-renewals never break.
  - Serves `maintenance.html` with `503` for all other requests without touching WordPress files or MariaDB.
- **Reconciliation**:
  - Background interval inside the panel server process (every 5 minutes, `WPCLOUD_QUOTA_INTERVAL_SEC=300`) runs `reconcileUsersAndQuotas()` under the DB write mutex (single writer to `panel-db.json`, eliminating multi-process races). Also triggered immediately after site create/import/delete, upload completion, mailbox delete, IMAP sync completion, and admin quota/renewal edits.
  - When `storageUsedMb > storageLimitMb`: sets `user.storageExceeded = true`, marks each `running` site owned by that user with `maintenanceReason = "storage_exceeded"`, writes maintenance Nginx config, verifies `nginx -t`, and reloads Nginx. Blocks new uploads, imports, site creation, and IMAP backup syncs. Existing webmail/email stays readable so business emails are not lost while the customer clears space or upgrades.
  - When `storageUsedMb <= storageLimitMb`: clears `user.storageExceeded` and `maintenanceReason`, restores normal Nginx configs, verifies `nginx -t`, and reloads Nginx.
  - Per-mailbox `quotaMb` for customer mailboxes is capped at `user.storageLimitMb` so Dovecot quotas stay aligned with user storage limits. *(Engineering Call)*
  - Admin sites (`ownerId === "admin"`) have no storage cap and are never put into storage-exceeded maintenance mode.

---

### 4.5 Domain-Locked HTTPS Webmail (`https://webmail.<domain>`)

- **SAN Certificate & Nginx Reverse Proxy**:
  - Clicking **Issue Mail & Webmail SSL** for `<domain>`:
    1. Verifies live DNS `A` records for both `mail.<domain>` and `webmail.<domain>` match `vpsIpv4` (reporting specifically which record is missing/mismatched if not ready).
    2. Writes HTTP ACME vhost in `/opt/wpcloud/nginx/sites/mail.<domain>.conf` for both `mail.<domain>` and `webmail.<domain>`.
    3. Runs `certbot certonly --webroot --expand --cert-name mail.<domain> -w /opt/wpcloud/mail/acme-webroot -d mail.<domain> -d webmail.<domain> --non-interactive --agree-tos --keep-until-expiring -m postmaster@<domain>` (keeping `--cert-name mail.<domain>` so Dovecot/Postfix SNI paths stay identical).
    4. Rewrites `/opt/wpcloud/nginx/sites/mail.<domain>.conf` to serve port 80 ACME challenges + redirect to `https://webmail.<domain>`, and serve `https://webmail.<domain>` (TLS 1.2/1.3) proxying to `http://127.0.0.1:<panelPort>` with:
       - `proxy_set_header X-WPCloud-Surface "webmail";`
       - `proxy_set_header X-WPCloud-Webmail-Domain "<domain>";`
       - `proxy_set_header X-Forwarded-Proto https;`
       - `proxy_set_header Host $host;`
    5. Runs `nginx -t`, reloads Nginx, and syncs Mail TLS SNI (`syncMailTlsSni(true)`).
- **Strict Domain Enforcement in `/api/webmail` & Webmail UI**:
  - Reads `boundDomain` exclusively from `X-WPCloud-Webmail-Domain` (or `?domain=` in local non-production dev). Missing `boundDomain` in production returns `403`.
  - Login rejects any email whose domain `!== boundDomain` (`403: This webmail only accepts @<boundDomain> accounts`), verifies mailbox exists in `db.mailServer.mailboxes` with `status === "active"` and valid Dovecot credentials, and binds `boundDomain` inside the signed `wpcloud_webmail_session` cookie.
  - Every webmail API call verifies `session.domain === boundDomain && session.boundDomain === boundDomain`.
  - In Admin and Customer portals, **Open Webmail** links directly to `https://webmail.<domain>`.

---

### 4.6 Mandatory-Only DNS & Mail Records

#### Site DNS (`buildSiteDnsInstructions`)
| Type | Name | Value | Condition |
|------|------|-------|-----------|
| `A` | `@` | `<vpsIpv4>` | Always required |
| `CNAME` | `www` | `<domain>` | Shown only when `includeWww` is enabled |

- Optional `AAAA` row removed. Existing external MX/SPF records are not mixed into the required DNS table; if external mail is detected during DNS check, a compact warning banner advises leaving existing mail records untouched.

#### Mail Domain DNS (`buildMailDomainDnsInstructions`)
| Type | Name | Value | Purpose |
|------|------|-------|---------|
| `A` | `mail` | `<vpsIpv4>` | IMAP/SMTP server & SSL certificate |
| `A` | `webmail` | `<vpsIpv4>` | Secure webmail (`https://webmail.<domain>`) & SSL certificate |
| `MX` | `@` | `10 mail.<domain>` | Routes incoming email to this server |
| `TXT` | `@` | `v=spf1 ip4:<vpsIpv4> mx ~all` | Authorizes server to send email (SPF) |
| `TXT` | `<selector>._domainkey` | `v=DKIM1; k=rsa; p=<key>` | Cryptographic signing (DKIM) |
| `TXT` | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:postmaster@<domain>` | Spoofing protection (DMARC) |

- `PTR` (Reverse DNS) is removed from per-domain DNS tables and placed exclusively in **Admin → Settings** (single VPS-wide IP setting).

---

### 4.7 Customer Password Update & Reset Flows

1. **In-App Password Update**:
   - Customer at `/account` updates password (`currentPassword`, `newPassword` ≥ 8 chars, confirm) → `PUT /api/auth { action: "change_password" }`.
   - Admin at `/admin/settings` updates admin password (`currentPassword`, `newPassword` ≥ 8 chars) → `PUT /api/admin/auth { action: "change_password" }`.
2. **Customer Self-Service Forgot Password**:
   - `/forgot-password` → `POST /api/auth/reset-request` (rate-limited).
   - Generates 32-byte random token, stores `sha256(token)` + 1-hour expiry, and sends `https://<portalDomain>/reset-password?token=<rawToken>` via configured Postfix/SMTP relay using `settings.systemFromEmail` (falls back to `letsencryptEmail` only on direct Postfix; external relays like Brevo/SES/Mailgun require `systemFromEmail` to be configured).
   - Always responds with a generic message to prevent email enumeration. If outbound mail/sender is not configured, shows a clear note to contact the administrator for a reset link.
   - `/reset-password?token=...` → `POST /api/auth/reset-confirm` verifies token hash + expiry, updates `passwordHash`, and clears the token (single-use).
3. **Admin-Assisted Reset** (`/admin/users`):
   - Admin can either **Generate One-Time Reset Link** (copyable 1-hour URL for `https://<portalDomain>/reset-password?token=...`, works without SMTP) or **Set Temporary Password** directly.

---

### 4.8 Dedicated Routes & UI/UX Overhaul

Replace the monolithic state-switched `page.tsx` with dedicated Next.js App Router pages and clean shared shells (`AdminShell`, `PortalShell`) using real `<Link>` navigation:

**Admin Panel (`https://admin.example.com`)**:
- `/admin/login` — Admin sign-in (username, password, optional TOTP 2FA).
- `/admin` — Overview (server metrics strip, Admin vs. Customer site counts, customer count, renewal/over-quota alerts, recent jobs).
- `/admin/sites` — All sites with owner filter (`All` | `Admin` | `Customers`), search, status/SSL/storage/maintenance badges.
- `/admin/sites/new` — Create WordPress site (owner defaults to Admin; optionally assign to a customer).
- `/admin/sites/import` — Import WordPress site (`.zip`/`.tar.gz` + `.sql`).
- `/admin/sites/[id]` — Redesigned Site Workspace (`Overview`, `DNS & SSL`, `WordPress & SMTP`, `PHP & Nginx`, `Database`, `Logs`).
- `/admin/users` — Customer Management: table showing email, site usage (`used / max`), storage bar (`used / limit GB` + over-quota badge), annual renewal date + Auto-Renew badge (`Active` / `Expiring Soon` / `Expired` / `Suspended`), and clean modals for Add User, Edit Limits & Renewal/Auto-Renew, Renew Now, Reset Password, Suspend/Unsuspend, and Delete (blocked if resources remain).
- `/admin/mail` — Mail Server: global stack setup & delivery mode (Direct/Relay) + all mail domains, mandatory DNS, Mail+Webmail SSL, mailboxes, IMAP backup.
- `/admin/server` — Server & Safety Audit (Protected External Nginx Vhosts, Systemd Services, `/opt/wpcloud` layout, Command Audit Log) — **admin-only**.
- `/admin/settings` — Panel Domains (`adminDomain`, `portalDomain`, Let's Encrypt email + Apply & Issue SSL), System `From` Email, VPS IP & Reverse DNS (PTR), Admin Password, TOTP 2FA.

**Customer Portal (`https://portal.example.com`)**:
- `/login`, `/forgot-password`, `/reset-password` — Customer auth flows (showing clear renewal-expired contact-admin message when expired).
- `/dashboard` — Clean customer home: prominent quota & renewal strip (`Sites: X / Y`, `Storage: X.X / Y GB`, `Renews: <date>`), warning banner at ≥85% storage or red maintenance alert if exceeded, plus site list with quick actions (`Visit`, `WP Admin`, `Manage`).
- `/sites/new` & `/sites/import` — Streamlined wizards with upfront quota checks and safe customer-only options.
- `/sites/[id]` — Clean customer Site Workspace (`Overview`, `DNS & SSL`, `WordPress & SMTP`, `PHP & Settings`, `Database`, `Logs`).
- `/mail-server` — Customer's own Mail Domains, Mandatory DNS, 1-click Mail+Webmail SSL, Mailboxes (create & delete), `Open Webmail` (`https://webmail.<domain>`), and Email Backup (IMAP sync). No global Postfix/relay/stack controls.
- `/account` — Plan limits, renewal date/auto-renew status, storage breakdown (Sites / Databases / Mail / Pending Uploads + Clear Uploads button), and Change Password form.

**Webmail (`https://webmail.<domain>`)**:
- `/` (rewritten to `/mail`) — Domain-branded webmail UI strictly locked to `<domain>`.

#### UI/UX Cleanup Principles
- Break monolithic components into focused route pages and small composable views.
- Clear visual hierarchy: one primary CTA per header, calm neutral cards, progressive disclosure for generated Nginx/PHP configs, clean empty states, accessible native `<dialog>` modals, and container-query responsive tables.

---

## 5. What's Left to the Builder

- Exact component file layout under `apps/panel/src/components/` and `apps/panel/src/app/`.
- Exact Tailwind CSS v4 design tokens, icons, spacing, and responsive polish (following `modern-web-guidance`).
- Exact helper factoring shared between `scripts/install.sh` and `scripts/wpcloud` for panel-domain prompting and Certbot setup.
- Unit and integration test decomposition across `packages/shared/test/` and `apps/agent/test/` covering: legacy `panel-db.json` migration, RBAC & surface isolation, annual renewal + auto-renew rollover, site/storage limit enforcement, Nginx maintenance-mode config generation, mandatory-only DNS builders, and domain-locked webmail auth.
