import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainSchema,
  ImportSiteInputSchema,
  NginxSiteOptionsSchema,
  PhpPoolOptionsSchema,
  CustomerNginxSiteOptionsSchema,
  CustomerPhpPoolOptionsSchema,
  CreateUserInputSchema,
  UpdateUserInputSchema,
  computeNextRenewalDate,
  evaluateUserRenewal,
  generateMaintenanceHtml,
  generateNginxMasterInclude,
  generateNginxSiteConfig,
  generatePanelNginxConfig,
  generatePhpFpmPoolConfig,
  generateWpPreviewMuPlugin,
  generateWpSmtpMuPlugin,
  buildSiteDnsInstructions,
  buildMailDomainDnsInstructions,
  generateMailAcmeNginxConfig,
  generateMailWebmailNginxConfig,
  generateAppleMailMobileConfig,
} from "../dist/index.js";

test("DomainSchema accepts valid domains and rejects URLs/paths/shell metacharacters", () => {
  assert.equal(DomainSchema.parse("Example.COM"), "example.com");
  assert.equal(DomainSchema.parse("sub.acmedesign.studio"), "sub.acmedesign.studio");
  assert.throws(() => DomainSchema.parse("https://example.com"));
  assert.throws(() => DomainSchema.parse("example.com; rm -rf /"));
  assert.throws(() => DomainSchema.parse("../etc/passwd"));
});

test("generateNginxMasterInclude only includes /opt/wpcloud/nginx/sites/*.conf", () => {
  const content = generateNginxMasterInclude("/opt/wpcloud");
  assert.match(content, /include \/opt\/wpcloud\/nginx\/sites\/\*\.conf;/);
});

test("generateNginxSiteConfig builds automated vhost with www->apex redirect, SSL, and xmlrpc block", () => {
  const options = NginxSiteOptionsSchema.parse({
    includeWww: true,
    canonicalHost: "apex",
    httpsRedirect: true,
    clientMaxBodySizeMb: 256,
    blockXmlRpc: true,
    staticCacheDays: 30,
    enableGzip: true,
    enableHsts: true,
    extraDirectives: "",
  });

  const conf = generateNginxSiteConfig({
    domain: "client.org",
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: "8.3",
    sslEnabled: true,
    options,
  });

  assert.match(conf, /root \/opt\/wpcloud\/sites\/client\.org\/public;/);
  assert.match(conf, /listen 443 ssl http2;/);
  assert.doesNotMatch(conf, /^\s*http2 on;/m);
  assert.match(conf, /fastcgi_pass unix:\/run\/php\/wpcloud-client\.org\.sock;/);
  assert.match(conf, /client_max_body_size 256M;/);
  assert.match(conf, /location = \/xmlrpc\.php/);
  assert.match(conf, /return 301 https:\/\/client\.org\$request_uri;/);
});

test("generatePhpFpmPoolConfig isolates site to its own user and /opt/wpcloud/sites/<domain>", () => {
  const phpOptions = PhpPoolOptionsSchema.parse({
    phpVersion: "8.2",
    memoryLimitMb: 512,
    maxExecutionTime: 300,
    uploadMaxFilesizeMb: 256,
    maxChildren: 12,
  });

  const pool = generatePhpFpmPoolConfig({
    domain: "client.org",
    linuxUser: "wp_clientorg",
    wpcloudRoot: "/opt/wpcloud",
    phpOptions,
  });

  assert.match(pool, /user = wp_clientorg/);
  assert.match(pool, /listen = \/run\/php\/wpcloud-client\.org\.sock/);
  assert.match(pool, /php_admin_value\[memory_limit\] = 512M/);
  assert.match(
    pool,
    /php_admin_value\[open_basedir\] = \/opt\/wpcloud\/sites\/client\.org\/public/
  );
});

test("generateWpSmtpMuPlugin creates valid WordPress phpmailer_init hook", () => {
  const php = generateWpSmtpMuPlugin("client.org", {
    enabled: true,
    provider: "titan",
    host: "smtp.titan.email",
    port: 587,
    encryption: "tls",
    username: "hello@client.org",
    password: "secret",
    fromEmail: "hello@client.org",
    fromName: "Client Org",
  });

  assert.match(php, /add_action\('phpmailer_init'/);
  assert.match(php, /\$phpmailer->Host\s*=\s*'smtp\.titan\.email'/);
});

test("buildSiteDnsInstructions returns mandatory-only A and optional CNAME www records", () => {
  const withWww = buildSiteDnsInstructions({
    domain: "client.org",
    vpsIpv4: "203.0.113.10",
    vpsIpv6: "2001:db8::1",
    includeWww: true,
    canonicalHost: "apex",
    existingMx: ["10 mx1.titan.email", "20 mx2.titan.email"],
    existingSpf: "v=spf1 include:spf.titan.email ~all",
  });

  assert.equal(withWww.length, 2);
  assert.deepEqual(
    withWww.map((r) => ({ type: r.type, name: r.name, value: r.value })),
    [
      { type: "A", name: "@", value: "203.0.113.10" },
      { type: "CNAME", name: "www", value: "client.org" },
    ]
  );
  assert.equal(withWww.some((r) => r.type === "AAAA"), false);
  assert.equal(withWww.some((r) => r.type === "MX"), false);
  assert.equal(withWww.some((r) => r.type === "TXT"), false);

  const apexOnly = buildSiteDnsInstructions({
    domain: "client.org",
    vpsIpv4: "203.0.113.10",
    includeWww: false,
    canonicalHost: "apex",
  });
  assert.equal(apexOnly.length, 1);
  assert.equal(apexOnly[0].type, "A");
  assert.equal(apexOnly[0].name, "@");
});

test("buildMailDomainDnsInstructions outputs mandatory 6 records including webmail A and no PTR", () => {
  const records = buildMailDomainDnsInstructions(
    {
      id: "md_1",
      domain: "client.org",
      mailHostname: "mail.client.org",
      webmailHostname: "webmail.client.org",
      dkimSelector: "wpcloud2026",
      dkimPublicKey: "MIIBIjANBgkqhki",
      status: "active",
      createdAt: new Date().toISOString(),
    },
    "203.0.113.10"
  );

  assert.equal(records.length, 6);
  assert.deepEqual(
    records.map((r) => ({ type: r.type, name: r.name, value: r.value })),
    [
      { type: "A", name: "mail", value: "203.0.113.10" },
      { type: "A", name: "webmail", value: "203.0.113.10" },
      { type: "MX", name: "@", value: "10 mail.client.org" },
      { type: "TXT", name: "@", value: "v=spf1 ip4:203.0.113.10 mx ~all" },
      {
        type: "TXT",
        name: "wpcloud2026._domainkey",
        value: "v=DKIM1; k=rsa; p=MIIBIjANBgkqhki",
      },
      {
        type: "TXT",
        name: "_dmarc",
        value: "v=DMARC1; p=quarantine; rua=mailto:postmaster@client.org",
      },
    ]
  );
  assert.equal(records.some((r) => r.type === "PTR"), false);
});

test("generateNginxSiteConfig includes dedicated instant IP preview port block", () => {
  const options = NginxSiteOptionsSchema.parse({});
  const conf = generateNginxSiteConfig({
    domain: "previewtest.com",
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: "8.3",
    sslEnabled: false,
    previewPort: 38081,
    options,
  });

  assert.match(conf, /listen 38081;/);
  assert.match(conf, /fastcgi_param HTTP_X_WPCLOUD_PREVIEW "1";/);
  assert.match(conf, /access_log \/opt\/wpcloud\/sites\/previewtest\.com\/logs\/preview_access\.log;/);
});

test("generateWpPreviewMuPlugin filters home and siteurl and disables canonical redirect", () => {
  const mu = generateWpPreviewMuPlugin("previewtest.com", 38081);
  assert.match(mu, /Plugin Name: WPCloud Instant IP Preview Helper/);
  assert.match(mu, /add_filter\('option_home'/);
  assert.match(mu, /add_filter\('option_siteurl'/);
  assert.match(mu, /remove_action\('template_redirect', 'redirect_canonical'\)/);
  assert.match(mu, /add_filter\('redirect_canonical', '__return_false'/);
  assert.match(mu, /previewtest\.com/);
});

test("generateNginxSiteConfig places writable-dir script deny rules before PHP FastCGI handler", () => {
  const options = NginxSiteOptionsSchema.parse({});
  const conf = generateNginxSiteConfig({
    domain: "hardened.example",
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: "8.3",
    sslEnabled: false,
    previewPort: 38082,
    options,
  });

  const denyUploadsIndex = conf.indexOf(
    "location ~* /(?:uploads|files|blogs\\.dir|upgrade|cache|backups?)/.*\\.(?:php\\d*|phtml|phar|pl|py|rb|cgi|sh|bash)$"
  );
  const denyScriptsIndex = conf.indexOf(
    "location ~* \\.(?:phtml|phar|php[3-8]|pl|py|rb|cgi|sh|bash)$"
  );
  const phpHandlerIndex = conf.indexOf("location ~ \\.php$");
  assert.ok(denyUploadsIndex !== -1);
  assert.ok(denyScriptsIndex !== -1);
  assert.ok(phpHandlerIndex !== -1);
  assert.ok(denyUploadsIndex < phpHandlerIndex);
  assert.ok(denyScriptsIndex < phpHandlerIndex);
  assert.match(conf, /try_files \$uri =404;/);
  assert.doesNotMatch(conf, /snippets\/fastcgi-php\.conf/);
  assert.match(conf, /include fastcgi_params;/);
  assert.match(conf, /autoindex off;/);
  assert.match(conf, /location ~\* \^\/\(\?:wp-config\(\?:-sample\)\?\\\.php\|wp-cli\\\.ya\?ml\|readme\\\.html\|license\\\.txt\)\$/);
});

test("generatePhpFpmPoolConfig disables dangerous exec functions and omits shared /tmp from open_basedir", () => {
  const phpOptions = PhpPoolOptionsSchema.parse({});
  const pool = generatePhpFpmPoolConfig({
    domain: "hardened.example",
    linuxUser: "wp_hardened",
    wpcloudRoot: "/opt/wpcloud",
    phpOptions,
  });

  assert.match(pool, /php_admin_value\[disable_functions\] = .*exec.*shell_exec.*proc_open.*popen/);
  assert.match(pool, /php_admin_flag\[allow_url_include\] = off/);
  assert.match(pool, /php_admin_flag\[expose_php\] = off/);
  const openBasedirLine = pool
    .split("\n")
    .find((line) => line.startsWith("php_admin_value[open_basedir]"));
  assert.ok(openBasedirLine);
  assert.doesNotMatch(openBasedirLine, /:\/tmp(?::|$)/);
});

test("NginxSiteOptionsSchema and ImportSiteInputSchema reject dangerous directives and filenames", () => {
  assert.throws(() =>
    NginxSiteOptionsSchema.parse({ extraDirectives: "root /etc;" })
  );
  assert.throws(() =>
    NginxSiteOptionsSchema.parse({ extraDirectives: "fastcgi_pass unix:/run/php/other.sock;" })
  );
  assert.throws(() =>
    NginxSiteOptionsSchema.parse({ extraDirectives: "include /etc/passwd;" })
  );
  assert.ok(
    NginxSiteOptionsSchema.parse({ extraDirectives: "add_header X-Frame-Options SAMEORIGIN;" })
  );

  assert.throws(() =>
    ImportSiteInputSchema.parse({
      domain: "import.example",
      filesArchiveName: "../evil.zip",
    })
  );
  assert.throws(() =>
    ImportSiteInputSchema.parse({
      domain: "import.example",
      filesArchiveName: "shell.php",
    })
  );
  assert.throws(() =>
    ImportSiteInputSchema.parse({
      domain: "import.example",
      sqlDumpName: "dump.php",
    })
  );
  assert.ok(
    ImportSiteInputSchema.parse({
      domain: "import.example",
      filesArchiveName: "site-backup.tar.gz",
      sqlDumpName: "db-backup.sql.gz",
    })
  );
});

test("generateMailAcmeNginxConfig and generateAppleMailMobileConfig build valid configs", () => {
  const acme = generateMailAcmeNginxConfig("mail.client.org", "/opt/wpcloud/mail/acme-webroot");
  assert.match(acme, /server_name mail\.client\.org;/);
  assert.match(acme, /location \^~ \/\.well-known\/acme-challenge\//);

  const plist = generateAppleMailMobileConfig({
    email: "info@client.org",
    displayName: "Info & Support",
    mailHostname: "mail.client.org",
    domain: "client.org",
  });
  assert.match(plist, /<string>Info &amp; Support<\/string>/);
  assert.match(plist, /<string>mail\.client\.org<\/string>/);
  assert.match(plist, /<integer>993<\/integer>/);
  assert.match(plist, /<integer>587<\/integer>/);
});

test("generateMaintenanceHtml and generateNginxSiteConfig maintenanceMode preserve ACME and HTTPS redirect without PHP or preview", () => {
  const html = generateMaintenanceHtml();
  assert.match(html, /<!DOCTYPE html>/i);
  assert.match(html, /503|temporarily unavailable|maintenance/i);

  const options = NginxSiteOptionsSchema.parse({
    includeWww: true,
    canonicalHost: "apex",
    httpsRedirect: true,
  });

  const conf = generateNginxSiteConfig({
    domain: "client.org",
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: "8.3",
    sslEnabled: true,
    previewPort: 38081,
    maintenanceMode: true,
    options,
  });

  assert.match(conf, /error_page 503 \/__wpcloud_maintenance\.html;/);
  assert.match(conf, /location = \/__wpcloud_maintenance\.html/);
  assert.match(conf, /alias \/opt\/wpcloud\/nginx\/snippets\/maintenance\.html;/);
  assert.match(conf, /return 503;/);
  assert.match(conf, /location \^~ \/\.well-known\/acme-challenge\//);
  assert.match(conf, /return 301 https:\/\/client\.org\$request_uri;/);
  assert.doesNotMatch(conf, /fastcgi_pass/);
  assert.doesNotMatch(conf, /38081/);

  const customPathConf = generateNginxSiteConfig({
    domain: "client.org",
    wpcloudRoot: "/opt/wpcloud",
    phpVersion: "8.3",
    sslEnabled: false,
    maintenanceMode: true,
    maintenanceHtmlPath: "/custom/maint.html",
    options,
  });
  assert.match(customPathConf, /alias \/custom\/maint\.html;/);
  assert.doesNotMatch(customPathConf, /fastcgi_pass/);
});

test("generatePanelNginxConfig creates secure admin and portal reverse proxies and blocks plain-HTTP login when SSL disabled", () => {
  const adminSsl = generatePanelNginxConfig({
    domain: "admin.example.com",
    surface: "admin",
    panelPort: 7070,
    wpcloudRoot: "/opt/wpcloud",
    sslEnabled: true,
  });
  assert.match(adminSsl, /server_name admin\.example\.com;/);
  assert.match(adminSsl, /ssl_certificate \/etc\/letsencrypt\/live\/admin\.example\.com\/fullchain\.pem;/);
  assert.match(adminSsl, /proxy_pass http:\/\/127\.0\.0\.1:7070;/);
  assert.match(adminSsl, /proxy_set_header X-WPCloud-Surface "admin";/);
  assert.match(adminSsl, /proxy_set_header X-WPCloud-Webmail-Domain "";/);
  assert.match(adminSsl, /location \^~ \/adminer\//);
  assert.match(adminSsl, /fastcgi_pass unix:\/run\/php\/php8\.3-fpm\.sock;/);
  assert.match(adminSsl, /return 301 https:\/\/admin\.example\.com\$request_uri;/);

  const portalSsl = generatePanelNginxConfig({
    domain: "portal.example.com",
    surface: "portal",
    panelPort: 7070,
    sslEnabled: true,
  });
  assert.match(portalSsl, /server_name portal\.example\.com;/);
  assert.match(portalSsl, /proxy_set_header X-WPCloud-Surface "portal";/);
  assert.match(portalSsl, /proxy_set_header X-WPCloud-Webmail-Domain "";/);
  assert.match(portalSsl, /location \^~ \/adminer\//);

  const adminNoSsl = generatePanelNginxConfig({
    domain: "admin.example.com",
    surface: "admin",
    panelPort: 7070,
    sslEnabled: false,
  });
  assert.match(adminNoSsl, /location \^~ \/\.well-known\/acme-challenge\//);
  assert.match(adminNoSsl, /return 404;/);
  assert.doesNotMatch(adminNoSsl, /listen 443/);
  assert.doesNotMatch(adminNoSsl, /proxy_pass/);
});

test("generateMailAcmeNginxConfig supports SAN hostnames and generateMailWebmailNginxConfig creates domain-locked HTTPS proxy", () => {
  const acmeSan = generateMailAcmeNginxConfig(
    ["mail.client.org", "webmail.client.org"],
    "/opt/wpcloud/mail/acme-webroot"
  );
  assert.match(acmeSan, /server_name mail\.client\.org webmail\.client\.org;/);
  assert.match(acmeSan, /location \^~ \/\.well-known\/acme-challenge\//);

  const webmailConf = generateMailWebmailNginxConfig({
    domain: "client.org",
    mailHostname: "mail.client.org",
    webmailHostname: "webmail.client.org",
    panelPort: 7070,
    acmeWebroot: "/opt/wpcloud/mail/acme-webroot",
    wpcloudRoot: "/opt/wpcloud",
  });
  assert.match(webmailConf, /server_name webmail\.client\.org;/);
  assert.match(webmailConf, /proxy_set_header X-WPCloud-Surface "webmail";/);
  assert.match(webmailConf, /proxy_set_header X-WPCloud-Webmail-Domain "client\.org";/);
  assert.match(webmailConf, /ssl_certificate \/etc\/letsencrypt\/live\/mail\.client\.org\/fullchain\.pem;/);
  assert.match(webmailConf, /ssl_certificate_key \/etc\/letsencrypt\/live\/mail\.client\.org\/privkey\.pem;/);
  assert.match(webmailConf, /return 301 https:\/\/webmail\.client\.org\$request_uri;/);
});

test("Customer schemas enforce safe PHP/Nginx bounds, strip extraDirectives, and validate user inputs", () => {
  assert.throws(() => CustomerPhpPoolOptionsSchema.parse({ memoryLimitMb: 1024 }));
  assert.throws(() => CustomerPhpPoolOptionsSchema.parse({ maxChildren: 20 }));
  assert.throws(() => CustomerPhpPoolOptionsSchema.parse({ maxExecutionTime: 600 }));
  assert.throws(() => CustomerPhpPoolOptionsSchema.parse({ uploadMaxFilesizeMb: 512 }));
  const validPhp = CustomerPhpPoolOptionsSchema.parse({
    phpVersion: "8.3",
    memoryLimitMb: 512,
    maxExecutionTime: 300,
    uploadMaxFilesizeMb: 256,
    maxChildren: 10,
  });
  assert.equal(validPhp.memoryLimitMb, 512);

  assert.throws(() =>
    CustomerNginxSiteOptionsSchema.parse({ clientMaxBodySizeMb: 512 })
  );
  const strippedNginx = CustomerNginxSiteOptionsSchema.parse({
    clientMaxBodySizeMb: 256,
    extraDirectives: "add_header X-Custom foo;",
  });
  assert.equal(strippedNginx.clientMaxBodySizeMb, 256);
  assert.equal(strippedNginx.extraDirectives, "");

  const user = CreateUserInputSchema.parse({
    email: "  Alice@Example.COM ",
    name: "Alice Host",
    password: "StrongPassword123",
    maxSites: 3,
    storageLimitGb: 20,
    renewalDate: "",
  });
  assert.equal(user.renewalDate, undefined);
  assert.equal(user.email, "alice@example.com");
  assert.equal(user.billingCycleYears, 1);
  assert.equal(user.autoRenew, false);
  assert.throws(() =>
    CreateUserInputSchema.parse({
      email: "bad-email",
      name: "Bob",
      password: "short",
    })
  );

  const patch = UpdateUserInputSchema.parse({ maxSites: 5, autoRenew: true });
  assert.equal(patch.maxSites, 5);
  assert.equal(patch.autoRenew, true);
});

test("computeNextRenewalDate and evaluateUserRenewal handle leap years, autoRenew rollover, and expiry", () => {
  assert.equal(
    computeNextRenewalDate("2024-02-29T00:00:00.000Z", 1),
    "2025-02-28T00:00:00.000Z"
  );
  assert.equal(
    computeNextRenewalDate("2024-02-29T12:30:00.000Z", 4),
    "2028-02-29T12:30:00.000Z"
  );

  const active = evaluateUserRenewal(
    {
      renewalDate: "2027-06-15T00:00:00.000Z",
      billingCycleYears: 1,
      autoRenew: false,
    },
    Date.parse("2026-12-06T00:00:00.000Z")
  );
  assert.deepEqual(active, {
    expired: false,
    rolledOver: false,
    nextRenewalDate: "2027-06-15T00:00:00.000Z",
  });

  const expired = evaluateUserRenewal(
    {
      renewalDate: "2026-12-06T00:00:00.000Z",
      billingCycleYears: 1,
      autoRenew: false,
    },
    Date.parse("2026-12-06T00:00:00.000Z")
  );
  assert.deepEqual(expired, {
    expired: true,
    rolledOver: false,
    nextRenewalDate: "2026-12-06T00:00:00.000Z",
  });

  const rolled = evaluateUserRenewal(
    {
      renewalDate: "2024-02-29T00:00:00.000Z",
      billingCycleYears: 1,
      autoRenew: true,
    },
    Date.parse("2026-12-06T00:00:00.000Z")
  );
  assert.deepEqual(rolled, {
    expired: false,
    rolledOver: true,
    nextRenewalDate: "2027-02-28T00:00:00.000Z",
  });
});
