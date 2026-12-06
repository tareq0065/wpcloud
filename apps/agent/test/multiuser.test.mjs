import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NginxSiteOptionsSchema, PhpPoolOptionsSchema } from "@wpcloud/shared";
import { AgentEngine, listMaildirFolders } from "../dist/index.js";

function createTestSiteRecord(tmpRoot, overrides = {}) {
  const domain = overrides.domain || "client.org";
  const phpVersion = overrides.phpVersion || "8.3";
  const nginxOptions = NginxSiteOptionsSchema.parse(overrides.nginxOptions || {});
  const phpOptions = PhpPoolOptionsSchema.parse({
    phpVersion,
    ...(overrides.phpOptions || {}),
  });

  return {
    id: "site_test_1",
    ownerId: "usr_test_1",
    domain,
    aliases: nginxOptions.includeWww ? [`www.${domain}`] : [],
    mode: "fresh",
    status: "running",
    maintenanceReason: null,
    linuxUser: "wp_clientorg",
    rootPath: path.join(tmpRoot, "sites", domain, "public"),
    logsPath: path.join(tmpRoot, "sites", domain, "logs"),
    nginxConfigPath: path.join(tmpRoot, "nginx", "sites", `${domain}.conf`),
    phpPoolConfigPath: path.join(tmpRoot, "php", phpVersion, `${domain}.conf`),
    phpVersion,
    phpOptions,
    nginxOptions,
    dbName: "wp_clientorg",
    dbUser: "u_clientorg",
    dbPassword: "db_secret_password",
    tablePrefix: "wp_",
    wpVersion: "6.7.2",
    wpAdminUser: "wpadmin",
    wpAdminEmail: `admin@${domain}`,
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
      fromEmail: `wordpress@${domain}`,
      fromName: domain,
    },
    previewPort: 38081,
    diskUsageMb: 64,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

test("ensureMaintenancePage and writeAndReloadNginxSite maintenanceMode write 503 vhost preserving ACME", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-maint-test-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await engine.ensureDirectoryLayout();

    // Directory layout includes ssl/acme-webroot and nginx/snippets
    await fs.access(path.join(tmpRoot, "ssl", "acme-webroot"));
    await fs.access(path.join(tmpRoot, "nginx", "snippets"));

    const maintPath = await engine.ensureMaintenancePage();
    assert.equal(maintPath, path.join(tmpRoot, "nginx", "snippets", "maintenance.html"));
    const maintHtml = await fs.readFile(maintPath, "utf8");
    assert.match(maintHtml, /<!DOCTYPE html>/i);
    assert.match(maintHtml, /503/);

    const options = NginxSiteOptionsSchema.parse({
      includeWww: true,
      canonicalHost: "apex",
      httpsRedirect: true,
    });

    const maintResult = await engine.writeAndReloadNginxSite({
      domain: "client.org",
      phpVersion: "8.3",
      sslEnabled: true,
      previewPort: 38081,
      maintenanceMode: true,
      options,
    });

    assert.equal(maintResult.configPath, path.join(tmpRoot, "nginx", "sites", "client.org.conf"));
    assert.match(maintResult.configContent, /error_page 503 \/__wpcloud_maintenance\.html;/);
    assert.match(maintResult.configContent, /return 503;/);
    assert.match(maintResult.configContent, /location \^~ \/\.well-known\/acme-challenge\//);
    assert.match(maintResult.configContent, /return 301 https:\/\/client\.org\$request_uri;/);
    assert.match(
      maintResult.configContent,
      new RegExp(`alias ${maintPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")};`)
    );
    assert.doesNotMatch(maintResult.configContent, /fastcgi_pass/);
    assert.doesNotMatch(maintResult.configContent, /38081/);

    const diskConf = await fs.readFile(maintResult.configPath, "utf8");
    assert.equal(diskConf, maintResult.configContent);

    // Restoring maintenanceMode: false restores normal PHP vhost
    const restored = await engine.writeAndReloadNginxSite({
      domain: "client.org",
      phpVersion: "8.3",
      sslEnabled: true,
      maintenanceMode: false,
      options,
    });
    assert.match(restored.configContent, /fastcgi_pass unix:\/run\/php\/wpcloud-client\.org\.sock;/);
    assert.doesNotMatch(restored.configContent, /return 503;/);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("getDirectoryDiskUsageMb accurately reports non-zero MB for files and 0 for missing or empty directories", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-disk-test-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });

    const missingMb = await engine.getDirectoryDiskUsageMb(path.join(tmpRoot, "nonexistent"));
    assert.equal(missingMb, 0);

    const emptyDir = path.join(tmpRoot, "empty");
    await fs.mkdir(emptyDir, { recursive: true });
    assert.equal(await engine.getDirectoryDiskUsageMb(emptyDir), 0);

    const dataDir = path.join(tmpRoot, "payload", "nested");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, "archive.bin"), Buffer.alloc(2 * 1024 * 1024, 1));
    await fs.writeFile(path.join(tmpRoot, "payload", "extra.bin"), Buffer.alloc(512 * 1024, 2));

    const usedMb = await engine.getDirectoryDiskUsageMb(path.join(tmpRoot, "payload"));
    assert.ok(usedMb >= 2.4 && usedMb <= 2.6, `Expected ~2.5 MB, got ${usedMb}`);

    const smallDir = path.join(tmpRoot, "small");
    await fs.mkdir(smallDir, { recursive: true });
    await fs.writeFile(path.join(smallDir, "tiny.txt"), "hello wpcloud", "utf8");
    const smallMb = await engine.getDirectoryDiskUsageMb(smallDir);
    assert.ok(smallMb > 0, `Expected non-zero MB for tiny file, got ${smallMb}`);

    assert.equal(await engine.getDatabasesDiskUsageMb(["wp_clientorg"]), 0);
    assert.equal(await engine.getDatabasesDiskUsageMb(["invalid; DROP TABLE mysql.user;"]), 0);
    assert.equal(await engine.getDatabasesDiskUsageMb([]), 0);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("removeSiteResources saves backup snapshot, cleans nginx, php pool, and site directory, and guards paths", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-remove-site-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const site = createTestSiteRecord(tmpRoot);

    await engine.provisionWordPressFiles(site);
    await engine.writeAndReloadPhpPool({
      domain: site.domain,
      linuxUser: site.linuxUser,
      phpOptions: site.phpOptions,
    });
    await engine.writeAndReloadNginxSite({
      domain: site.domain,
      phpVersion: site.phpVersion,
      sslEnabled: false,
      previewPort: site.previewPort,
      options: site.nginxOptions,
    });

    const nginxPath = path.join(tmpRoot, "nginx", "sites", "client.org.conf");
    const phpPath = path.join(tmpRoot, "php", "8.3", "client.org.conf");
    const siteDir = path.join(tmpRoot, "sites", "client.org");
    await fs.access(nginxPath);
    await fs.access(phpPath);
    await fs.access(siteDir);

    const { backupPath } = await engine.removeSiteResources(site);
    assert.equal(backupPath, path.join(tmpRoot, "backups", "client.org"));

    const backupFiles = await fs.readdir(backupPath);
    assert.ok(backupFiles.some((f) => f.endsWith(".snapshot.json")));
    const snapshot = JSON.parse(
      await fs.readFile(path.join(backupPath, backupFiles[0]), "utf8")
    );
    assert.equal(snapshot.domain, "client.org");

    await assert.rejects(() => fs.access(nginxPath));
    await assert.rejects(() => fs.access(phpPath));
    await assert.rejects(() => fs.access(siteDir));

    const audit = engine.getAuditLog();
    assert.ok(audit.some((e) => e.action === "db.drop" && e.args.join(" ").includes("wp_clientorg")));

    // Reject path traversal outside wpcloudRoot
    await assert.rejects(() =>
      engine.removeSiteResources(createTestSiteRecord(tmpRoot, { domain: "../../etc" }))
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("deleteMailboxAccount and deleteMailDomainResources reclaim mail files, auth entries, DKIM, and nginx vhost", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-remove-mail-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await engine.generateMailDomainDkim("client.org");
    await engine.generateMailDomainDkim("other.org");

    const mbInfo = await engine.provisionMailboxAccount({
      domain: "client.org",
      localPart: "info",
      email: "info@client.org",
      password: "PasswordOne123!",
      quotaMb: 1024,
    });
    const mbSupport = await engine.provisionMailboxAccount({
      domain: "client.org",
      localPart: "support",
      email: "support@client.org",
      password: "PasswordTwo123!",
      quotaMb: 1024,
    });
    await engine.provisionMailboxAccount({
      domain: "other.org",
      localPart: "hello",
      email: "hello@other.org",
      password: "PasswordThree123!",
      quotaMb: 1024,
    });

    await engine.issueMailHostnameSsl("client.org", "203.0.113.10", 7070);
    const mailConfPath = path.join(tmpRoot, "nginx", "sites", "mail.client.org.conf");
    await fs.access(mailConfPath);

    // Delete single mailbox info@client.org
    await engine.deleteMailboxAccount("client.org", "info");

    const passwdAfterSingle = await fs.readFile(path.join(tmpRoot, "mail", "users.passwd"), "utf8");
    assert.doesNotMatch(passwdAfterSingle, /^info@client\.org:/m);
    assert.match(passwdAfterSingle, /^support@client\.org:/m);
    assert.match(passwdAfterSingle, /^hello@other\.org:/m);

    await assert.rejects(() => fs.access(mbInfo.mailboxRoot));
    await fs.access(mbSupport.mailboxRoot);
    assert.ok((await listMaildirFolders(mbSupport.maildirRoot)).length > 0);

    const infoAuth = await engine.verifyMailboxCredentials("info@client.org", "PasswordOne123!");
    assert.equal(infoAuth.valid, false);
    const supportAuth = await engine.verifyMailboxCredentials("support@client.org", "PasswordTwo123!");
    assert.equal(supportAuth.valid, true);

    // Delete entire mail domain client.org
    await engine.deleteMailDomainResources("client.org");

    await assert.rejects(() => fs.access(path.join(tmpRoot, "mail", "dkim", "client.org")));
    await assert.rejects(() => fs.access(path.join(tmpRoot, "mail", "mailboxes", "client.org")));
    await assert.rejects(() => fs.access(mailConfPath));

    const domainsAfter = await fs.readFile(path.join(tmpRoot, "mail", "domains"), "utf8");
    assert.doesNotMatch(domainsAfter, /^client\.org$/m);
    assert.match(domainsAfter, /^other\.org$/m);

    const passwdAfterDomain = await fs.readFile(path.join(tmpRoot, "mail", "users.passwd"), "utf8");
    assert.doesNotMatch(passwdAfterDomain, /@client\.org:/);
    assert.match(passwdAfterDomain, /^hello@other\.org:/m);

    const vmailboxAfterDomain = await fs.readFile(path.join(tmpRoot, "mail", "vmailbox"), "utf8");
    assert.doesNotMatch(vmailboxAfterDomain, /@client\.org /);
    assert.match(vmailboxAfterDomain, /^hello@other\.org /m);

    // Reject path traversal
    await assert.rejects(() => engine.deleteMailboxAccount("../etc", "passwd"));
    await assert.rejects(() => engine.deleteMailboxAccount("client.org", "../other"));
    await assert.rejects(() => engine.deleteMailDomainResources("../../etc"));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("configurePanelDomainsNginxAndSsl validates domains, detects collisions, writes admin/portal vhosts, and preserves existing site vhosts", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-panel-ssl-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await engine.ensureDirectoryLayout();

    // Existing WordPress site vhost that must NEVER be touched
    const existingSiteConfPath = path.join(tmpRoot, "nginx", "sites", "client.org.conf");
    const existingSiteContent = "# Untouched production WordPress site\nserver {\n    listen 80;\n    server_name client.org www.client.org;\n}\n";
    await fs.writeFile(existingSiteConfPath, existingSiteContent, "utf8");

    // Reject identical admin and portal domains
    await assert.rejects(
      () =>
        engine.configurePanelDomainsNginxAndSsl({
          adminDomain: "admin.example.com",
          portalDomain: "admin.example.com",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
          vpsIpv4: "203.0.113.10",
        }),
      /different|distinct|identical/i
    );

    // Reject collision with external nginx domains
    await assert.rejects(
      () =>
        engine.configurePanelDomainsNginxAndSsl({
          adminDomain: "app.existing-nextjs.com",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
        }),
      /external|collision|Non-Interference/i
    );

    // Reject collision with existing WPCloud site domain (apex or www) and mail hostnames
    await assert.rejects(
      () =>
        engine.configurePanelDomainsNginxAndSsl({
          adminDomain: "admin.example.com",
          portalDomain: "client.org",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
        }),
      /collision|existing|site/i
    );
    await assert.rejects(
      () =>
        engine.configurePanelDomainsNginxAndSsl({
          adminDomain: "www.client.org",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
        }),
      /collision|existing|site/i
    );

    // attemptSsl: false writes HTTP ACME + 404 only when no cert exists
    const noSslRes = await engine.configurePanelDomainsNginxAndSsl({
      adminDomain: "admin.example.com",
      portalDomain: "portal.example.com",
      letsencryptEmail: "ops@example.com",
      panelPort: 7070,
      attemptSsl: false,
    });
    assert.equal(noSslRes.adminSslReady, false);
    assert.equal(noSslRes.portalSslReady, false);
    const adminHttpOnly = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "01-wpcloud-admin.conf"),
      "utf8"
    );
    assert.match(adminHttpOnly, /return 404;/);
    assert.doesNotMatch(adminHttpOnly, /proxy_pass/);

    // Valid dual-domain setup
    const res = await engine.configurePanelDomainsNginxAndSsl({
      adminDomain: "admin.example.com",
      portalDomain: "portal.example.com",
      letsencryptEmail: "ops@example.com",
      panelPort: 7070,
      vpsIpv4: "203.0.113.10",
    });

    assert.equal(res.adminSslReady, true);
    assert.equal(res.portalSslReady, true);
    assert.deepEqual(res.warnings, []);

    const adminConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "01-wpcloud-admin.conf"),
      "utf8"
    );
    const portalConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "02-wpcloud-portal.conf"),
      "utf8"
    );

    assert.match(adminConf, /server_name admin\.example\.com;/);
    assert.match(adminConf, /proxy_set_header X-WPCloud-Surface "admin";/);
    assert.match(adminConf, /proxy_pass http:\/\/127\.0\.0\.1:7070;/);

    assert.match(portalConf, /server_name portal\.example\.com;/);
    assert.match(portalConf, /proxy_set_header X-WPCloud-Surface "portal";/);
    assert.match(portalConf, /proxy_pass http:\/\/127\.0\.0\.1:7070;/);

    // Existing site vhost remained byte-for-byte untouched
    assert.equal(await fs.readFile(existingSiteConfPath, "utf8"), existingSiteContent);

    // hasPanelDomainCert returns false in dryRun
    assert.equal(await engine.hasPanelDomainCert("admin.example.com"), false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("issueMailHostnameSsl issues SAN cert for mail + webmail and writes domain-locked HTTPS webmail proxy", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-webmail-ssl-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await engine.issueMailHostnameSsl("client.org", "203.0.113.10", 7070);

    const confPath = path.join(tmpRoot, "nginx", "sites", "mail.client.org.conf");
    const conf = await fs.readFile(confPath, "utf8");

    assert.match(conf, /server_name webmail\.client\.org;/);
    assert.match(conf, /proxy_set_header X-WPCloud-Surface "webmail";/);
    assert.match(conf, /proxy_set_header X-WPCloud-Webmail-Domain "client\.org";/);
    assert.match(
      conf,
      /ssl_certificate \/etc\/letsencrypt\/live\/mail\.client\.org\/fullchain\.pem;/
    );

    const certbotEntry = engine.getAuditLog().find((e) => e.action === "mail.certbot");
    assert.ok(certbotEntry);
    assert.ok(certbotEntry.args.includes("--expand"));
    assert.ok(certbotEntry.args.includes("--cert-name"));
    assert.ok(certbotEntry.args.includes("mail.client.org"));
    assert.ok(certbotEntry.args.includes("webmail.client.org"));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("configurePanelDomainsNginxAndSsl and issueMailHostnameSsl validate and reload Nginx after post-certbot rollback", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-rollback-test-"));
  try {
    // 1. Panel dual-domain post-certbot nginx -t failure must restore previous configs AND validate + reload Nginx
    const panelEngine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await panelEngine.ensureDirectoryLayout();

    const adminConfPath = path.join(tmpRoot, "nginx", "sites", "01-wpcloud-admin.conf");
    const portalConfPath = path.join(tmpRoot, "nginx", "sites", "02-wpcloud-portal.conf");
    const prevAdmin = "# previous admin config\n";
    const prevPortal = "# previous portal config\n";
    await fs.writeFile(adminConfPath, prevAdmin, "utf8");
    await fs.writeFile(portalConfPath, prevPortal, "utf8");

    const panelCalls = [];
    const origPanelRun = panelEngine.runSafeCommand.bind(panelEngine);
    panelEngine.runSafeCommand = async (action, binary, args, options) => {
      panelCalls.push({ action, binary, args });
      if (action === "nginx.test_panel_ssl") {
        return { exitCode: 1, stdout: "", stderr: "simulated ssl nginx -t failure" };
      }
      return origPanelRun(action, binary, args, options);
    };

    await assert.rejects(
      () =>
        panelEngine.configurePanelDomainsNginxAndSsl({
          adminDomain: "admin.example.com",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
          vpsIpv4: "203.0.113.10",
        }),
      /nginx -t failed/
    );

    assert.equal(await fs.readFile(adminConfPath, "utf8"), prevAdmin);
    assert.equal(await fs.readFile(portalConfPath, "utf8"), prevPortal);

    const failIdx = panelCalls.findIndex((c) => c.action === "nginx.test_panel_ssl");
    assert.ok(failIdx !== -1);
    const postFailPanelCalls = panelCalls.slice(failIdx + 1);
    const panelTestIdx = postFailPanelCalls.findIndex(
      (c) => c.binary === "nginx" && c.args.includes("-t")
    );
    const panelReloadIdx = postFailPanelCalls.findIndex(
      (c) => c.binary === "systemctl" && c.args[0] === "reload" && c.args[1] === "nginx"
    );
    assert.ok(panelTestIdx !== -1, "Expected nginx -t after panel SSL rollback");
    assert.ok(panelReloadIdx > panelTestIdx, "Expected systemctl reload nginx after nginx -t on panel SSL rollback");

    // 2. Mail+webmail post-certbot nginx -t failure must restore previous mail conf AND validate + reload Nginx
    const mailEngine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const mailConfPath = path.join(tmpRoot, "nginx", "sites", "mail.client.org.conf");
    const prevMail = "# previous mail config\n";
    await fs.writeFile(mailConfPath, prevMail, "utf8");

    const mailCalls = [];
    const origMailRun = mailEngine.runSafeCommand.bind(mailEngine);
    mailEngine.runSafeCommand = async (action, binary, args, options) => {
      mailCalls.push({ action, binary, args });
      if (action === "nginx.test_mail_webmail") {
        return { exitCode: 1, stdout: "", stderr: "simulated webmail nginx -t failure" };
      }
      return origMailRun(action, binary, args, options);
    };

    await assert.rejects(
      () => mailEngine.issueMailHostnameSsl("client.org", "203.0.113.10", 7070),
      /nginx -t failed/
    );

    assert.equal(await fs.readFile(mailConfPath, "utf8"), prevMail);

    const mailFailIdx = mailCalls.findIndex((c) => c.action === "nginx.test_mail_webmail");
    assert.ok(mailFailIdx !== -1);
    const postFailMailCalls = mailCalls.slice(mailFailIdx + 1);
    const mailTestIdx = postFailMailCalls.findIndex(
      (c) => c.binary === "nginx" && c.args.includes("-t")
    );
    const mailReloadIdx = postFailMailCalls.findIndex(
      (c) => c.binary === "systemctl" && c.args[0] === "reload" && c.args[1] === "nginx"
    );
    assert.ok(mailTestIdx !== -1, "Expected nginx -t after mail SSL rollback");
    assert.ok(mailReloadIdx > mailTestIdx, "Expected systemctl reload nginx after nginx -t on mail SSL rollback");
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("importWordPressSiteData validates uploadsDir containment inside data/uploads", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-import-dir-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await engine.ensureDirectoryLayout();

    const baseParams = {
      domain: "client.org",
      linuxUser: "wp_clientorg",
      dbName: "wp_clientorg",
      dbUser: "u_clientorg",
      dbPassword: "db_secret_password",
      tablePrefix: "wp_",
      filesArchiveName: "backup.zip",
      sqlDumpName: "dump.sql",
    };

    // Default uploadsDir and per-user subdirectory inside data/uploads succeed
    await engine.importWordPressSiteData(baseParams);
    await engine.importWordPressSiteData({
      ...baseParams,
      uploadsDir: path.join(tmpRoot, "data", "uploads", "usr_123"),
    });

    // UploadsDir outside data/uploads must be rejected
    await assert.rejects(
      () =>
        engine.importWordPressSiteData({
          ...baseParams,
          uploadsDir: path.join(tmpRoot, "sites"),
        }),
      /SAFETY GUARD|uploadsDir/i
    );
    await assert.rejects(
      () =>
        engine.importWordPressSiteData({
          ...baseParams,
          uploadsDir: "/etc",
        }),
      /SAFETY GUARD|uploadsDir/i
    );
    await assert.rejects(
      () =>
        engine.importWordPressSiteData({
          ...baseParams,
          uploadsDir: "../../etc",
        }),
      /SAFETY GUARD|uploadsDir/i
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("provisionMailboxAccount rejects traversal localParts and syncMailTlsSni resets Postfix when last mail cert is removed", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-mail-sec-"));
  try {
    const dryEngine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    await dryEngine.ensureDirectoryLayout();

    for (const badLocal of ["..", ".", "a..b", "../escape", ".hidden", "trail."]) {
      await assert.rejects(
        () =>
          dryEngine.provisionMailboxAccount({
            domain: "client.org",
            localPart: badLocal,
            email: `${badLocal}@client.org`,
            password: "MailPassword123!",
            quotaMb: 512,
          }),
        /Invalid mailbox local part|SAFETY GUARD/i
      );
    }

    // Ensure no traversal directories or auth files were created
    await assert.rejects(() =>
      fs.access(path.join(tmpRoot, "mail", "users.passwd"))
    );
    await assert.rejects(() =>
      fs.access(path.join(tmpRoot, "mail", "vmailbox"))
    );

    // syncMailTlsSni with zero active domain certs resets Postfix cert/key/SNI map to panel fallback and reloads Postfix
    const liveEngine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: false });
    await fs.mkdir(path.join(tmpRoot, "mail"), { recursive: true });
    const sniMapPath = path.join(tmpRoot, "mail", "sni_map");
    await fs.writeFile(sniMapPath, "mail.old.example key cert\n", "utf8");

    const calls = [];
    liveEngine.getMailDomainsWithCerts = async () => [];
    liveEngine.runSafeCommand = async (action, binary, args, options) => {
      calls.push({ action, binary, args, options });
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    await liveEngine.syncMailTlsSni(true);

    assert.equal(await fs.readFile(sniMapPath, "utf8"), "");
    const postconfCall = calls.find((c) => c.binary === "postconf");
    assert.ok(postconfCall, "Expected postconf -e reset when certs.length === 0");
    assert.ok(postconfCall.options?.allowFail);
    assert.ok(
      postconfCall.args.includes(
        `smtpd_tls_cert_file=${path.join(tmpRoot, "ssl", "panel", "cert.pem")}`
      )
    );
    assert.ok(
      postconfCall.args.includes(
        `smtpd_tls_key_file=${path.join(tmpRoot, "ssl", "panel", "key.pem")}`
      )
    );
    assert.ok(postconfCall.args.includes("tls_server_sni_maps="));

    const postfixReload = calls.find(
      (c) =>
        c.binary === "systemctl" &&
        c.args[0] === "reload" &&
        c.args[1] === "postfix"
    );
    assert.ok(postfixReload, "Expected systemctl reload postfix");
    assert.ok(postfixReload.options?.allowFail);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
