import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  NginxSiteOptionsSchema,
  PhpPoolOptionsSchema,
} from "@wpcloud/shared";
import { verifyPassword } from "../src/lib/auth-core.ts";
import { withDbLock, writeFileAtomic } from "../src/lib/db-mutex.ts";
import {
  addMailDomain,
  assignSiteOwner,
  canAccessOwner,
  clearCustomerPendingUploads,
  confirmCustomerPasswordReset,
  createMailbox,
  createNewWordPressSite,
  createUser,
  createUserResetLink,
  deleteMailDomain,
  deleteMailbox,
  deleteUser,
  evaluateCustomerLoginEligibility,
  executeSiteWpCli,
  getActorUploadDir,
  getAgentEngine,
  getDb,
  getSiteForActor,
  getSiteGeneratedConfigs,
  importExistingWordPressSite,
  listCustomerPendingUploads,
  reconcileAllUsersAndQuotas,
  reconcileUserStorageAndMaintenance,
  renewUserPlan,
  requestCustomerPasswordReset,
  resetStoreForTests,
  runTitanImapSync,
  toggleOrDeleteSite,
  updateCustomerPassword,
  updateSiteNginxConfig,
  updateSitePhpConfig,
  updateUser,
} from "../src/lib/store.ts";

const ADMIN_ACTOR = { role: "admin", id: "admin", username: "admin" };

async function withTempWpcloudRoot(fn) {
  const prevRoot = process.env.WPCLOUD_ROOT;
  const prevDryRun = process.env.WPCLOUD_DRY_RUN;
  const prevIpv4 = process.env.WPCLOUD_VPS_IPV4;
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-store-test-"));

  process.env.WPCLOUD_ROOT = tmpRoot;
  process.env.WPCLOUD_DRY_RUN = "1";
  process.env.WPCLOUD_VPS_IPV4 = "203.0.113.10";
  resetStoreForTests();

  try {
    await fn(tmpRoot);
  } finally {
    resetStoreForTests();
    if (prevRoot === undefined) delete process.env.WPCLOUD_ROOT;
    else process.env.WPCLOUD_ROOT = prevRoot;
    if (prevDryRun === undefined) delete process.env.WPCLOUD_DRY_RUN;
    else process.env.WPCLOUD_DRY_RUN = prevDryRun;
    if (prevIpv4 === undefined) delete process.env.WPCLOUD_VPS_IPV4;
    else process.env.WPCLOUD_VPS_IPV4 = prevIpv4;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

function makeCustomerActor(user) {
  return { role: "customer", id: user.id, email: user.email };
}

test("zero-downtime legacy migration preserves existing admin sites and backfills owners/settings/webmail", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    await fs.mkdir(path.join(tmpRoot, "config"), { recursive: true });
    await fs.mkdir(path.join(tmpRoot, "data"), { recursive: true });
    await fs.mkdir(path.join(tmpRoot, "nginx", "sites"), { recursive: true });
    await fs.mkdir(path.join(tmpRoot, "sites", "legacy.example", "public"), {
      recursive: true,
    });

    await fs.writeFile(
      path.join(tmpRoot, "config", "config.json"),
      JSON.stringify(
        {
          adminDomain: "admin.example.com",
          portalDomain: "portal.example.com",
          letsencryptEmail: "ops@example.com",
          panelPort: 7070,
          vpsIpv4: "203.0.113.10",
        },
        null,
        2
      ),
      "utf8"
    );

    const legacyNginxContent =
      "# Pre-upgrade vhost\nserver {\n    listen 80;\n    server_name legacy.example www.legacy.example;\n}\n";
    const legacyNginxPath = path.join(
      tmpRoot,
      "nginx",
      "sites",
      "legacy.example.conf"
    );
    await fs.writeFile(legacyNginxPath, legacyNginxContent, "utf8");

    const legacyIndexPath = path.join(
      tmpRoot,
      "sites",
      "legacy.example",
      "public",
      "index.php"
    );
    await fs.writeFile(legacyIndexPath, "<?php echo 'legacy';\n", "utf8");

    const preUpgradeDb = {
      settings: {
        adminUsername: "admin",
        adminPasswordHash: "salt:hash",
        totpEnabled: false,
        totpSecret: "JBSWY3DPEHPK3PXP",
        panelPort: 7070,
        adminerPort: 7071,
        panelHttps: true,
        vpsIpv4: "203.0.113.10",
        vpsIpv6: "",
        contaboReverseDnsHostname: "",
      },
      sites: [
        {
          id: "site_legacy_1",
          domain: "legacy.example",
          aliases: ["www.legacy.example"],
          mode: "fresh",
          status: "running",
          linuxUser: "wp_legacy",
          rootPath: "/opt/wpcloud/sites/legacy.example/public",
          logsPath: "/opt/wpcloud/sites/legacy.example/logs",
          nginxConfigPath: "/opt/wpcloud/nginx/sites/legacy.example.conf",
          phpPoolConfigPath: "/opt/wpcloud/php/8.3/legacy.example.conf",
          phpVersion: "8.3",
          phpOptions: PhpPoolOptionsSchema.parse({}),
          nginxOptions: NginxSiteOptionsSchema.parse({}),
          dbName: "wp_legacy",
          dbUser: "u_legacy",
          dbPassword: "secret",
          tablePrefix: "wp_",
          wpVersion: "6.7.2",
          wpAdminUser: "wpadmin",
          wpAdminEmail: "admin@legacy.example",
          sslEnabled: true,
          dnsVerified: true,
          smtpConfig: {
            enabled: false,
            provider: "panel_mailbox",
            host: "127.0.0.1",
            port: 587,
            encryption: "tls",
            username: "",
            password: "",
            fromEmail: "wordpress@legacy.example",
            fromName: "Legacy",
          },
          diskUsageMb: 64,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      jobs: [
        {
          id: "job_legacy_1",
          type: "site.create",
          targetDomain: "legacy.example",
          title: "Legacy site",
          status: "completed",
          steps: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      mailServer: {
        installed: true,
        serviceStatus: "running",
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
        domains: [
          {
            id: "md_legacy_1",
            domain: "legacy.example",
            mailHostname: "mail.legacy.example",
            dkimSelector: "wpcloud2026",
            dkimPublicKey: "MIGfMA0GCSqGSIb3DQEBAQUAA4",
            status: "active",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        mailboxes: [
          {
            id: "mb_legacy_1",
            domainId: "md_legacy_1",
            domain: "legacy.example",
            localPart: "info",
            email: "info@legacy.example",
            displayName: "Info",
            quotaMb: 5120,
            usedMb: 12,
            status: "active",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        syncJobs: [
          {
            id: "sync_legacy_1",
            sourceHost: "imap.titan.email",
            sourceEmail: "old@legacy.example",
            targetEmail: "info@legacy.example",
            messagesCopied: 10,
            status: "completed",
            startedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    };

    await fs.writeFile(
      path.join(tmpRoot, "data", "panel-db.json"),
      JSON.stringify(preUpgradeDb, null, 2),
      "utf8"
    );

    const db = await getDb();
    assert.deepEqual(db.users, []);
    assert.equal(db.settings.adminDomain, "admin.example.com");
    assert.equal(db.settings.portalDomain, "portal.example.com");
    assert.equal(db.settings.letsencryptEmail, "ops@example.com");
    assert.equal(db.settings.systemFromEmail, "");

    assert.equal(db.sites[0].ownerId, "admin");
    assert.equal(db.sites[0].maintenanceReason, undefined);
    assert.equal(db.jobs[0].ownerId, "admin");
    assert.equal(db.mailServer.domains[0].ownerId, "admin");
    assert.equal(
      db.mailServer.domains[0].webmailHostname,
      "webmail.legacy.example"
    );
    assert.equal(db.mailServer.mailboxes[0].ownerId, "admin");
    assert.equal(db.mailServer.syncJobs[0].ownerId, "admin");

    // Existing site files and Nginx config must remain byte-for-byte untouched
    assert.equal(await fs.readFile(legacyNginxPath, "utf8"), legacyNginxContent);
    assert.equal(
      await fs.readFile(legacyIndexPath, "utf8"),
      "<?php echo 'legacy';\n"
    );

    // Persisted atomically to disk
    const persisted = JSON.parse(
      await fs.readFile(path.join(tmpRoot, "data", "panel-db.json"), "utf8")
    );
    assert.deepEqual(persisted.users, []);
    assert.equal(persisted.sites[0].ownerId, "admin");
    assert.equal(
      persisted.mailServer.domains[0].webmailHostname,
      "webmail.legacy.example"
    );
  });
});

test("site and mail domain limit enforcement for customers while admin remains unlimited", async () => {
  await withTempWpcloudRoot(async () => {
    const user = await createUser({
      email: "customer@example.com",
      name: "Customer One",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const customerActor = makeCustomerActor(user);

    const makeSiteInput = (domain) => ({
      domain,
      siteTitle: domain,
      wpAdminUser: "wpadmin",
      wpAdminEmail: `admin@${domain}`,
      nginxOptions: NginxSiteOptionsSchema.parse({}),
      phpOptions: PhpPoolOptionsSchema.parse({}),
    });

    const s1 = await createNewWordPressSite(
      makeSiteInput("site-one.example"),
      customerActor
    );
    assert.equal(s1.site.ownerId, user.id);

    const s2 = await createNewWordPressSite(
      makeSiteInput("site-two.example"),
      customerActor
    );
    assert.equal(s2.site.ownerId, user.id);

    await assert.rejects(
      () =>
        createNewWordPressSite(
          makeSiteInput("site-three.example"),
          customerActor
        ),
      /limit/i
    );

    // Existing site domain can still be added as mail domain, but a 3rd unique domain is blocked
    const md1 = await addMailDomain("site-one.example", customerActor);
    assert.equal(md1.ownerId, user.id);
    assert.equal(md1.webmailHostname, "webmail.site-one.example");

    await assert.rejects(
      () => addMailDomain("third-mail.example", customerActor),
      /limit/i
    );

    // Admin is unlimited
    const adminSite = await createNewWordPressSite(
      makeSiteInput("admin-site.example"),
      ADMIN_ACTOR
    );
    assert.equal(adminSite.site.ownerId, "admin");
  });
});

test("storage exceeded triggers static 503 maintenance mode preserving ACME and recovers when limit increases or space is reclaimed", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    const adminSite = await createNewWordPressSite(
      {
        domain: "admin-keep.example",
        siteTitle: "Admin Site",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@admin-keep.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      ADMIN_ACTOR
    );

    const user = await createUser({
      email: "quota@example.com",
      name: "Quota User",
      password: "Password123!",
      maxSites: 3,
      storageLimitGb: 1, // 1024 MB
    });
    const customerActor = makeCustomerActor(user);

    const custSiteRes = await createNewWordPressSite(
      {
        domain: "quota-site.example",
        siteTitle: "Quota Site",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@quota-site.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      customerActor
    );

    const md = await addMailDomain("quota-site.example", customerActor);
    const mb = await createMailbox(
      {
        domainId: md.id,
        localPart: "info",
        displayName: "Info",
        password: "MailPassword123!",
        quotaMb: 5120, // should be capped at 1024 MB
      },
      customerActor
    );
    assert.equal(mb.quotaMb, 1024);

    // Simulate > 1024 MB usage in customer site directory via sparse file
    const bigFile = path.join(
      tmpRoot,
      "sites",
      "quota-site.example",
      "public",
      "huge-backup.bin"
    );
    await fs.writeFile(bigFile, "");
    await fs.truncate(bigFile, 1100 * 1024 * 1024);

    const reconciledOver = await reconcileUserStorageAndMaintenance(user.id);
    assert.equal(reconciledOver.storageExceeded, true);
    assert.ok(reconciledOver.storageUsedMb > 1024);
    assert.ok(reconciledOver.storageBreakdown.sitesMb > 1024);

    const dbOver = await getDb();
    const updatedCustSite = dbOver.sites.find(
      (s) => s.id === custSiteRes.site.id
    );
    assert.equal(updatedCustSite.maintenanceReason, "storage_exceeded");

    const custNginxPath = path.join(
      tmpRoot,
      "nginx",
      "sites",
      "quota-site.example.conf"
    );
    const custNginxMaint = await fs.readFile(custNginxPath, "utf8");
    assert.match(custNginxMaint, /return 503;/);
    assert.match(
      custNginxMaint,
      /location \^~ \/\.well-known\/acme-challenge\//
    );
    assert.doesNotMatch(custNginxMaint, /fastcgi_pass/);

    // Admin's existing site must remain completely untouched
    const updatedAdminSite = dbOver.sites.find(
      (s) => s.id === adminSite.site.id
    );
    assert.ok(!updatedAdminSite.maintenanceReason);
    const adminNginx = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "admin-keep.example.conf"),
      "utf8"
    );
    assert.doesNotMatch(adminNginx, /return 503;/);
    assert.match(adminNginx, /fastcgi_pass/);

    // Over-quota customer cannot create another site, mailbox, or run IMAP sync
    await assert.rejects(
      () =>
        createNewWordPressSite(
          {
            domain: "blocked-over-quota.example",
            siteTitle: "Blocked",
            wpAdminUser: "wpadmin",
            wpAdminEmail: "admin@blocked-over-quota.example",
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          customerActor
        ),
      /storage|quota/i
    );
    await assert.rejects(
      () =>
        createMailbox(
          {
            domainId: md.id,
            localPart: "sales",
            displayName: "Sales",
            password: "MailPassword123!",
            quotaMb: 256,
          },
          customerActor
        ),
      /storage|quota/i
    );
    await assert.rejects(
      () =>
        runTitanImapSync(
          {
            sourceHost: "imap.titan.email",
            sourceEmail: "old@quota-site.example",
            sourcePassword: "SecretPassword!",
            targetEmail: mb.email,
          },
          customerActor
        ),
      /storage|quota/i
    );

    // Raise limit to 2 GB and reconcile -> auto-restored
    await updateUser(user.id, { storageLimitGb: 2 });
    const reconciledRecovered = await reconcileUserStorageAndMaintenance(user.id);
    assert.equal(reconciledRecovered.storageExceeded, false);

    const dbRecovered = await getDb();
    const restoredCustSite = dbRecovered.sites.find(
      (s) => s.id === custSiteRes.site.id
    );
    assert.equal(restoredCustSite.maintenanceReason, null);
    const restoredNginx = await fs.readFile(custNginxPath, "utf8");
    assert.doesNotMatch(restoredNginx, /return 503;/);
    assert.match(restoredNginx, /fastcgi_pass/);
  });
});

test("annual renewal expiry blocks login without deleting sites, and autoRenew rolls Feb 29 anniversary forward", async () => {
  await withTempWpcloudRoot(async () => {
    const expiredUser = await createUser({
      email: "expired@example.com",
      name: "Expired Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
      billingCycleYears: 1,
      renewalDate: "2025-01-15T00:00:00.000Z",
      autoRenew: false,
    });
    const expiredActor = makeCustomerActor(expiredUser);

    await createNewWordPressSite(
      {
        domain: "expired-site.example",
        siteTitle: "Expired Site",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@expired-site.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      ADMIN_ACTOR,
      expiredUser.id
    );

    const checkExpired = await evaluateCustomerLoginEligibility(expiredUser);
    assert.equal(checkExpired.allowed, false);
    assert.equal(checkExpired.reason, "expired");
    assert.match(checkExpired.message, /2025-01-15/);
    assert.match(checkExpired.message, /administrator/i);

    // Customer with Feb 29 renewalDate and autoRenew: true
    const autoUser = await createUser({
      email: "autorenew@example.com",
      name: "Auto Renew Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
      billingCycleYears: 1,
      renewalDate: "2024-02-29T00:00:00.000Z",
      autoRenew: true,
    });

    await reconcileAllUsersAndQuotas();

    const dbAfterSweep = await getDb();
    // Expired user's site MUST NOT be deleted
    assert.ok(
      dbAfterSweep.sites.some(
        (s) =>
          s.domain === "expired-site.example" && s.ownerId === expiredUser.id
      )
    );

    const updatedAutoUser = dbAfterSweep.users.find(
      (u) => u.id === autoUser.id
    );
    assert.ok(Date.parse(updatedAutoUser.renewalDate) > Date.now());
    assert.match(updatedAutoUser.renewalDate, /-02-28T00:00:00\.000Z$/);

    const checkAuto = await evaluateCustomerLoginEligibility(updatedAutoUser);
    assert.equal(checkAuto.allowed, true);

    // Admin renewing expired customer restores login
    const renewed = await renewUserPlan(expiredUser.id, { years: 1 });
    assert.ok(Date.parse(renewed.renewalDate) > Date.now());
    const checkRenewed = await evaluateCustomerLoginEligibility(renewed);
    assert.equal(checkRenewed.allowed, true);

    // Suspended customer is blocked
    const suspended = await updateUser(expiredUser.id, { status: "suspended" });
    const checkSuspended = await evaluateCustomerLoginEligibility(suspended);
    assert.equal(checkSuspended.allowed, false);
    assert.equal(checkSuspended.reason, "suspended");
  });
});

test("safe user deletion rejects while resources exist (409) and succeeds after full site/mail cleanup", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    const user = await createUser({
      email: "cleanup@example.com",
      name: "Cleanup User",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const customerActor = makeCustomerActor(user);

    const { site } = await createNewWordPressSite(
      {
        domain: "cleanup-site.example",
        siteTitle: "Cleanup",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@cleanup-site.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      customerActor
    );
    const md = await addMailDomain("cleanup-site.example", customerActor);
    const mb = await createMailbox(
      {
        domainId: md.id,
        localPart: "hello",
        displayName: "Hello",
        password: "MailPassword123!",
        quotaMb: 512,
      },
      customerActor
    );

    const uploadDir = getActorUploadDir(customerActor);
    await fs.mkdir(uploadDir, { recursive: true });
    await fs.writeFile(path.join(uploadDir, "leftover.zip"), "zipbytes");

    await assert.rejects(
      () => deleteUser(user.id),
      (err) => err.statusCode === 409
    );

    const { backupPath } = await toggleOrDeleteSite(
      site.id,
      "delete",
      ADMIN_ACTOR
    );
    assert.ok(backupPath);
    await assert.rejects(() =>
      fs.access(path.join(tmpRoot, "sites", "cleanup-site.example"))
    );

    // Still owns a mail domain -> 409
    await assert.rejects(
      () => deleteUser(user.id),
      (err) => err.statusCode === 409
    );

    await deleteMailbox(mb.id, customerActor);
    await deleteMailDomain(md.id, customerActor);

    await deleteUser(user.id);
    const db = await getDb();
    assert.equal(
      db.users.find((u) => u.id === user.id),
      undefined
    );
    await assert.rejects(() => fs.access(uploadDir));
  });
});

test("customer isolation, PHP/Nginx caps, upload isolation, password reset & mutex serialization", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    const userA = await createUser({
      email: "alice@example.com",
      name: "Alice",
      password: "AlicePassword1!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const userB = await createUser({
      email: "bob@example.com",
      name: "Bob",
      password: "BobPassword1!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const actorA = makeCustomerActor(userA);
    const actorB = makeCustomerActor(userB);

    assert.equal(canAccessOwner(ADMIN_ACTOR, userA.id), true);
    assert.equal(canAccessOwner(actorA, userA.id), true);
    assert.equal(canAccessOwner(actorA, userB.id), false);
    assert.equal(canAccessOwner(actorA, "admin"), false);
    assert.equal(canAccessOwner(actorA, undefined), false);

    const adminSite = await createNewWordPressSite(
      {
        domain: "admin-only.example",
        siteTitle: "Admin Only",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@admin-only.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      ADMIN_ACTOR
    );

    const siteA = await createNewWordPressSite(
      {
        domain: "alice.example",
        siteTitle: "Alice Site",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@alice.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actorA
    );

    // Cross-tenant isolation: Bob cannot read/edit/delete Alice's or Admin's site
    assert.equal(await getSiteForActor(siteA.site.id, actorB), null);
    await assert.rejects(
      () => getSiteGeneratedConfigs(siteA.site.id, actorB),
      /forbidden|access/i
    );
    await assert.rejects(
      () => getSiteGeneratedConfigs(adminSite.site.id, actorA),
      /forbidden|access/i
    );
    await assert.rejects(
      () =>
        updateSitePhpConfig(
          siteA.site.id,
          PhpPoolOptionsSchema.parse({}),
          actorB
        ),
      /forbidden|access/i
    );
    await assert.rejects(
      () => toggleOrDeleteSite(siteA.site.id, "delete", actorB),
      /forbidden|access/i
    );
    await assert.rejects(
      () => executeSiteWpCli(siteA.site.id, "flush_cache", {}, actorB),
      /forbidden|access/i
    );

    // Customer PHP & Nginx safety caps
    await assert.rejects(() =>
      updateSitePhpConfig(
        siteA.site.id,
        {
          phpVersion: "8.3",
          memoryLimitMb: 2048,
          maxExecutionTime: 300,
          uploadMaxFilesizeMb: 128,
          maxChildren: 10,
        },
        actorA
      )
    );
    await assert.rejects(() =>
      updateSiteNginxConfig(
        siteA.site.id,
        {
          includeWww: true,
          canonicalHost: "apex",
          httpsRedirect: true,
          clientMaxBodySizeMb: 512,
          blockXmlRpc: true,
          staticCacheDays: 30,
          enableGzip: true,
          enableHsts: false,
          extraDirectives: "",
        },
        actorA
      )
    );

    const updatedNginx = await updateSiteNginxConfig(
      siteA.site.id,
      {
        includeWww: true,
        canonicalHost: "apex",
        httpsRedirect: true,
        clientMaxBodySizeMb: 128,
        blockXmlRpc: true,
        staticCacheDays: 30,
        enableGzip: true,
        enableHsts: false,
        extraDirectives: "add_header X-Injected 1;",
      },
      actorA
    );
    assert.equal(updatedNginx.site.nginxOptions.extraDirectives, "");

    // Upload isolation
    const uploadsRoot = path.join(tmpRoot, "data", "uploads");
    await fs.mkdir(uploadsRoot, { recursive: true });
    await fs.writeFile(path.join(uploadsRoot, "legacy.zip"), "zip");
    await fs.writeFile(path.join(uploadsRoot, "legacy.sql"), "sql");

    const dirA = getActorUploadDir(actorA);
    const dirB = getActorUploadDir(actorB);
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    await fs.writeFile(path.join(dirB, "bob.zip"), "zip");
    await fs.writeFile(path.join(dirB, "bob.sql"), "sql");
    await fs.writeFile(path.join(dirA, "alice.zip"), "zipdata");
    await fs.writeFile(path.join(dirA, "alice.sql"), "sqldata");

    // Alice cannot import legacy root uploads or Bob's uploads
    await assert.rejects(
      () =>
        importExistingWordPressSite(
          {
            domain: "steal-legacy.example",
            oldDomain: "",
            replaceDomain: false,
            forceHttpsReplace: false,
            tablePrefix: "wp_",
            filesArchiveName: "legacy.zip",
            sqlDumpName: "legacy.sql",
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          actorA
        ),
      /not found|upload/i
    );
    await assert.rejects(
      () =>
        importExistingWordPressSite(
          {
            domain: "steal-bob.example",
            oldDomain: "",
            replaceDomain: false,
            forceHttpsReplace: false,
            tablePrefix: "wp_",
            filesArchiveName: "bob.zip",
            sqlDumpName: "bob.sql",
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          actorA
        ),
      /not found|upload/i
    );

    // Admin CAN import legacy root uploads
    const adminImported = await importExistingWordPressSite(
      {
        domain: "admin-legacy-import.example",
        oldDomain: "",
        replaceDomain: false,
        forceHttpsReplace: false,
        tablePrefix: "wp_",
        filesArchiveName: "legacy.zip",
        sqlDumpName: "legacy.sql",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      ADMIN_ACTOR
    );
    assert.equal(adminImported.site.ownerId, "admin");

    // Alice CAN import from her own upload directory and engine receives her exact uploadsDir
    const engine = getAgentEngine();
    const origImport = engine.importWordPressSiteData.bind(engine);
    let capturedUploadsDir = null;
    engine.importWordPressSiteData = async (params) => {
      capturedUploadsDir = params.uploadsDir ?? null;
      return origImport(params);
    };
    try {
      const aliceImported = await importExistingWordPressSite(
        {
          domain: "alice-import.example",
          oldDomain: "",
          replaceDomain: false,
          forceHttpsReplace: false,
          tablePrefix: "wp_",
          filesArchiveName: "alice.zip",
          sqlDumpName: "alice.sql",
          nginxOptions: NginxSiteOptionsSchema.parse({}),
          phpOptions: PhpPoolOptionsSchema.parse({}),
        },
        actorA
      );
      assert.equal(aliceImported.site.ownerId, userA.id);
      assert.equal(capturedUploadsDir, dirA);
      assert.match(
        aliceImported.job.steps[0].commandPreview,
        new RegExp(`uploads/${userA.id}/alice\\.zip`)
      );
    } finally {
      engine.importWordPressSiteData = origImport;
    }

    // Alice lists and clears her pending uploads
    const pendingBefore = await listCustomerPendingUploads(userA.id);
    assert.equal(pendingBefore.files.length, 2);
    await clearCustomerPendingUploads(userA.id);
    const pendingAfter = await listCustomerPendingUploads(userA.id);
    assert.equal(pendingAfter.files.length, 0);

    // Password reset links + single-use reset confirm + change password
    const noMailReset = await requestCustomerPasswordReset(userA.email);
    assert.equal(noMailReset.sent, false);
    assert.equal(noMailReset.reason, "mail_not_configured");
    const noMailUnknown = await requestCustomerPasswordReset("nobody@example.com");
    assert.equal(noMailUnknown.sent, false);
    assert.equal(noMailUnknown.reason, "mail_not_configured");

    const { rawToken } = await createUserResetLink(userA.id);
    const resetUser = await confirmCustomerPasswordReset(
      rawToken,
      "NewAlicePass123!"
    );
    assert.equal(verifyPassword("NewAlicePass123!", resetUser.passwordHash), true);
    await assert.rejects(
      () => confirmCustomerPasswordReset(rawToken, "AnotherPass123!"),
      /invalid|expired/i
    );

    await assert.rejects(
      () =>
        updateCustomerPassword(
          userA.id,
          "WrongCurrentPass!",
          "ValidNewPass123!"
        ),
      /incorrect/i
    );
    const changed = await updateCustomerPassword(
      userA.id,
      "NewAlicePass123!",
      "FinalAlicePass123!"
    );
    assert.equal(verifyPassword("FinalAlicePass123!", changed.passwordHash), true);

    // Concurrent withDbLock + writeFileAtomic never lose updates and recover after errors
    const counterPath = path.join(tmpRoot, "data", "counter.json");
    await writeFileAtomic(counterPath, JSON.stringify({ count: 0 }));
    await assert.rejects(
      () =>
        withDbLock(async () => {
          throw new Error("simulated failure inside lock");
        }),
      /simulated failure/
    );
    await Promise.all(
      Array.from({ length: 12 }, () =>
        withDbLock(async () => {
          const cur = JSON.parse(await fs.readFile(counterPath, "utf8"));
          await new Promise((r) => setTimeout(r, 2));
          cur.count += 1;
          await writeFileAtomic(counterPath, JSON.stringify(cur));
        })
      )
    );
    const finalCounter = JSON.parse(await fs.readFile(counterPath, "utf8"));
    assert.equal(finalCounter.count, 12);

    // Cross-tenant mail isolation: Bob cannot add mailbox or delete Alice's mail domain
    const mdAlice = await addMailDomain("alice.example", actorA);
    await assert.rejects(
      () =>
        createMailbox(
          {
            domainId: mdAlice.id,
            localPart: "intruder",
            displayName: "Intruder",
            password: "MailPassword123!",
            quotaMb: 256,
          },
          actorB
        ),
      /forbidden|access/i
    );
    await assert.rejects(
      () => deleteMailDomain(mdAlice.id, actorB),
      /forbidden|access/i
    );
  });
});

test("over-quota recovery via deleting a site or clearing pending uploads lifts maintenance mode", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    const user = await createUser({
      email: "recover@example.com",
      name: "Recover User",
      password: "Password123!",
      maxSites: 3,
      storageLimitGb: 1,
    });
    const actor = makeCustomerActor(user);

    const s1 = await createNewWordPressSite(
      {
        domain: "recover-one.example",
        siteTitle: "Recover One",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@recover-one.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actor
    );
    const s2 = await createNewWordPressSite(
      {
        domain: "recover-two.example",
        siteTitle: "Recover Two",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@recover-two.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actor
    );

    // Over-quota triggered by site 1
    const bigSiteFile = path.join(
      tmpRoot,
      "sites",
      "recover-one.example",
      "public",
      "dump.tar.gz"
    );
    await fs.writeFile(bigSiteFile, "");
    await fs.truncate(bigSiteFile, 1100 * 1024 * 1024);
    await reconcileUserStorageAndMaintenance(user.id);

    const s2MaintConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "recover-two.example.conf"),
      "utf8"
    );
    assert.match(s2MaintConf, /return 503;/);

    // Deleting site 1 reclaims space and automatically lifts maintenance on site 2
    await toggleOrDeleteSite(s1.site.id, "delete", actor);
    const dbAfterDelete = await getDb();
    const userAfterDelete = dbAfterDelete.users.find((u) => u.id === user.id);
    assert.equal(userAfterDelete.storageExceeded, false);
    const s2AfterDelete = dbAfterDelete.sites.find((s) => s.id === s2.site.id);
    assert.equal(s2AfterDelete.maintenanceReason, null);
    const s2RestoredConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "recover-two.example.conf"),
      "utf8"
    );
    assert.doesNotMatch(s2RestoredConf, /return 503;/);

    // Over-quota triggered by pending upload -> clearing pending uploads lifts maintenance
    const uploadDir = getActorUploadDir(actor);
    await fs.mkdir(uploadDir, { recursive: true });
    const bigUpload = path.join(uploadDir, "big-upload.zip");
    await fs.writeFile(bigUpload, "");
    await fs.truncate(bigUpload, 1100 * 1024 * 1024);

    const overByUpload = await reconcileUserStorageAndMaintenance(user.id);
    assert.equal(overByUpload.storageExceeded, true);
    assert.ok(overByUpload.storageBreakdown.uploadsMb > 1024);

    const cleared = await clearCustomerPendingUploads(user.id);
    assert.equal(cleared.user.storageExceeded, false);
    assert.equal(cleared.user.storageBreakdown.uploadsMb, 0);
    const s2RestoredAgain = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "recover-two.example.conf"),
      "utf8"
    );
    assert.doesNotMatch(s2RestoredAgain, /return 503;/);
  });
});

test("cross-tenant linuxUser/dbName/dbUser collision and takeover prevention across fresh and imported sites", async () => {
  await withTempWpcloudRoot(async () => {
    const userA = await createUser({
      email: "tenant-a@example.com",
      name: "Tenant A",
      password: "Password123!",
      maxSites: 3,
      storageLimitGb: 5,
    });
    const userB = await createUser({
      email: "tenant-b@example.com",
      name: "Tenant B",
      password: "Password123!",
      maxSites: 3,
      storageLimitGb: 5,
    });
    const actorA = makeCustomerActor(userA);
    const actorB = makeCustomerActor(userB);

    // Two domains sharing identical first 14 alphanumeric characters ("clientportal12")
    const siteA = await createNewWordPressSite(
      {
        domain: "client-portal-123-a.example",
        siteTitle: "Tenant A Portal",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@client-portal-123-a.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actorA
    );
    const siteB = await createNewWordPressSite(
      {
        domain: "client-portal-123-b.example",
        siteTitle: "Tenant B Portal",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@client-portal-123-b.example",
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actorB
    );

    assert.notEqual(siteA.site.linuxUser, siteB.site.linuxUser);
    assert.notEqual(siteA.site.dbName, siteB.site.dbName);
    assert.notEqual(siteA.site.dbUser, siteB.site.dbUser);
    assert.ok(siteB.site.linuxUser.length <= 31);
    assert.ok(siteB.site.dbUser.length <= 32);
    assert.ok(siteB.site.dbName.length <= 64);

    // Customer supplying Tenant A's dbName and dbUser on create/import must NOT reuse them
    const dirB = getActorUploadDir(actorB);
    await fs.mkdir(dirB, { recursive: true });
    await fs.writeFile(path.join(dirB, "b-import.zip"), "zip");
    await fs.writeFile(path.join(dirB, "b-import.sql"), "sql");

    const attemptTakeoverCreate = await createNewWordPressSite(
      {
        domain: "bob-custom-db.example",
        siteTitle: "Bob Custom DB",
        wpAdminUser: "wpadmin",
        wpAdminEmail: "admin@bob-custom-db.example",
        dbName: siteA.site.dbName,
        dbUser: siteA.site.dbUser,
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actorB
    );
    assert.notEqual(attemptTakeoverCreate.site.dbName, siteA.site.dbName);
    assert.notEqual(attemptTakeoverCreate.site.dbUser, siteA.site.dbUser);

    const attemptTakeoverImport = await importExistingWordPressSite(
      {
        domain: "bob-import-db.example",
        oldDomain: "",
        replaceDomain: false,
        forceHttpsReplace: false,
        tablePrefix: "wp_",
        filesArchiveName: "b-import.zip",
        sqlDumpName: "b-import.sql",
        dbName: siteA.site.dbName,
        dbUser: siteA.site.dbUser,
        nginxOptions: NginxSiteOptionsSchema.parse({}),
        phpOptions: PhpPoolOptionsSchema.parse({}),
      },
      actorB
    );
    assert.notEqual(attemptTakeoverImport.site.dbName, siteA.site.dbName);
    assert.notEqual(attemptTakeoverImport.site.dbUser, siteA.site.dbUser);

    // Admin supplying an already-used dbName / dbUser or reserved schema is rejected with 409
    await assert.rejects(
      () =>
        createNewWordPressSite(
          {
            domain: "admin-dup-dbname.example",
            siteTitle: "Admin Dup DB",
            wpAdminUser: "wpadmin",
            wpAdminEmail: "admin@admin-dup-dbname.example",
            dbName: siteA.site.dbName,
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 409
    );
    await assert.rejects(
      () =>
        createNewWordPressSite(
          {
            domain: "admin-dup-dbuser.example",
            siteTitle: "Admin Dup User",
            wpAdminUser: "wpadmin",
            wpAdminEmail: "admin@admin-dup-dbuser.example",
            dbUser: siteA.site.dbUser,
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 409
    );
    await assert.rejects(
      () =>
        createNewWordPressSite(
          {
            domain: "admin-reserved-db.example",
            siteTitle: "Admin Reserved DB",
            wpAdminUser: "wpadmin",
            wpAdminEmail: "admin@admin-reserved-db.example",
            dbName: "mysql",
            nginxOptions: NginxSiteOptionsSchema.parse({}),
            phpOptions: PhpPoolOptionsSchema.parse({}),
          },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 409
    );
  });
});

test("domain limit counts standalone mail domains + sites symmetrically regardless of creation order", async () => {
  await withTempWpcloudRoot(async () => {
    const user = await createUser({
      email: "order-limit@example.com",
      name: "Order Limit Customer",
      password: "Password123!",
      maxSites: 2,
      storageLimitGb: 5,
    });
    const actor = makeCustomerActor(user);

    const makeSiteInput = (domain) => ({
      domain,
      siteTitle: domain,
      wpAdminUser: "wpadmin",
      wpAdminEmail: `admin@${domain}`,
      nginxOptions: NginxSiteOptionsSchema.parse({}),
      phpOptions: PhpPoolOptionsSchema.parse({}),
    });

    // Add 1 standalone mail domain first -> occupies 1 of 2 domain slots
    await addMailDomain("mail-first.example", actor);

    // Add 1 site on a different domain -> occupies 2 of 2 domain slots
    await createNewWordPressSite(makeSiteInput("second-domain.example"), actor);

    // Attempting a 3rd distinct domain via site creation must fail
    await assert.rejects(
      () => createNewWordPressSite(makeSiteInput("third-domain.example"), actor),
      (err) => err.statusCode === 403 && /limit/i.test(err.message)
    );

    // Creating a WordPress site on the already-owned mail-first.example domain is allowed (still 2 unique domains)
    const sharedSite = await createNewWordPressSite(
      makeSiteInput("mail-first.example"),
      actor
    );
    assert.equal(sharedSite.site.ownerId, user.id);
  });
});

test("final-fix-wave guards: mailbox localPart traversal, quotaMb validation, wp_cli flag injection, and cross-domain collisions", async () => {
  await withTempWpcloudRoot(async () => {
    const db = await getDb();
    db.settings.adminDomain = "admin.panel.example";
    db.settings.portalDomain = "portal.panel.example";

    const md = await addMailDomain("maildom.example", ADMIN_ACTOR);

    // C3: Mailbox localPart path traversal / dot segments rejected with 400
    for (const badLocal of ["..", ".", "a..b", "../escape", ".hidden", "trail."]) {
      await assert.rejects(
        () =>
          createMailbox(
            {
              domainId: md.id,
              localPart: badLocal,
              displayName: "Bad",
              password: "MailPassword123!",
              quotaMb: 256,
            },
            ADMIN_ACTOR
          ),
        (err) => err.statusCode === 400
      );
    }

    // I5: Non-finite / out-of-range quotaMb rejected with 400; undefined defaults to 5120
    for (const badQuota of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, 49, 10_000_001, 128.5]) {
      await assert.rejects(
        () =>
          createMailbox(
            {
              domainId: md.id,
              localPart: "validbox",
              displayName: "Valid",
              password: "MailPassword123!",
              quotaMb: badQuota,
            },
            ADMIN_ACTOR
          ),
        (err) => err.statusCode === 400
      );
    }

    const defaultQuotaMb = await createMailbox(
      {
        domainId: md.id,
        localPart: "defaultbox",
        displayName: "Default",
        password: "MailPassword123!",
      },
      ADMIN_ACTOR
    );
    assert.equal(defaultQuotaMb.quotaMb, 5120);

    // I3: Cross-domain collisions between sites, mail./webmail. hostnames, panel subdomains, and external Nginx vhosts
    const makeSiteInput = (domain) => ({
      domain,
      siteTitle: domain,
      wpAdminUser: "wpadmin",
      wpAdminEmail: `admin@${domain}`,
      nginxOptions: NginxSiteOptionsSchema.parse({}),
      phpOptions: PhpPoolOptionsSchema.parse({}),
    });

    // Site matching adminDomain / portalDomain / mail.<d> / webmail.<d> rejected
    for (const collidingSite of [
      "admin.panel.example",
      "portal.panel.example",
      "mail.maildom.example",
      "webmail.maildom.example",
    ]) {
      await assert.rejects(
        () => createNewWordPressSite(makeSiteInput(collidingSite), ADMIN_ACTOR),
        (err) => err.statusCode === 409
      );
    }

    // Create site at mail.futuremail.example and external-like check; adding mail domain futuremail.example must fail 409
    const collisionSite = await createNewWordPressSite(
      makeSiteInput("mail.futuremail.example"),
      ADMIN_ACTOR
    );
    await assert.rejects(
      () => addMailDomain("futuremail.example", ADMIN_ACTOR),
      (err) => err.statusCode === 409
    );
    await assert.rejects(
      () => addMailDomain("app.existing-nextjs.com", ADMIN_ACTOR),
      (err) => err.statusCode === 409
    );
    await assert.rejects(
      () => addMailDomain("admin.panel.example", ADMIN_ACTOR),
      (err) => err.statusCode === 409
    );

    // I1: executeSiteWpCli rejects WP-CLI option injection (--require=/tmp/evil.php) & bad newPassword
    await assert.rejects(
      () =>
        executeSiteWpCli(
          collisionSite.site.id,
          "search_replace",
          {
            fromUrl: "--require=/tmp/evil.php",
            toUrl: "https://mail.futuremail.example",
          },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () =>
        executeSiteWpCli(
          collisionSite.site.id,
          "search_replace",
          {
            fromUrl: "http://mail.futuremail.example",
            toUrl: "--exec=system('id')",
          },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () =>
        executeSiteWpCli(
          collisionSite.site.id,
          "reset_admin_password",
          { newPassword: "short" },
          ADMIN_ACTOR
        ),
      (err) => err.statusCode === 400
    );

    const okReplace = await executeSiteWpCli(
      collisionSite.site.id,
      "search_replace",
      {
        fromUrl: "http://mail.futuremail.example",
        toUrl: "https://mail.futuremail.example",
      },
      ADMIN_ACTOR
    );
    assert.match(okReplace.output, /Replaced/);
  });
});

test("assignSiteOwner transfers site & mail domain, updates customer quotas, enforces domain limit, and manages 503 maintenance", async () => {
  await withTempWpcloudRoot(async (tmpRoot) => {
    const makeSiteInput = (domain) => ({
      domain,
      siteTitle: domain,
      wpAdminUser: "wpadmin",
      wpAdminEmail: `admin@${domain}`,
      nginxOptions: NginxSiteOptionsSchema.parse({}),
      phpOptions: PhpPoolOptionsSchema.parse({}),
    });

    // 1. Existing admin-owned site + matching mail domain + mailbox + real files on disk (~2 MB)
    const { site: adminSite } = await createNewWordPressSite(
      makeSiteInput("existing-client.example"),
      ADMIN_ACTOR
    );
    const mailDom = await addMailDomain("existing-client.example", ADMIN_ACTOR);
    const mb = await createMailbox(
      {
        domainId: mailDom.id,
        localPart: "info",
        displayName: "Info",
        password: "MailPassword123!",
        quotaMb: 2048,
      },
      ADMIN_ACTOR
    );

    const payloadPath = path.join(
      tmpRoot,
      "sites",
      "existing-client.example",
      "public",
      "big.bin"
    );
    await fs.mkdir(path.dirname(payloadPath), { recursive: true });
    await fs.writeFile(payloadPath, Buffer.alloc(2 * 1024 * 1024, 0x61));

    // Customer with 1-site limit and 1 MB storage limit (so assigning ~2 MB site triggers 503 maintenance)
    const custSmall = await createUser({
      email: "small-quota@example.com",
      name: "Small Quota",
      password: "Password123!",
      maxSites: 1,
      storageLimitGb: 1,
      billingCycleYears: 1,
      autoRenew: false,
    });
    const dbForLimit = await getDb();
    const custRecord = dbForLimit.users.find((u) => u.id === custSmall.id);
    assert.ok(custRecord);
    custRecord.storageLimitMb = 1;

    // Customer cannot call assignSiteOwner
    const custActor = {
      role: "customer",
      id: custSmall.id,
      email: custSmall.email,
    };
    await assert.rejects(
      () => assignSiteOwner(adminSite.id, custSmall.id, custActor),
      (err) => err.statusCode === 403
    );

    // Admin assigns existing site + mail domain to custSmall
    const assignRes = await assignSiteOwner(
      adminSite.id,
      custSmall.id,
      ADMIN_ACTOR,
      { includeMailDomain: true }
    );
    assert.equal(assignRes.site.ownerId, custSmall.id);
    assert.equal(assignRes.previousOwnerId, "admin");
    assert.equal(assignRes.mailDomainTransferred, true);
    assert.equal(assignRes.mailboxesTransferred, 1);
    assert.ok(assignRes.targetUser);
    assert.ok(assignRes.targetUser.storageUsedMb >= 2);
    assert.ok(assignRes.targetUser.storageBreakdown.sitesMb >= 2);
    assert.equal(assignRes.targetUser.storageExceeded, true);
    assert.equal(assignRes.site.maintenanceReason, "storage_exceeded");

    const dbAfterAssign = await getDb();
    assert.equal(
      dbAfterAssign.mailServer.domains.find((d) => d.id === mailDom.id)?.ownerId,
      custSmall.id
    );
    assert.equal(
      dbAfterAssign.mailServer.mailboxes.find((m) => m.id === mb.id)?.ownerId,
      custSmall.id
    );

    const maintConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "existing-client.example.conf"),
      "utf8"
    );
    assert.match(maintConf, /return 503;/);

    // Assigning a second admin site to custSmall is rejected (maxSites = 1)
    const { site: secondAdminSite } = await createNewWordPressSite(
      makeSiteInput("second-site.example"),
      ADMIN_ACTOR
    );
    await assert.rejects(
      () => assignSiteOwner(secondAdminSite.id, custSmall.id, ADMIN_ACTOR),
      (err) => err.statusCode === 403 && /domain limit/i.test(err.message)
    );

    // Reassigning back to Admin immediately clears 503 maintenance and zeros custSmall storage
    const backToAdmin = await assignSiteOwner(
      adminSite.id,
      "admin",
      ADMIN_ACTOR,
      { includeMailDomain: true }
    );
    assert.equal(backToAdmin.site.ownerId, "admin");
    assert.equal(backToAdmin.site.maintenanceReason, null);
    assert.equal(backToAdmin.mailDomainTransferred, true);
    assert.ok(backToAdmin.previousUser);
    assert.equal(backToAdmin.previousUser.storageUsedMb, 0);
    assert.equal(backToAdmin.previousUser.storageExceeded, false);

    const restoredConf = await fs.readFile(
      path.join(tmpRoot, "nginx", "sites", "existing-client.example.conf"),
      "utf8"
    );
    assert.doesNotMatch(restoredConf, /return 503;/);
  });
});
