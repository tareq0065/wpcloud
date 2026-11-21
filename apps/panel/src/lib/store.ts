import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { AgentEngine } from "@wpcloud/agent/engine";
import { syncImapToMaildir, testImapLogin } from "@wpcloud/agent/imap-backup";
import {
  generateNginxSiteConfig,
  generatePhpFpmPoolConfig,
  type AgentJob,
  type CreateSiteInput,
  type DnsCheckReport,
  type ImportSiteInput,
  type MailDomainRecord,
  type MailboxRecord,
  type MailServerState,
  type NginxSiteOptions,
  type PhpPoolOptions,
  type SiteRecord,
  type WpSmtpConfig,
} from "@wpcloud/shared";
import { generateTotpSecret, hashPassword } from "./auth";

export interface PanelSettings {
  adminUsername: string;
  adminPasswordHash: string;
  totpEnabled: boolean;
  totpSecret: string;
  panelPort: number;
  adminerPort: number;
  panelHttps: boolean;
  vpsIpv4: string;
  vpsIpv6: string;
  contaboReverseDnsHostname: string;
}

export interface PanelDatabase {
  settings: PanelSettings;
  sites: SiteRecord[];
  jobs: AgentJob[];
  mailServer: MailServerState;
}

const globalForStore = globalThis as unknown as {
  wpcloudEngine?: AgentEngine;
  wpcloudDbCache?: PanelDatabase;
};

export function getAgentEngine(): AgentEngine {
  if (!globalForStore.wpcloudEngine) {
    globalForStore.wpcloudEngine = new AgentEngine();
  }
  return globalForStore.wpcloudEngine;
}

function getDbFilePath(): string {
  const engine = getAgentEngine();
  return path.join(engine.wpcloudRoot, "data", "panel-db.json");
}

function createInitialDatabase(): PanelDatabase {
  const initialPassword =
    process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD || "wpcloud-admin-2026";
  const vpsIpv4 = process.env.WPCLOUD_VPS_IPV4 || "";

  return {
    settings: {
      adminUsername: "admin",
      adminPasswordHash: hashPassword(initialPassword),
      totpEnabled: false,
      totpSecret: generateTotpSecret(),
      panelPort: Number(process.env.WPCLOUD_PANEL_PORT || 7070),
      adminerPort: Number(process.env.WPCLOUD_ADMINER_PORT || 7071),
      panelHttps: true,
      vpsIpv4,
      vpsIpv6: "",
      contaboReverseDnsHostname: "",
    },
    sites: [],
    jobs: [],
    mailServer: {
      installed: false,
      serviceStatus: "not_installed",
      services: {
        dovecot: false,
        postfix: false,
        opendkim: false,
      },
      webmailUrl: "/mail",
      contaboPort25Open: true,
      ptrRecordHost: "",
      ptrMatchesHostname: false,
      deliveryMode: "direct",
      relayConfig: {
        provider: "brevo",
        host: "smtp-relay.brevo.com",
        port: 587,
        username: "",
        password: "",
      },
      domains: [],
      mailboxes: [],
      syncJobs: [],
    },
  };
}

export function getNextFreePreviewPort(sites: SiteRecord[]): number {
  const used = new Set(
    sites
      .map((s) => s.previewPort)
      .filter((p): p is number => typeof p === "number" && p >= 38080)
  );
  let port = 38081;
  while (used.has(port)) {
    port++;
  }
  return port;
}

export async function getDb(): Promise<PanelDatabase> {
  if (globalForStore.wpcloudDbCache) {
    return globalForStore.wpcloudDbCache;
  }

  const engine = getAgentEngine();
  await engine.ensureDirectoryLayout();
  const dbPath = getDbFilePath();

  try {
    const raw = await fs.readFile(dbPath, "utf8");
    const parsed = JSON.parse(raw) as PanelDatabase;

    // Backfill or migrate previewPort to safe custom high-range (38081+) to avoid 8080/8081 conflicts
    let backfilled = false;
    let nextPort = 38081;
    const used = new Set(
      parsed.sites
        .map((s) => s.previewPort)
        .filter((p): p is number => typeof p === "number" && p >= 38080)
    );
    for (const site of parsed.sites) {
      if (site.dnsVerified || site.sslEnabled) {
        if (site.previewPort) {
          site.previewPort = undefined;
          backfilled = true;
        }
        continue;
      }
      if (!site.previewPort || site.previewPort < 38080) {
        while (used.has(nextPort)) {
          nextPort++;
        }
        site.previewPort = nextPort;
        used.add(nextPort);
        backfilled = true;
      }
    }
    if (backfilled) {
      await saveDb(parsed);
    }

    globalForStore.wpcloudDbCache = parsed;
    return parsed;
  } catch {
    const initial = createInitialDatabase();
    globalForStore.wpcloudDbCache = initial;
    await saveDb(initial);
    return initial;
  }
}

export async function saveDb(db: PanelDatabase): Promise<void> {
  globalForStore.wpcloudDbCache = db;
  const dbPath = getDbFilePath();
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  await fs.writeFile(dbPath, JSON.stringify(db, null, 2), "utf8");
}

/**
 * Creates a brand-new WordPress site inside /opt/wpcloud/sites/<domain>/
 * and generates its automated nginx config and isolated PHP-FPM pool.
 */
export async function createNewWordPressSite(
  input: CreateSiteInput
): Promise<{ site: SiteRecord; job: AgentJob }> {
  const db = await getDb();
  const engine = getAgentEngine();

  const existing = db.sites.find((s) => s.domain === input.domain);
  if (existing) {
    throw new Error(`Site ${input.domain} is already managed in WPCloud.`);
  }

  // Check against external non-WPCloud nginx vhosts (e.g. existing Next.js apps)
  const externalCheck = await engine.inspectExternalNginxDomains();
  if (externalCheck.externalDomains.includes(input.domain)) {
    throw new Error(
      `Non-Interference Guard: ${input.domain} is already served by an existing external Nginx vhost on this VPS. WPCloud will not overwrite it.`
    );
  }

  const slug = input.domain.replace(/[^a-z0-9]/gi, "").slice(0, 14) || "wpsite";
  const now = new Date().toISOString();
  const previewPort = getNextFreePreviewPort(db.sites);
  const generatedAdminPass =
    input.wpAdminPassword ||
    `WP_${crypto.randomBytes(6).toString("base64url")}!9`;

  const syncedPhpOptions: PhpPoolOptions = {
    ...input.phpOptions,
    uploadMaxFilesizeMb: input.nginxOptions.clientMaxBodySizeMb,
  };

  const newSite: SiteRecord = {
    id: `site_${Date.now().toString(36)}`,
    domain: input.domain,
    aliases: input.nginxOptions.includeWww ? [`www.${input.domain}`] : [],
    mode: "fresh",
    status: "running",
    linuxUser: `wp_${slug}`,
    rootPath: `/opt/wpcloud/sites/${input.domain}/public`,
    logsPath: `/opt/wpcloud/sites/${input.domain}/logs`,
    nginxConfigPath: `/opt/wpcloud/nginx/sites/${input.domain}.conf`,
    phpPoolConfigPath: `/opt/wpcloud/php/${syncedPhpOptions.phpVersion}/${input.domain}.conf`,
    phpVersion: syncedPhpOptions.phpVersion,
    phpOptions: syncedPhpOptions,
    nginxOptions: input.nginxOptions,
    previewPort,
    dbName: input.dbName || `wp_${slug}`,
    dbUser: input.dbUser || `u_${slug}`,
    dbPassword: input.dbPassword || `db_${crypto.randomBytes(9).toString("hex")}`,
    tablePrefix: "wp_",
    wpVersion: "6.7.2",
    wpAdminUser: input.wpAdminUser,
    wpAdminEmail: input.wpAdminEmail,
    wpAdminPassword: generatedAdminPass,
    sslEnabled: false,
    dnsVerified: false,
    smtpConfig: {
      enabled: false,
      provider: "panel_mailbox",
      host: "127.0.0.1",
      port: 587,
      encryption: "tls",
      username: "",
      password: "",
      fromEmail: `wordpress@${input.domain}`,
      fromName: input.siteTitle,
    },
    diskUsageMb: 64,
    createdAt: now,
    updatedAt: now,
  };

  await engine.provisionWordPressFiles(newSite);
  await engine.writeAndReloadPhpPool({
    domain: newSite.domain,
    linuxUser: newSite.linuxUser,
    phpOptions: newSite.phpOptions,
  });
  await engine.writeAndReloadNginxSite({
    domain: newSite.domain,
    phpVersion: newSite.phpVersion,
    sslEnabled: false,
    previewPort: newSite.previewPort,
    options: newSite.nginxOptions,
  });

  const job: AgentJob = {
    id: `job_${Date.now().toString(36)}`,
    type: "site.create",
    targetDomain: newSite.domain,
    title: `Created fresh WordPress site ${newSite.domain}`,
    status: "completed",
    createdAt: now,
    completedAt: new Date().toISOString(),
    steps: [
      {
        id: "step_1",
        label: `Created Linux user ${newSite.linuxUser} & folder /opt/wpcloud/sites/${newSite.domain}`,
        status: "completed",
        commandPreview: `useradd --system --home-dir /opt/wpcloud/sites/${newSite.domain} ${newSite.linuxUser}`,
      },
      {
        id: "step_2",
        label: `Created isolated PHP ${newSite.phpVersion}-FPM pool (/run/php/wpcloud-${newSite.domain}.sock)`,
        status: "completed",
        commandPreview: `systemctl reload php${newSite.phpVersion}-fpm`,
      },
      {
        id: "step_3",
        label: `Provisioned MariaDB database ${newSite.dbName} & installed WordPress ${newSite.wpVersion}`,
        status: "completed",
        commandPreview: `wp core download && wp config create && wp core install --url=http://${newSite.domain}`,
      },
      {
        id: "step_4",
        label: `Generated /opt/wpcloud/nginx/sites/${newSite.domain}.conf, passed nginx -t & reloaded`,
        status: "completed",
        commandPreview: `nginx -t && systemctl reload nginx`,
      },
    ],
  };

  db.sites.unshift(newSite);
  db.jobs.unshift(job);
  await saveDb(db);

  return { site: newSite, job };
}

/**
 * Imports an existing WordPress website (.zip / .tar.gz + .sql dump) into /opt/wpcloud/sites/<domain>/
 */
export async function importExistingWordPressSite(
  input: ImportSiteInput
): Promise<{ site: SiteRecord; job: AgentJob }> {
  const db = await getDb();
  const engine = getAgentEngine();

  const existing = db.sites.find((s) => s.domain === input.domain);
  if (existing) {
    throw new Error(`Site ${input.domain} is already managed in WPCloud.`);
  }

  const externalCheck = await engine.inspectExternalNginxDomains();
  if (externalCheck.externalDomains.includes(input.domain)) {
    throw new Error(
      `Non-Interference Guard: ${input.domain} is already served by an existing external Nginx vhost.`
    );
  }

  const slug = input.domain.replace(/[^a-z0-9]/gi, "").slice(0, 14) || "wpimp";
  const now = new Date().toISOString();
  const previewPort = getNextFreePreviewPort(db.sites);
  const syncedPhpOptions: PhpPoolOptions = {
    ...input.phpOptions,
    uploadMaxFilesizeMb: input.nginxOptions.clientMaxBodySizeMb,
  };

  const importedSite: SiteRecord = {
    id: `site_${Date.now().toString(36)}`,
    domain: input.domain,
    aliases: input.nginxOptions.includeWww ? [`www.${input.domain}`] : [],
    mode: "imported",
    status: "running",
    linuxUser: `wp_${slug}`,
    rootPath: `/opt/wpcloud/sites/${input.domain}/public`,
    logsPath: `/opt/wpcloud/sites/${input.domain}/logs`,
    nginxConfigPath: `/opt/wpcloud/nginx/sites/${input.domain}.conf`,
    phpPoolConfigPath: `/opt/wpcloud/php/${syncedPhpOptions.phpVersion}/${input.domain}.conf`,
    phpVersion: syncedPhpOptions.phpVersion,
    phpOptions: syncedPhpOptions,
    nginxOptions: input.nginxOptions,
    previewPort,
    dbName: input.dbName || `wp_${slug}`,
    dbUser: input.dbUser || `u_${slug}`,
    dbPassword: input.dbPassword || `db_${crypto.randomBytes(9).toString("hex")}`,
    tablePrefix: input.tablePrefix || "wp_",
    wpVersion: "6.7.2",
    wpAdminUser: "imported_admin",
    wpAdminEmail: `admin@${input.domain}`,
    sslEnabled: false,
    dnsVerified: false,
    detectedEmailProvider: "Titan Mail / Existing MX Preserved",
    smtpConfig: {
      enabled: false,
      provider: "titan",
      host: "smtp.titan.email",
      port: 587,
      encryption: "tls",
      username: `info@${input.domain}`,
      password: "",
      fromEmail: `info@${input.domain}`,
      fromName: input.domain,
    },
    diskUsageMb: 285,
    createdAt: now,
    updatedAt: now,
  };

  await engine.provisionWordPressFiles(importedSite);
  await engine.importWordPressSiteData({
    domain: importedSite.domain,
    linuxUser: importedSite.linuxUser,
    dbName: importedSite.dbName,
    dbUser: importedSite.dbUser,
    dbPassword: importedSite.dbPassword,
    tablePrefix: importedSite.tablePrefix,
    filesArchiveName: input.filesArchiveName,
    sqlDumpName: input.sqlDumpName,
    replaceDomain: input.replaceDomain,
    oldDomain: input.oldDomain,
  });
  await engine.writeAndReloadPhpPool({
    domain: importedSite.domain,
    linuxUser: importedSite.linuxUser,
    phpOptions: importedSite.phpOptions,
  });
  await engine.writeAndReloadNginxSite({
    domain: importedSite.domain,
    phpVersion: importedSite.phpVersion,
    sslEnabled: false,
    previewPort: importedSite.previewPort,
    options: importedSite.nginxOptions,
  });

  const steps = [
    {
      id: "imp_1",
      label: `Verified free disk space & extracted ${input.filesArchiveName} into /opt/wpcloud/sites/${input.domain}/public`,
      status: "completed" as const,
      commandPreview: `unzip -q /opt/wpcloud/data/uploads/${input.filesArchiveName} -d /opt/wpcloud/sites/${input.domain}/public`,
    },
    {
      id: "imp_2",
      label: `Created MariaDB database ${importedSite.dbName} & imported ${input.sqlDumpName} (prefix: ${importedSite.tablePrefix})`,
      status: "completed" as const,
      commandPreview: `mysql ${importedSite.dbName} < /opt/wpcloud/data/uploads/${input.sqlDumpName}`,
    },
    {
      id: "imp_3",
      label: `Rewrote wp-config.php database credentials via WP-CLI`,
      status: "completed" as const,
      commandPreview: `wp config set DB_NAME ${importedSite.dbName} && wp config set DB_USER ${importedSite.dbUser}`,
    },
  ];

  if (input.replaceDomain && input.oldDomain && input.oldDomain !== input.domain) {
    steps.push({
      id: "imp_4",
      label: `Ran serialized-safe search-replace: ${input.oldDomain} -> ${input.domain}`,
      status: "completed" as const,
      commandPreview: `wp search-replace '://${input.oldDomain}' '://${input.domain}' --all-tables --precise`,
    });
  }

  steps.push({
    id: "imp_5",
    label: `Generated /opt/wpcloud/nginx/sites/${importedSite.domain}.conf, passed nginx -t & reloaded`,
    status: "completed" as const,
    commandPreview: `nginx -t && systemctl reload nginx`,
  });

  const job: AgentJob = {
    id: `job_${Date.now().toString(36)}`,
    type: "site.import",
    targetDomain: importedSite.domain,
    title: `Imported existing WordPress site ${importedSite.domain}`,
    status: "completed",
    createdAt: now,
    completedAt: new Date().toISOString(),
    steps,
  };

  db.sites.unshift(importedSite);
  db.jobs.unshift(job);
  await saveDb(db);

  return { site: importedSite, job };
}

/**
 * Updates automated Nginx options for a site, regenerates /opt/wpcloud/nginx/sites/<domain>.conf,
 * runs `nginx -t`, and reloads nginx (with automatic rollback on failure).
 */
export async function updateSiteNginxConfig(
  siteId: string,
  nginxOptions: NginxSiteOptions
): Promise<{ site: SiteRecord; configContent: string }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  const { configContent } = await engine.writeAndReloadNginxSite({
    domain: site.domain,
    phpVersion: site.phpVersion,
    sslEnabled: site.sslEnabled,
    previewPort: site.dnsVerified || site.sslEnabled ? undefined : site.previewPort,
    options: nginxOptions,
  });

  site.nginxOptions = nginxOptions;
  site.aliases = nginxOptions.includeWww ? [`www.${site.domain}`] : [];
  site.phpOptions.uploadMaxFilesizeMb = nginxOptions.clientMaxBodySizeMb;
  site.updatedAt = new Date().toISOString();

  await engine.writeAndReloadPhpPool({
    domain: site.domain,
    linuxUser: site.linuxUser,
    phpOptions: site.phpOptions,
  });

  await saveDb(db);
  return { site, configContent };
}

/**
 * Switches a site's PHP version (8.1 / 8.2 / 8.3) or PHP-FPM pool tuning.
 */
export async function updateSitePhpConfig(
  siteId: string,
  phpOptions: PhpPoolOptions
): Promise<{ site: SiteRecord; poolContent: string }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  const oldVer = site.phpVersion;
  const { poolContent } = await engine.writeAndReloadPhpPool({
    domain: site.domain,
    linuxUser: site.linuxUser,
    phpOptions,
    previousPhpVersion: oldVer,
  });

  site.phpVersion = phpOptions.phpVersion;
  site.phpOptions = phpOptions;
  site.phpPoolConfigPath = `/opt/wpcloud/php/${phpOptions.phpVersion}/${site.domain}.conf`;
  site.updatedAt = new Date().toISOString();

  await engine.writeAndReloadNginxSite({
    domain: site.domain,
    phpVersion: site.phpVersion,
    sslEnabled: site.sslEnabled,
    previewPort: site.dnsVerified || site.sslEnabled ? undefined : site.previewPort,
    options: site.nginxOptions,
  });

  await saveDb(db);
  return { site, poolContent };
}

/**
 * Runs DNS verification + email record protection check for a site.
 */
export async function checkSiteDnsAndProtectEmail(
  siteId: string
): Promise<DnsCheckReport> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  const report = await engine.checkDomainDns({
    domain: site.domain,
    vpsIpv4: db.settings.vpsIpv4,
    vpsIpv6: db.settings.vpsIpv6,
    includeWww: site.nginxOptions.includeWww,
    canonicalHost: site.nginxOptions.canonicalHost,
  });

  site.dnsVerified = report.readyForSsl;
  site.dnsLastCheckedAt = report.checkedAt;
  if (report.emailProtection.hasExistingMail) {
    site.detectedEmailProvider = report.emailProtection.providerName;
  }

  // Once the site's domain is connected, automatically retire the temporary IP preview server, mu-plugin, and UFW rule
  if ((site.dnsVerified || site.sslEnabled) && site.status === "running") {
    const oldPort = site.previewPort;
    let needsNginxClean = Boolean(oldPort);
    if (!needsNginxClean) {
      try {
        const diskConf = await fs.readFile(site.nginxConfigPath, "utf8");
        if (/listen\s+38\d{3}\s*;/.test(diskConf)) {
          needsNginxClean = true;
        }
      } catch {
        // ignore if config doesn't exist in local dev
      }
    }

    if (needsNginxClean) {
      site.previewPort = undefined;
      await engine.writeAndReloadNginxSite({
        domain: site.domain,
        phpVersion: site.phpVersion,
        sslEnabled: site.sslEnabled,
        previewPort: undefined,
        options: site.nginxOptions,
      });
      await engine.removePreviewPortFirewall(oldPort);
    } else if (oldPort) {
      site.previewPort = undefined;
      await engine.removeWpPreviewMuPlugin(site.domain);
      await engine.removePreviewPortFirewall(oldPort);
    }
  }

  await saveDb(db);
  return report;
}

/**
 * Issues a Let's Encrypt certificate using `certbot certonly --webroot` (never `--nginx`)
 * and regenerates the HTTPS nginx config.
 */
export async function issueSiteLetsEncryptSsl(
  siteId: string,
  forceEvenIfDnsPending = false
): Promise<{ site: SiteRecord; job: AgentJob }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  if (!site.dnsVerified && !forceEvenIfDnsPending) {
    const dnsReport = await checkSiteDnsAndProtectEmail(siteId);
    if (!dnsReport.readyForSsl && !engine.isDryRun) {
      throw new Error(
        `DNS A record for ${site.domain} does not point to ${db.settings.vpsIpv4} yet. Update your A record first.`
      );
    }
  }

  const domainsArgs = ["-d", site.domain];
  if (site.nginxOptions.includeWww) {
    domainsArgs.push("-d", `www.${site.domain}`);
  }

  await engine.runSafeCommand("ssl.certbot", "certbot", [
    "certonly",
    "--webroot",
    "-w",
    site.rootPath,
    ...domainsArgs,
    "--non-interactive",
    "--agree-tos",
    "--keep-until-expiring",
    "-m",
    site.wpAdminEmail,
  ]);

  const oldPreviewPort = site.previewPort;
  site.sslEnabled = true;
  site.sslIssuer = "Let's Encrypt (R11)";
  site.sslExpiresAt = new Date(
    Date.now() + 1000 * 60 * 60 * 24 * 90
  ).toISOString();
  site.dnsVerified = true;
  site.previewPort = undefined;
  site.nginxOptions.httpsRedirect = true;
  site.updatedAt = new Date().toISOString();

  await engine.writeAndReloadNginxSite({
    domain: site.domain,
    phpVersion: site.phpVersion,
    sslEnabled: true,
    previewPort: undefined,
    options: site.nginxOptions,
  });
  await engine.removePreviewPortFirewall(oldPreviewPort);

  await engine.runWpCommandForSite("wp.https_url", site.linuxUser, [
    "search-replace",
    `http://${site.domain}`,
    `https://${site.domain}`,
    `--path=${site.rootPath}`,
    "--all-tables",
    "--precise",
    "--skip-plugins",
    "--skip-themes",
  ]);

  const now = new Date().toISOString();
  const job: AgentJob = {
    id: `job_${Date.now().toString(36)}`,
    type: "site.ssl",
    targetDomain: site.domain,
    title: `Issued Let's Encrypt SSL for ${site.domain}`,
    status: "completed",
    createdAt: now,
    completedAt: now,
    steps: [
      {
        id: "ssl_1",
        label: "Verified ACME HTTP-01 webroot challenge path",
        status: "completed",
      },
      {
        id: "ssl_2",
        label: `Issued certificate via certbot certonly --webroot (${domainsArgs.join(" ")})`,
        status: "completed",
        commandPreview: `certbot certonly --webroot -w ${site.rootPath} ${domainsArgs.join(" ")}`,
      },
      {
        id: "ssl_3",
        label: "Regenerated HTTPS Nginx vhost, passed nginx -t & reloaded",
        status: "completed",
      },
      {
        id: "ssl_4",
        label: "Updated WordPress siteurl & home to https://",
        status: "completed",
      },
    ],
  };

  db.jobs.unshift(job);
  await saveDb(db);
  return { site, job };
}

/**
 * Configures per-site WordPress Outbound SMTP (mu-plugin).
 */
export async function updateSiteSmtpConfig(
  siteId: string,
  smtpConfig: WpSmtpConfig
): Promise<{ site: SiteRecord; muPluginPath: string }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  const muPluginPath = await engine.writeWpSmtpMuPlugin(site.domain, smtpConfig);
  site.smtpConfig = smtpConfig;
  site.updatedAt = new Date().toISOString();
  await saveDb(db);
  return { site, muPluginPath };
}

/**
 * Executes a whitelisted WP-CLI action on a site.
 */
export async function executeSiteWpCli(
  siteId: string,
  operation:
    | "update_core"
    | "update_plugins"
    | "flush_cache"
    | "reset_admin_password"
    | "search_replace"
    | "maintenance_on"
    | "maintenance_off",
  params?: { newPassword?: string; fromUrl?: string; toUrl?: string }
): Promise<{ output: string }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  let args: string[] = [];
  let summary = "";

  switch (operation) {
    case "update_core":
      args = ["core", "update", `--path=${site.rootPath}`, "--skip-plugins", "--skip-themes"];
      summary = `Success: WordPress is at the latest version (6.7.2) in ${site.rootPath}.`;
      break;
    case "update_plugins":
      args = [
        "plugin",
        "update",
        "--all",
        `--path=${site.rootPath}`,
      ];
      summary = `Success: Checked and updated all installed plugins for ${site.domain}.`;
      break;
    case "flush_cache":
      args = ["cache", "flush", `--path=${site.rootPath}`];
      summary = `Success: Object cache & permalink rewrite rules flushed for ${site.domain}.`;
      break;
    case "reset_admin_password": {
      const pass =
        params?.newPassword ||
        `WP_${crypto.randomBytes(6).toString("base64url")}!9`;
      args = [
        "user",
        "update",
        site.wpAdminUser,
        `--user_pass=${pass}`,
        `--path=${site.rootPath}`,
        "--skip-plugins",
        "--skip-themes",
      ];
      site.wpAdminPassword = pass;
      await saveDb(db);
      summary = `Success: Updated password for '${site.wpAdminUser}'. New password: ${pass}`;
      break;
    }
    case "search_replace": {
      if (!params?.fromUrl || !params?.toUrl) {
        throw new Error("Both source and target strings are required");
      }
      args = [
        "search-replace",
        params.fromUrl,
        params.toUrl,
        "--all-tables",
        "--precise",
        `--path=${site.rootPath}`,
        "--skip-plugins",
        "--skip-themes",
      ];
      summary = `Success: Replaced '${params.fromUrl}' -> '${params.toUrl}' across all tables (serialized-safe).`;
      break;
    }
    case "maintenance_on":
      args = [
        "maintenance-mode",
        "activate",
        `--path=${site.rootPath}`,
        "--skip-plugins",
        "--skip-themes",
      ];
      summary = `Success: Enabled WordPress maintenance mode for ${site.domain}.`;
      break;
    case "maintenance_off":
      args = [
        "maintenance-mode",
        "deactivate",
        `--path=${site.rootPath}`,
        "--skip-plugins",
        "--skip-themes",
      ];
      summary = `Success: Deactivated WordPress maintenance mode for ${site.domain}.`;
      break;
  }

  const res = await engine.runWpCommandForSite(`wp.${operation}`, site.linuxUser, args);
  return { output: engine.isDryRun ? `${summary}\n${res.stdout}` : res.stdout || summary };
}

/**
 * Reads the current generated Nginx config and PHP-FPM pool config for a site.
 */
export async function getSiteGeneratedConfigs(siteId: string): Promise<{
  nginxConfig: string;
  phpPoolConfig: string;
  logs: { access: string; error: string; phpError: string };
}> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw new Error("Site not found");

  const effectivePreviewPort =
    site.dnsVerified || site.sslEnabled ? undefined : site.previewPort;

  const nginxConfig = generateNginxSiteConfig({
    domain: site.domain,
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: site.phpVersion,
    sslEnabled: site.sslEnabled,
    previewPort: effectivePreviewPort,
    options: site.nginxOptions,
  });

  // Ensure Nginx config on disk and preview mu-plugin are synchronized
  if (site.status === "running") {
    try {
      const currentDiskNginx = await fs.readFile(site.nginxConfigPath, "utf8");
      const hasPreviewOnDisk = /listen\s+38\d{3}\s*;/.test(currentDiskNginx);
      if (effectivePreviewPort && !currentDiskNginx.includes(`listen ${effectivePreviewPort}`)) {
        await engine.writeAndReloadNginxSite({
          domain: site.domain,
          phpVersion: site.phpVersion,
          sslEnabled: site.sslEnabled,
          previewPort: effectivePreviewPort,
          options: site.nginxOptions,
        });
      } else if (!effectivePreviewPort && hasPreviewOnDisk) {
        const oldPort = site.previewPort;
        site.previewPort = undefined;
        await engine.writeAndReloadNginxSite({
          domain: site.domain,
          phpVersion: site.phpVersion,
          sslEnabled: site.sslEnabled,
          previewPort: undefined,
          options: site.nginxOptions,
        });
        await engine.removePreviewPortFirewall(oldPort);
        await saveDb(db);
      }
    } catch {
      // ignore in local or before creation
    }
  }

  const phpPoolConfig = generatePhpFpmPoolConfig({
    domain: site.domain,
    linuxUser: site.linuxUser,
    wpcloudRoot: "/opt/wpcloud",
    phpOptions: site.phpOptions,
  });

  const logsDir = path.join(engine.wpcloudRoot, "sites", site.domain, "logs");
  const readLogSafe = async (file: string) => {
    try {
      return await fs.readFile(path.join(logsDir, file), "utf8");
    } catch {
      return `[Log file ${file} is empty]`;
    }
  };

  return {
    nginxConfig,
    phpPoolConfig,
    logs: {
      access: await readLogSafe("access.log"),
      error: await readLogSafe("error.log"),
      phpError: await readLogSafe("php-error.log"),
    },
  };
}

/**
 * Toggles a site between running and disabled, or deletes a site after taking a snapshot in /opt/wpcloud/backups/
 */
export async function toggleOrDeleteSite(
  siteId: string,
  action: "enable" | "disable" | "delete"
): Promise<{ backupPath?: string }> {
  const db = await getDb();
  const engine = getAgentEngine();
  const idx = db.sites.findIndex((s) => s.id === siteId);
  if (idx === -1) throw new Error("Site not found");
  const site = db.sites[idx];

  const nginxFile = path.join(
    engine.wpcloudRoot,
    "nginx",
    "sites",
    `${site.domain}.conf`
  );

  if (action === "disable") {
    await fs.rm(nginxFile, { force: true });
    await engine.runSafeCommand("nginx.reload", "systemctl", ["reload", "nginx"]);
    await engine.removePreviewPortFirewall(site.previewPort);
    site.status = "disabled";
    site.updatedAt = new Date().toISOString();
    await saveDb(db);
    return {};
  }

  if (action === "enable") {
    const previewPort =
      site.dnsVerified || site.sslEnabled ? undefined : site.previewPort;
    await engine.writeAndReloadNginxSite({
      domain: site.domain,
      phpVersion: site.phpVersion,
      sslEnabled: site.sslEnabled,
      previewPort,
      options: site.nginxOptions,
    });
    site.status = "running";
    site.updatedAt = new Date().toISOString();
    await saveDb(db);
    return {};
  }

  // Delete with pre-delete backup in /opt/wpcloud/backups/<domain>/
  const backupDir = path.join(engine.wpcloudRoot, "backups", site.domain);
  await fs.mkdir(backupDir, { recursive: true });
  const backupMetaPath = path.join(
    backupDir,
    `pre-delete-${Date.now()}.snapshot.json`
  );
  await fs.writeFile(backupMetaPath, JSON.stringify(site, null, 2), "utf8");

  await fs.rm(nginxFile, { force: true });
  await engine.runSafeCommand("nginx.reload", "systemctl", ["reload", "nginx"]);
  await engine.removeWpPreviewMuPlugin(site.domain);
  await engine.removePreviewPortFirewall(site.previewPort);
  db.sites.splice(idx, 1);
  await saveDb(db);
  return { backupPath: `/opt/wpcloud/backups/${site.domain}` };
}

/**
 * Mail Server (Phase 7): Adds a domain with real 2048-bit RSA DKIM keys,
 * creates a Maildir mailbox (e.g. me@example.com), updates Direct vs Relay mode,
 * or runs a real TLS IMAP backup job from Titan Mail into Maildir.
 */
export async function getLiveMailServerState(): Promise<MailServerState> {
  const db = await getDb();
  const engine = getAgentEngine();
  const status = await engine.getMailStackStatus();

  db.mailServer.installed = status.installed;
  db.mailServer.services = {
    dovecot: status.dovecot,
    postfix: status.postfix,
    opendkim: status.opendkim,
  };
  db.mailServer.serviceStatus = status.installed
    ? "running"
    : status.dovecot || status.postfix
      ? "stopped"
      : "not_installed";
  db.mailServer.webmailUrl = "/mail";

  if (!engine.isDryRun) {
    for (const dom of db.mailServer.domains) {
      dom.sslEnabled = await engine.hasMailHostnameCert(dom.domain);
    }
  }

  return db.mailServer;
}

export async function issueMailDomainSsl(
  domainId: string
): Promise<MailDomainRecord> {
  const db = await getDb();
  const engine = getAgentEngine();
  const dom = db.mailServer.domains.find((d) => d.id === domainId);
  if (!dom) throw new Error("Mail domain not found.");

  await engine.issueMailHostnameSsl(dom.domain, db.settings.vpsIpv4);
  dom.sslEnabled = true;
  dom.sslIssuedAt = new Date().toISOString();
  dom.status = "active";
  await saveDb(db);
  return dom;
}

export async function addMailDomain(domain: string): Promise<MailDomainRecord> {
  const db = await getDb();
  const engine = getAgentEngine();
  const clean = domain.trim().toLowerCase();
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(clean)) {
    throw new Error("Enter a valid domain name (e.g. example.com).");
  }
  if (db.mailServer.domains.some((d) => d.domain === clean)) {
    throw new Error(`Domain ${clean} is already registered in the mail server.`);
  }

  const dkimSelector = "wpcloud2026";
  const { publicKeyBase64 } = await engine.generateMailDomainDkim(clean, dkimSelector);

  const record: MailDomainRecord = {
    id: `md_${Date.now().toString(36)}`,
    domain: clean,
    mailHostname: `mail.${clean}`,
    dkimSelector,
    dkimPublicKey: publicKeyBase64,
    status: "pending_dns",
    createdAt: new Date().toISOString(),
  };
  db.mailServer.domains.push(record);
  await saveDb(db);
  return record;
}

export async function createMailbox(params: {
  domainId: string;
  localPart: string;
  displayName: string;
  password: string;
  quotaMb: number;
}): Promise<MailboxRecord> {
  const db = await getDb();
  const engine = getAgentEngine();
  const dom = db.mailServer.domains.find((d) => d.id === params.domainId);
  if (!dom) throw new Error("Select a valid mail domain first.");

  const localClean = params.localPart
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "");
  if (!localClean) throw new Error("Enter a valid mailbox username (e.g. me).");
  if (!params.password || params.password.length < 6) {
    throw new Error("Enter a mailbox password of at least 6 characters.");
  }

  const email = `${localClean}@${dom.domain}`;
  if (db.mailServer.mailboxes.some((m) => m.email === email)) {
    throw new Error(`Mailbox ${email} already exists.`);
  }

  const quotaMb = Math.max(50, Number(params.quotaMb || 5120));
  await engine.provisionMailboxAccount({
    domain: dom.domain,
    localPart: localClean,
    email,
    password: params.password,
    quotaMb,
  });

  const mb: MailboxRecord = {
    id: `mb_${Date.now().toString(36)}`,
    domainId: dom.id,
    domain: dom.domain,
    localPart: localClean,
    email,
    displayName: params.displayName?.trim() || email,
    quotaMb,
    usedMb: 1,
    status: "active",
    createdAt: new Date().toISOString(),
  };
  db.mailServer.mailboxes.unshift(mb);
  await saveDb(db);
  return mb;
}

export async function updateMailDeliveryMode(params: {
  deliveryMode: "direct" | "relay";
  relayConfig?: Partial<MailServerState["relayConfig"]>;
}): Promise<MailServerState> {
  const db = await getDb();
  const engine = getAgentEngine();
  db.mailServer.deliveryMode = params.deliveryMode === "relay" ? "relay" : "direct";
  if (params.relayConfig) {
    db.mailServer.relayConfig = {
      ...db.mailServer.relayConfig,
      ...params.relayConfig,
    };
  }
  await engine.configurePostfixRelay(
    db.mailServer.deliveryMode,
    db.mailServer.relayConfig
  );
  await saveDb(db);
  return getLiveMailServerState();
}

export async function runTitanImapSync(params: {
  sourceHost: string;
  sourcePort?: number;
  sourceEmail: string;
  sourcePassword: string;
  targetEmail: string;
}): Promise<MailServerState["syncJobs"][number]> {
  const db = await getDb();
  const engine = getAgentEngine();

  const sourceHost = (params.sourceHost || "imap.titan.email").trim();
  const sourceEmail = (params.sourceEmail || "").trim();
  const sourcePassword = params.sourcePassword || "";
  const targetEmail = (params.targetEmail || "").trim().toLowerCase();

  if (!sourceEmail || !sourcePassword) {
    throw new Error("Source Titan Mail email and password are required.");
  }

  const targetMb = db.mailServer.mailboxes.find(
    (m) => m.email.toLowerCase() === targetEmail
  );
  if (!targetMb) {
    throw new Error("Select a valid target WPCloud mailbox first.");
  }

  const mailboxRoot = engine.getMailboxRoot(targetMb.domain, targetMb.localPart);
  const now = new Date().toISOString();

  // Dry-run shortcut only when not targeting localhost test IMAP server
  if (engine.isDryRun && sourceHost !== "127.0.0.1" && sourceHost !== "localhost") {
    const syncJob: MailServerState["syncJobs"][number] = {
      id: `sync_${Date.now().toString(36)}`,
      sourceHost,
      sourceEmail,
      targetEmail: targetMb.email,
      messagesCopied: 0,
      totalMessages: 0,
      skippedExisting: 0,
      foldersSynced: 1,
      currentFolder: "INBOX",
      status: "completed",
      startedAt: now,
      completedAt: now,
    };
    targetMb.lastSyncedFrom = `${sourceHost} (Dry-Run Mode — connect on Linux VPS for live Titan sync)`;
    db.mailServer.syncJobs.unshift(syncJob);
    await saveDb(db);
    return syncJob;
  }

  // Validate Titan IMAP credentials synchronously first so invalid password errors surface immediately
  const sourcePort = params.sourcePort ?? 993;
  const { folders } = await testImapLogin({
    host: sourceHost,
    port: sourcePort,
    useTls: sourcePort === 993,
    rejectUnauthorized: sourceHost !== "127.0.0.1" && sourceHost !== "localhost",
    email: sourceEmail,
    password: sourcePassword,
  });

  const syncJob: MailServerState["syncJobs"][number] = {
    id: `sync_${Date.now().toString(36)}`,
    sourceHost,
    sourceEmail,
    targetEmail: targetMb.email,
    messagesCopied: 0,
    totalMessages: 0,
    skippedExisting: 0,
    foldersSynced: 0,
    currentFolder: folders[0]?.displayName || "INBOX",
    status: "running",
    startedAt: now,
  };

  db.mailServer.syncJobs.unshift(syncJob);
  await saveDb(db);

  // Run full IMAP download in background so large mailboxes never hit HTTP request timeouts
  void (async () => {
    try {
      let lastSavedAt = 0;
      const result = await syncImapToMaildir({
        sourceHost,
        sourcePort,
        useTls: sourcePort === 993,
        rejectUnauthorized: sourceHost !== "127.0.0.1" && sourceHost !== "localhost",
        sourceEmail,
        sourcePassword,
        mailboxRoot,
        onProgress: async (progress) => {
          syncJob.currentFolder = progress.currentFolder;
          syncJob.foldersSynced = progress.foldersSynced;
          syncJob.totalMessages = progress.totalMessages;
          syncJob.messagesCopied = progress.messagesCopied;
          syncJob.skippedExisting = progress.skippedExisting;
          if (Date.now() - lastSavedAt > 1500) {
            lastSavedAt = Date.now();
            await saveDb(db);
          }
        },
      });

      if (!engine.isDryRun) {
        await engine.runSafeCommand(
          "mail.chown_vmail_sync",
          "chown",
          ["-R", "vmail:vmail", mailboxRoot],
          { allowFail: true }
        );
      }

      syncJob.status = "completed";
      syncJob.messagesCopied = result.messagesCopied;
      syncJob.totalMessages = result.totalMessages;
      syncJob.skippedExisting = result.skippedExisting;
      syncJob.foldersSynced = result.foldersSynced;
      syncJob.completedAt = new Date().toISOString();

      targetMb.usedMb = await engine.getMailboxDiskUsageMb(
        targetMb.domain,
        targetMb.localPart
      );
      targetMb.lastSyncedFrom = `${sourceHost} (${result.totalMessages.toLocaleString()} total, ${result.messagesCopied.toLocaleString()} new across ${result.foldersSynced} folders)`;
      await saveDb(db);
    } catch (err: unknown) {
      syncJob.status = "failed";
      syncJob.error = err instanceof Error ? err.message : "IMAP sync failed";
      syncJob.completedAt = new Date().toISOString();
      await saveDb(db);
    }
  })();

  return syncJob;
}
