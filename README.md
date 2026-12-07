# WPCloud — Multi-User WordPress, Nginx & Mail Hosting Platform

A production-grade Next.js 16 + Tailwind CSS hosting control panel engineered for Ubuntu 24.04 LTS VPS environments. WPCloud provides isolated Admin and Customer portals over auto-renewing Let's Encrypt HTTPS (`admin.example.com` and `portal.example.com`), automated WordPress provisioning, lossless site migrations (`.zip`/`.tar.gz` + `.sql`), isolated per-site Linux users and PHP-FPM pools (8.1, 8.2, 8.3), customer site/storage quotas with automatic HTTP `503` maintenance enforcement, annual plan renewals with Auto-Renew, instant IP preview URLs before DNS propagation, and an integrated multi-domain mail server (Postfix SMTP + Dovecot IMAP + OpenDKIM + domain-locked HTTPS Webmail at `https://webmail.<domain>` + IMAP migration).

---

## Non-Interference & Zero-Downtime Guarantee

WPCloud is designed to run safely alongside existing production applications (Next.js, Node.js, Express, PM2, Python, or custom PHP apps) and to upgrade in place without disrupting live WordPress websites:

1. **Strictly Isolated in `/opt/wpcloud`:**
   - Webroots: `/opt/wpcloud/sites/<domain>/public`
   - Nginx Vhosts: `/opt/wpcloud/nginx/sites/<domain>.conf`, `01-wpcloud-admin.conf`, `02-wpcloud-portal.conf`, `mail.<domain>.conf`
   - PHP-FPM Pools: `/opt/wpcloud/php/{8.1,8.2,8.3}/<domain>.conf`
   - Mail Storage & DKIM: `/opt/wpcloud/mail/`
   - Backups & Pre-Delete Snapshots: `/opt/wpcloud/backups/`
2. **PM2 & Node Apps Untouched:**
   - WPCloud never runs any `pm2` command and never inspects or modifies `~/.pm2`.
3. **Existing Nginx Configs Protected:**
   - `/etc/nginx/nginx.conf` and `/etc/nginx/sites-enabled/*` are never modified.
   - WPCloud integrates via a single include file: `/etc/nginx/conf.d/wpcloud.conf`.
   - Every Nginx change is pre-tested with `nginx -t` before reloading. If validation fails, WPCloud automatically rolls back without taking any site down.
4. **Zero-Downtime Upgrades:**
   - `sudo wpcloud update`, `sudo wpcloud configure-domains`, and `sudo ./scripts/install.sh` **never** stop or restart `nginx`, `mariadb`, or `php*-fpm`, and **never** overwrite ownership under `/opt/wpcloud/sites/` or `/opt/wpcloud/mail/`.
   - Only `wpcloud-agent.service` and `wpcloud-panel.service` restart briefly during upgrades while live WordPress sites and mail continue serving uninterrupted.
5. **Independent Databases & Packages:**
   - External MariaDB/MySQL databases, non-WPCloud users, and installed system packages are completely untouched.

---

## Ports Used by WPCloud

| Port | Protocol | Purpose | Access |
| :--- | :--- | :--- | :--- |
| **`80`** | HTTP | WordPress traffic, Let's Encrypt ACME HTTP-01 challenges, HTTPS redirects | Public |
| **`443`** | HTTPS | WordPress sites, Admin Panel (`admin.example.com`), Customer Portal (`portal.example.com`), Webmail (`webmail.<domain>`), HTTPS `/adminer/` | Public |
| **`7070`** | HTTPS / Loopback | Fallback IP HTTPS (`https://YOUR_VPS_IP:7070`) until Admin Let's Encrypt SSL is ready; automatically switches to `127.0.0.1:7070` behind Nginx once active | Fallback / Internal |
| **`7071`** | HTTP | Legacy Adminer fallback port (over panel domains, use `https://admin.example.com/adminer/`) | Admin |
| **`38081–38200`** | HTTP | **Instant IP Preview Ports** (1 dedicated port per unverified site) | Public / Pre-DNS preview |
| **`993`** | IMAPS (SSL) | Incoming email sync for Gmail, Outlook, Apple Mail | Public / Authenticated |
| **`587` / `465`** | SMTP (STARTTLS / SSL) | Outgoing email submission from mail clients | Public / Authenticated |
| **`25`** | SMTP | Direct server-to-server mail delivery (or via configured SMTP Relay) | Outbound |

---

## Clean Installation & Dual-Domain Let's Encrypt Setup

### Prerequisites on Ubuntu 24.04 LTS
- Ubuntu 24.04 LTS VPS with root or `sudo` privileges.
- **Node.js `>= 22` and `npm` installed manually beforehand** (e.g., via NodeSource or `nvm`).
  > **Strict System Runtime Policy:** WPCloud **never** installs, copies, symlinks, or wraps `node`, `npm`, or `npx`, and has **no bundled Node.js fallback**. Builds run with an isolated temporary npm cache so `~/.npm` is never modified by `sudo`.
- Git installed (`sudo apt update && sudo apt install -y git`).
- Optional (recommended): Two DNS `A` records pointing to your VPS IPv4 (e.g., `203.0.113.10`):
  - `admin.example.com` — Admin Panel
  - `portal.example.com` — Customer Portal

### 1. Clone the Repository
```bash
sudo git clone https://github.com/tareq0065/wpcloud.git /opt/wpcloud/app
cd /opt/wpcloud/app
```

### 2. Run the Installer
```bash
sudo ./scripts/install.sh
```

During installation, WPCloud automatically:
1. Validates baseline `nginx -t`, checks ports, and opens required UFW ports (`80`, `443`, `7070`, `7071`, `38080:38200`, and mail ports `25`, `465`, `587`, `993`, `995`).
2. Creates `/opt/wpcloud` (including `/opt/wpcloud/ssl/acme-webroot`).
3. Verifies system Node.js (`>= 22`) & `npm` and installs missing runtime packages (`nginx`, `mariadb-server`, `php8.1/8.2/8.3-fpm`, `certbot`, `wp-cli`).
4. Enables `certbot.timer` for automatic Let's Encrypt renewals and installs `/etc/letsencrypt/renewal-hooks/deploy/wpcloud-reload.sh`.
5. Builds `@wpcloud/shared`, `@wpcloud/agent`, and the Next.js 16 panel.
6. Runs `scripts/configure-domains.sh`, prompting interactively for:
   - **Admin Panel subdomain** (e.g. `admin.example.com`)
   - **Customer Portal subdomain** (e.g. `portal.example.com`)
   - **Let's Encrypt email** (e.g. `admin@example.com`)
7. Starts `wpcloud-agent.service` and `wpcloud-panel.service`.

> **Non-Interactive Automation:** Set `WPCLOUD_ADMIN_DOMAIN`, `WPCLOUD_PORTAL_DOMAIN`, and `WPCLOUD_SSL_EMAIL` (or `WPCLOUD_SKIP_DOMAIN_PROMPT=1` to skip) before running `sudo ./scripts/install.sh` or `sudo wpcloud configure-domains`.

### 3. Safe Fallback Before DNS Propagation (No Admin Lockout)
- If you skip domain setup or if DNS `A` records haven't propagated yet, WPCloud keeps fallback IP HTTPS active at `https://YOUR_VPS_IP:7070` (with HTTP ACME challenge handling ready).
- `server.mjs` automatically switches from `0.0.0.0:7070` to `127.0.0.1:7070` behind Nginx **only once** `adminDomain` is configured, its Nginx vhost (`01-wpcloud-admin.conf`) exists, and its Let's Encrypt certificate is on disk.
- Once your DNS records resolve to your VPS, complete SSL setup anytime with:
  ```bash
  sudo wpcloud configure-domains
  ```
  (Or apply and issue certificates directly from **Admin -> Settings**.)

---

## Multi-User Architecture, Quotas & Annual Renewals

WPCloud separates server administration, customer hosting, and email webmail into three strictly isolated surfaces enforced by Nginx proxy headers (`X-WPCloud-Surface`, `X-WPCloud-Webmail-Domain`), Next.js middleware (`apps/panel/src/middleware.ts`), and scoped HMAC-signed cookies (`wpcloud_admin_session`, `wpcloud_user_session`, `wpcloud_webmail_session`):

### Admin Panel (`https://admin.example.com`)
- `/admin/login` — Admin sign-in (with optional TOTP 2FA).
- `/admin` — Platform Overview (VPS CPU/RAM/disk metrics, admin vs. customer site counts, renewal/over-quota alerts, recent jobs).
- `/admin/sites` — All WordPress sites with owner filter (`All` | `Admin` | `Customers`), creation (`/admin/sites/new`), import (`/admin/sites/import`), and site workspace (`/admin/sites/[id]`).
- `/admin/users` — Customer account management:
  - Create customers with site/domain limit (`maxSites`), total storage limit in GB, annual billing cycle (`1`, `2`, `3`, `4`+ years), renewal date, and **Auto-Renew** toggle.
  - Edit limits, click **Renew Plan**, generate one-time password reset links or set temporary passwords, suspend/unsuspend, or delete accounts (blocked with `409 Conflict` while any customer sites or mail domains remain so data is never orphaned or accidentally wiped).
- `/admin/mail` — Server-wide Postfix/Dovecot/OpenDKIM setup, direct vs. SMTP relay settings, mail domains, mailboxes, and IMAP sync.
- `/admin/server` — Admin-only Server & Safety Audit (external Nginx vhosts, systemd units, `/opt/wpcloud` layout, command audit log).
- `/admin/settings` — Dual-domain & Let's Encrypt SSL configuration, VPS IP & Reverse DNS (PTR) guidance, System `From` Email (used for customer password-reset emails), Admin Password, and TOTP 2FA.

### Customer Portal (`https://portal.example.com`)
- `/login`, `/forgot-password`, `/reset-password` — Customer sign-in and password reset flows.
- `/dashboard` — Customer overview showing live site quota (`used / max`), storage bar (`used / limit GB` with 85% warning & exceeded alerts), renewal date / Auto-Renew status, and managed sites.
- `/sites/new` & `/sites/import` — WordPress creation and archive/SQL import with upfront site/storage quota checks and safe customer-bounded PHP/Nginx options.
- `/sites/[id]` — Site workspace (`Overview`, `DNS & SSL`, `WordPress & SMTP`, `PHP & Settings`, `Database`, `Logs`).
- `/mail-server` — Customer-owned mail domains, mandatory DNS records, 1-click Mail & Webmail SAN SSL, mailbox management, `Open Webmail` links, and IMAP backup sync (no global Postfix/relay controls exposed).
- `/account` — Quota breakdown (`Sites`, `Databases`, `Mail`, `Pending Uploads`), pending upload cleanup to reclaim space, renewal status, and Change Password form.

### Automatic Storage Metering & HTTP `503` Maintenance Mode
- Every 5 minutes (and immediately after site creation/import/deletion, upload completion, mailbox deletion, IMAP sync, or admin quota changes), WPCloud measures each customer's actual disk usage across:
  1. Site files (`/opt/wpcloud/sites/<domain>`)
  2. MariaDB database sizes (`information_schema.TABLES`)
  3. Maildirs (`/opt/wpcloud/mail/<domain>`)
  4. Pending upload archives (`/opt/wpcloud/data/uploads/<userId>`)
- **When over quota (`storageUsedMb > storageLimitMb`)**:
  - New uploads, imports, site creations, and IMAP syncs are blocked.
  - The customer's running WordPress sites automatically serve a clean static HTTP `503` maintenance page (`/opt/wpcloud/nginx/snippets/maintenance.html`) while keeping `/.well-known/acme-challenge/` active so Let's Encrypt renewals never break and WordPress files/databases remain untouched.
  - Existing customer email stays readable so business correspondence is not lost.
- **Automatic Recovery**: Deleting a site (which removes files, PHP pool, Nginx vhost, and MariaDB DB/user after saving an admin-only metadata snapshot), deleting mailboxes/pending uploads, or having the admin raise the storage quota automatically brings the customer's sites back online.

### Annual Renewals & Auto-Renew
- When **Auto-Renew** is enabled, passing `renewalDate` automatically advances the customer's anniversary date forward by `billingCycleYears` (preserving month/day and handling Feb 29 in non-leap years).
- When **Auto-Renew** is off and `renewalDate` passes, portal login and customer APIs return `403` with a clear renewal-expired notice asking the customer to contact the administrator — **without ever deleting sites or emails**.

---

## Instant IP Preview & WordPress Migration

### Instant IP Preview URL (Before Switching DNS)
When provisioning or importing a site (e.g. `example.com`) whose DNS still points to an old host, WPCloud assigns a dedicated preview port starting at `38081` (`http://YOUR_VPS_IP:38081`) and installs `wpcloud-preview.php` in `wp-content/mu-plugins/`:
- Dynamically overrides `home` and `siteurl`, suppresses `redirect_canonical`, and rewrites HTML links/admin redirects on preview-port requests.
- Completely dormant for standard traffic on ports `80` and `443`.

### Migrating Existing WordPress Sites
1. Open **Import Existing WP Site** (`/admin/sites/import` or `/sites/import`).
2. Enter the domain (e.g. `example.com`) and upload your archive (`.zip`, `.tar.gz`) + database dump (`.sql`, `.sql.gz`).
3. WPCloud preserves `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and `$table_prefix` from `wp-config.php`, extracts files cleanly under an isolated `wp_*` Linux user, imports SQL into MariaDB, configures Nginx + PHP-FPM, and provides an Instant IP Preview URL for verification before DNS cutover.

---

## Mandatory DNS Records & Domain-Locked Webmail

WPCloud displays only the DNS records strictly required to make sites and mail work (optional `AAAA` noise and server-wide `PTR` notes are omitted from per-domain tables):

### Site DNS Records
| Type | Name | Value | Condition |
| :--- | :--- | :--- | :--- |
| **`A`** | `@` | `203.0.113.10` *(Your VPS IPv4)* | Always required |
| **`CNAME`** | `www` | `example.com` | Shown only when `includeWww` is enabled |

*(If existing external MX/SPF records are detected during DNS verification, WPCloud displays a notice advising you to keep your existing mail records untouched.)*

### Mail Domain DNS & Domain-Locked HTTPS Webmail (`https://webmail.<domain>`)
| Type | Name | Target / Value | Purpose |
| :--- | :--- | :--- | :--- |
| **`A`** | `mail` | `203.0.113.10` | IMAP/SMTP hostname & SAN SSL certificate |
| **`A`** | `webmail` | `203.0.113.10` | Domain-locked HTTPS Webmail (`https://webmail.example.com`) & SAN SSL |
| **`MX`** | `@` | `10 mail.example.com` | Routes incoming email to your VPS |
| **`TXT`** | `@` | `v=spf1 ip4:203.0.113.10 mx ~all` | SPF authorization record |
| **`TXT`** | `<selector>._domainkey` | `v=DKIM1; k=rsa; p=...` | 2048-bit RSA DKIM cryptographic signature |
| **`TXT`** | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:postmaster@example.com` | DMARC anti-spoofing policy |

- **Reverse DNS (PTR):** Configure once at your VPS provider for your server's IPv4 (e.g. `203.0.113.10` -> `mail.example.com`) and track it in **Admin -> Settings**.
- **Domain-Locked Webmail:** Clicking **Issue Mail & Webmail SSL** obtains a SAN Let's Encrypt certificate covering both `mail.<domain>` and `webmail.<domain>`, configures `https://webmail.<domain>` behind Nginx (`X-WPCloud-Surface: webmail`, `X-WPCloud-Webmail-Domain: <domain>`), and strictly rejects logins for mailboxes from any other domain.
- **Client Mail Settings:**
  - **IMAP (Incoming):** `mail.example.com`, port `993`, `SSL/TLS`, username `<user>@example.com`.
  - **SMTP (Outgoing):** `mail.example.com`, port `587` (`STARTTLS`) or `465` (`SSL/TLS`), authentication required.

---

## Administration CLI (`wpcloud`) & Zero-Downtime Upgrades

WPCloud registers `/usr/local/bin/wpcloud`:

```bash
# Check wpcloud-agent & wpcloud-panel service status
sudo wpcloud status

# Health check, nginx -t validation, layout & npm ownership inspection
sudo wpcloud doctor

# Configure or re-issue Let's Encrypt SSL for Admin & Customer Portal subdomains
sudo wpcloud configure-domains

# Zero-downtime git pull, rebuild, domain/SSL check & panel restart
sudo wpcloud update

# Rebuild from current /opt/wpcloud/app source and restart panel/agent services
sudo wpcloud rebuild

# Point WPCloud systemd units to an upgraded system Node.js (>= 22) binary
sudo wpcloud update-node [path-to-node]

# Reset Admin password (updates both secrets.env and panel-db.json hash)
sudo wpcloud reset-password

# Provision Postfix + Dovecot + OpenDKIM mail stack
sudo wpcloud setup-mail

# Restart WPCloud services (never restarts nginx, mariadb, or php-fpm)
sudo wpcloud restart

# Tail live WPCloud journal logs
sudo wpcloud logs
```

### Upgrading an Existing Production Server (Zero Downtime)

#### Upgrading from v1 (Single-Admin `:7070`) to Multi-User v2
1. **Add two DNS `A` records** pointing to your VPS IPv4 (`203.0.113.10`):
   - `admin.example.com` — Admin Panel
   - `portal.example.com` — Customer Portal
2. **Pull & rebuild** (never stops Nginx, PHP-FPM, or MariaDB — live websites have **zero downtime**):
   ```bash
   sudo wpcloud update
   ```
   *(If `/opt/wpcloud/app` was not installed from git, pull in your clone directory and run `sudo ./scripts/install.sh` instead.)*
3. **Attach your panel subdomains & Let's Encrypt HTTPS** (needed once after upgrading from v1 because the v1 `wpcloud` script in memory did not include the domain prompt yet; all subsequent `sudo wpcloud update` runs invoke it automatically):
   ```bash
   sudo wpcloud configure-domains
   ```
   - Opens UFW ports `80`/`443` if active, enables `certbot.timer` + deploy reload hook, issues Let's Encrypt certs for both subdomains, and switches `server.mjs` from `https://YOUR_VPS_IP:7070` to `127.0.0.1:7070` behind Nginx automatically.
   - If DNS hasn't propagated yet, fallback `https://YOUR_VPS_IP:7070` stays active with zero admin lockout until you re-run `sudo wpcloud configure-domains`.
4. **Verify automatic data preservation:**
   - All existing sites, databases, SSL certs, and mail domains remain untouched and automatically map to `ownerId: "admin"`.
   - Confirm everything is healthy with `sudo wpcloud doctor` and `sudo wpcloud status`.
5. **Post-upgrade optional steps:**
   - **Enable `https://webmail.<domain>` on existing mail domains:** Add an `A` record for `webmail` -> your VPS IPv4, then click **Issue Mail & Webmail SSL** once on each domain in **Admin -> Mail Server** (expands the existing `mail.<domain>` cert into a SAN cert with zero mail downtime).
   - **Enable customer self-service password-reset emails:** Set **System From Email** in **Admin -> Settings** (must be a verified sender if using an SMTP relay like Brevo, SES, or Mailgun).

#### Routine Future Updates
Run either:
```bash
sudo wpcloud update
```
or pull manually and re-run the installer:
```bash
cd /opt/wpcloud/app
sudo git pull origin main
sudo ./scripts/install.sh
```
Both methods preserve `/opt/wpcloud/config/secrets.env`, `/opt/wpcloud/config/config.json` domain settings, `/opt/wpcloud/data/panel-db.json`, existing WordPress files/owners under `/opt/wpcloud/sites/`, mail storage under `/opt/wpcloud/mail/`, and live Nginx/MariaDB/PHP-FPM processes with **zero downtime for hosted sites**.

---

## Clean Uninstaller & Full Removal

### Option A: Remove Panel Only (Keeps WordPress Sites Running)
```bash
sudo ./scripts/uninstall.sh
```
- Stops and removes `wpcloud-panel.service`, `wpcloud-agent.service`, and `/usr/local/bin/wpcloud`.
- Removes `/opt/wpcloud/app` and `/opt/wpcloud/data`.
- Leaves `/opt/wpcloud/sites/` and `/opt/wpcloud/nginx/` intact so hosted WordPress sites continue serving traffic.

### Option B: Full Clean Purge
```bash
sudo ./scripts/uninstall.sh --full
```
- Removes `/etc/nginx/conf.d/wpcloud.conf`, WPCloud PHP-FPM pool symlinks, UFW rules, and `/opt/wpcloud`.
- External apps, PM2, Node.js/`npm`, and `/etc/nginx/sites-enabled/` remain 100% untouched.

---

## License
MIT License. Built for hosting operators, agencies, and VPS administrators running multi-tenant self-hosted WordPress & email on Ubuntu 24.04 LTS.
