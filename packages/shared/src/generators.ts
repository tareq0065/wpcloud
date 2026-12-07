import type {
  DnsRecordInstruction,
  MailDomainRecord,
  NginxSiteOptions,
  PhpPoolOptions,
  SiteRecord,
  WpSmtpConfig,
} from "./schemas.js";

export interface WpCloudPaths {
  wpcloudRoot: string; // Default: /opt/wpcloud
  sitesDir: string; // /opt/wpcloud/sites
  nginxSitesDir: string; // /opt/wpcloud/nginx/sites
  nginxSnippetsDir: string; // /opt/wpcloud/nginx/snippets
  phpPoolsDir: string; // /opt/wpcloud/php
  backupsDir: string; // /opt/wpcloud/backups
  dataDir: string; // /opt/wpcloud/data
}

export function getDefaultPaths(root = "/opt/wpcloud"): WpCloudPaths {
  return {
    wpcloudRoot: root,
    sitesDir: `${root}/sites`,
    nginxSitesDir: `${root}/nginx/sites`,
    nginxSnippetsDir: `${root}/nginx/snippets`,
    phpPoolsDir: `${root}/php`,
    backupsDir: `${root}/backups`,
    dataDir: `${root}/data`,
  };
}

/**
 * Generates the single 1-line include file placed at /etc/nginx/conf.d/wpcloud.conf.
 * Existing nginx.conf and sites-enabled/* are NEVER modified.
 */
export function generateNginxMasterInclude(wpcloudRoot = "/opt/wpcloud"): string {
  return [
    "# Managed by WPCloud — DO NOT EDIT MANUALLY",
    "# Includes only WPCloud-managed WordPress vhosts inside /opt/wpcloud/nginx/sites/",
    "# Existing Next.js, PM2, and custom vhosts in /etc/nginx/sites-enabled/ are never touched.",
    `include ${wpcloudRoot}/nginx/sites/*.conf;`,
    "",
  ].join("\n");
}

/**
 * Generates a calm, self-contained HTML maintenance page served with HTTP 503
 * when a customer exceeds storage limits or a site is placed in maintenance mode.
 */
export function generateMaintenanceHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>503 Service Temporarily Unavailable</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      padding: 24px;
    }
    main {
      max-width: 480px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 32px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.06);
      text-align: center;
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #b45309;
      background: #fef3c7;
      border: 1px solid #fde68a;
      border-radius: 999px;
      padding: 4px 12px;
      margin-bottom: 16px;
    }
    h1 {
      margin: 0 0 12px;
      font-size: 22px;
      line-height: 1.3;
    }
    p {
      margin: 0;
      font-size: 15px;
      line-height: 1.6;
      color: #475569;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #0f172a; color: #f8fafc; }
      main { background: #1e293b; border-color: #334155; }
      .badge { background: #451a03; color: #fcd34d; border-color: #78350f; }
      p { color: #cbd5e1; }
    }
  </style>
</head>
<body>
  <main>
    <div class="badge">HTTP 503 &middot; Maintenance</div>
    <h1>Service Temporarily Unavailable</h1>
    <p>This website is temporarily offline for maintenance. Please check back shortly.</p>
  </main>
</body>
</html>
`;
}

function buildSslServerLines(sslCert: string, sslKey: string): string[] {
  return [
    `    listen 443 ssl http2;`,
    `    listen [::]:443 ssl http2;`,
    `    ssl_certificate ${sslCert};`,
    `    ssl_certificate_key ${sslKey};`,
    `    ssl_protocols TLSv1.2 TLSv1.3;`,
    `    ssl_prefer_server_ciphers on;`,
    `    ssl_session_cache shared:WPCloudSSL:10m;`,
    `    ssl_session_timeout 1d;`,
  ];
}

function buildSecurityHeaderLines(sslEnabled: boolean, enableHsts: boolean): string[] {
  const headers = [
    `    # Security headers`,
    `    add_header X-Frame-Options "SAMEORIGIN" always;`,
    `    add_header X-Content-Type-Options "nosniff" always;`,
    `    add_header Referrer-Policy "strict-origin-when-cross-origin" always;`,
  ];
  if (sslEnabled && enableHsts) {
    headers.push(
      `    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;`
    );
  }
  return headers;
}

/**
 * Generates the automated nginx vhost configuration for a WordPress site.
 * Users never write this by hand; they choose options in the UI and WPCloud renders,
 * validates with `nginx -t`, and reloads nginx with automatic rollback on failure.
 */
export function generateNginxSiteConfig(params: {
  domain: string;
  wpcloudRoot?: string;
  phpVersion: string;
  sslEnabled: boolean;
  sslCertPath?: string;
  sslKeyPath?: string;
  previewPort?: number;
  maintenanceMode?: boolean;
  maintenanceHtmlPath?: string;
  options: NginxSiteOptions;
}): string {
  const {
    domain,
    wpcloudRoot = "/opt/wpcloud",
    sslEnabled,
    maintenanceMode = false,
    options,
  } = params;

  const siteDir = `${wpcloudRoot}/sites/${domain}`;
  const publicDir = `${siteDir}/public`;
  const logsDir = `${siteDir}/logs`;
  const phpSocket = `/run/php/wpcloud-${domain}.sock`;
  const maintenanceHtmlPath =
    params.maintenanceHtmlPath || `${wpcloudRoot}/nginx/snippets/maintenance.html`;

  const sslCert =
    params.sslCertPath || `/etc/letsencrypt/live/${domain}/fullchain.pem`;
  const sslKey =
    params.sslKeyPath || `/etc/letsencrypt/live/${domain}/privkey.pem`;

  const wwwDomain = `www.${domain}`;
  const serverNames = options.includeWww ? `${domain} ${wwwDomain}` : domain;
  const canonicalTarget =
    options.canonicalHost === "www" && options.includeWww ? wwwDomain : domain;
  const nonCanonicalHost =
    options.canonicalHost === "www" && options.includeWww ? domain : wwwDomain;
  const primaryServerName =
    options.includeWww && options.canonicalHost !== "none"
      ? canonicalTarget
      : serverNames;

  const lines: string[] = [
    `# ============================================================================`,
    `# WPCloud Automated Nginx Config for: ${domain}${maintenanceMode ? " (MAINTENANCE MODE)" : ""}`,
    `# File: ${wpcloudRoot}/nginx/sites/${domain}.conf`,
    `# Generated automatically from UI settings — tested with \`nginx -t\` before reload`,
    `# ============================================================================`,
    ``,
  ];

  // Canonical host redirect block (www -> apex or apex -> www)
  if (options.includeWww && options.canonicalHost !== "none") {
    lines.push(
      `server {`,
      `    listen 80;`,
      `    listen [::]:80;`,
      ...(sslEnabled
        ? [
            `    listen 443 ssl http2;`,
            `    listen [::]:443 ssl http2;`,
            `    ssl_certificate ${sslCert};`,
            `    ssl_certificate_key ${sslKey};`,
          ]
        : []),
      `    server_name ${nonCanonicalHost};`,
      ``,
      `    # Allow Let's Encrypt ACME HTTP-01 challenge before redirecting`,
      `    location ^~ /.well-known/acme-challenge/ {`,
      `        root ${publicDir};`,
      `        allow all;`,
      `    }`,
      ``,
      `    location / {`,
      `        return 301 ${sslEnabled && options.httpsRedirect ? "https" : "$scheme"}://${canonicalTarget}$request_uri;`,
      `    }`,
      `}`,
      ``
    );
  }

  // HTTP -> HTTPS redirect block when SSL is enabled
  if (sslEnabled && options.httpsRedirect) {
    lines.push(
      `server {`,
      `    listen 80;`,
      `    listen [::]:80;`,
      `    server_name ${primaryServerName};`,
      ``,
      `    location ^~ /.well-known/acme-challenge/ {`,
      `        root ${publicDir};`,
      `        allow all;`,
      `    }`,
      ``,
      `    location / {`,
      `        return 301 https://${canonicalTarget}$request_uri;`,
      `    }`,
      `}`,
      ``
    );
  }

  // Primary server block (shared listeners & TLS config)
  lines.push(`server {`);
  if (!sslEnabled || !options.httpsRedirect) {
    lines.push(`    listen 80;`, `    listen [::]:80;`);
  }
  if (sslEnabled) {
    lines.push(...buildSslServerLines(sslCert, sslKey));
  }

  if (maintenanceMode) {
    lines.push(
      `    server_name ${primaryServerName};`,
      `    autoindex off;`,
      ``,
      `    access_log ${logsDir}/access.log;`,
      `    error_log ${logsDir}/error.log warn;`,
      ``,
      ...buildSecurityHeaderLines(sslEnabled, options.enableHsts),
      ``,
      `    # Let's Encrypt Webroot Challenge remains open during maintenance mode`,
      `    location ^~ /.well-known/acme-challenge/ {`,
      `        root ${publicDir};`,
      `        allow all;`,
      `        default_type "text/plain";`,
      `    }`,
      ``,
      `    error_page 503 /__wpcloud_maintenance.html;`,
      `    location = /__wpcloud_maintenance.html {`,
      `        alias ${maintenanceHtmlPath};`,
      `        internal;`,
      `        add_header Retry-After "3600" always;`,
      `        add_header Cache-Control "no-store, no-cache, must-revalidate" always;`,
      `        add_header X-Robots-Tag "noindex, nofollow" always;`,
      `    }`,
      ``,
      `    location / {`,
      `        return 503;`,
      `    }`,
      `}`,
      ``
    );
    return lines.join("\n");
  }

  lines.push(
    `    server_name ${primaryServerName};`,
    `    root ${publicDir};`,
    `    index index.php index.html;`,
    `    autoindex off;`,
    ``,
    `    access_log ${logsDir}/access.log;`,
    `    error_log ${logsDir}/error.log warn;`,
    ``,
    `    client_max_body_size ${options.clientMaxBodySizeMb}M;`,
    ``
  );

  // Security headers
  lines.push(...buildSecurityHeaderLines(sslEnabled, options.enableHsts), ``);

  if (options.enableGzip) {
    lines.push(
      `    # Gzip compression`,
      `    gzip on;`,
      `    gzip_vary on;`,
      `    gzip_proxied any;`,
      `    gzip_comp_level 5;`,
      `    gzip_types text/plain text/css text/xml application/json application/javascript application/xml+rss application/atom+xml image/svg+xml;`,
      ``
    );
  }

  // ACME challenge for Let's Encrypt certbot --webroot
  lines.push(
    `    # Let's Encrypt Webroot Challenge (certbot certonly --webroot)`,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        allow all;`,
    `        default_type "text/plain";`,
    `    }`,
    ``
  );

  // Hardening rules MUST precede `location ~ \.php$` because Nginx evaluates regex locations in file order (first match wins)
  lines.push(
    `    # Hardening: block hidden files, sensitive WP files, writable-dir PHP, and arbitrary scripts`,
    `    location ~ /\\.(?!well-known).* {`,
    `        deny all;`,
    `    }`,
    `    location ~* ^/(?:wp-config(?:-sample)?\\.php|wp-cli\\.ya?ml|readme\\.html|license\\.txt)$ {`,
    `        deny all;`,
    `    }`,
    `    location ~* /(?:uploads|files|blogs\\.dir|upgrade|cache|backups?)/.*\\.(?:php\\d*|phtml|phar|pl|py|rb|cgi|sh|bash)$ {`,
    `        deny all;`,
    `    }`,
    `    location ~* \\.(?:phtml|phar|php[3-8]|pl|py|rb|cgi|sh|bash)$ {`,
    `        deny all;`,
    `    }`
  );

  if (options.blockXmlRpc) {
    lines.push(
      `    # Block XML-RPC brute-force and pingback abuse`,
      `    location = /xmlrpc.php {`,
      `        deny all;`,
      `        access_log off;`,
      `        log_not_found off;`,
      `    }`
    );
  }
  lines.push(``);

  // WordPress permalinks
  lines.push(
    `    # WordPress front controller`,
    `    location / {`,
    `        try_files $uri $uri/ /index.php?$args;`,
    `    }`,
    ``
  );

  // PHP-FPM FastCGI handler
  lines.push(
    `    # Isolated per-site PHP-FPM socket`,
    `    location ~ \\.php$ {`,
    `        try_files $uri =404;`,
    `        fastcgi_split_path_info ^(.+\\.php)(/.+)$;`,
    `        include fastcgi_params;`,
    `        fastcgi_index index.php;`,
    `        fastcgi_pass unix:${phpSocket};`,
    `        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;`,
    `        fastcgi_read_timeout 300s;`,
    `        fastcgi_buffers 16 16k;`,
    `        fastcgi_buffer_size 32k;`,
    `    }`,
    ``
  );

  if (options.staticCacheDays > 0) {
    lines.push(
      `    # Static asset browser caching`,
      `    location ~* \\.(?:css|js|jpg|jpeg|gif|png|ico|cur|gz|svg|svgz|mp4|ogg|ogv|webm|htc|woff2|woff|webp|avif)$ {`,
      `        expires ${options.staticCacheDays}d;`,
      `        access_log off;`,
      `        add_header Cache-Control "public, no-transform";`,
      `    }`,
      ``
    );
  }

  if (options.extraDirectives && options.extraDirectives.trim().length > 0) {
    lines.push(
      `    # Custom per-site directives (validated by nginx -t)`,
      ...options.extraDirectives
        .trim()
        .split("\n")
        .map((line) => `    ${line}`),
      ``
    );
  }

  lines.push(`}`, ``);

  // Dedicated preview server block for instant IP-based inspection before DNS cutover
  if (params.previewPort && params.previewPort > 0) {
    lines.push(
      `# ----------------------------------------------------------------------------`,
      `# WPCloud Instant IP Preview (Port ${params.previewPort})`,
      `# Allows site inspection via http://<vps-ip>:${params.previewPort}/ before DNS cutover`,
      `# ----------------------------------------------------------------------------`,
      `server {`,
      `    listen ${params.previewPort};`,
      `    listen [::]:${params.previewPort};`,
      `    server_name _;`,
      `    root ${publicDir};`,
      `    index index.php index.html;`,
      `    autoindex off;`,
      ``,
      `    access_log ${logsDir}/preview_access.log;`,
      `    error_log ${logsDir}/preview_error.log warn;`,
      ``,
      `    client_max_body_size ${options.clientMaxBodySizeMb}M;`,
      ``,
      `    # Security headers`,
      `    add_header X-Frame-Options "SAMEORIGIN" always;`,
      `    add_header X-Content-Type-Options "nosniff" always;`,
      `    add_header X-WPCloud-Preview "1" always;`,
      ``,
      `    # Hardening: block hidden files, sensitive WP files, writable-dir PHP, and arbitrary scripts`,
      `    location ~ /\\.(?!well-known).* {`,
      `        deny all;`,
      `    }`,
      `    location ~* ^/(?:wp-config(?:-sample)?\\.php|wp-cli\\.ya?ml|readme\\.html|license\\.txt)$ {`,
      `        deny all;`,
      `    }`,
      `    location ~* /(?:uploads|files|blogs\\.dir|upgrade|cache|backups?)/.*\\.(?:php\\d*|phtml|phar|pl|py|rb|cgi|sh|bash)$ {`,
      `        deny all;`,
      `    }`,
      `    location ~* \\.(?:phtml|phar|php[3-8]|pl|py|rb|cgi|sh|bash)$ {`,
      `        deny all;`,
      `    }`,
      ``,
      `    # WordPress front controller`,
      `    location / {`,
      `        try_files $uri $uri/ /index.php?$args;`,
      `    }`,
      ``,
      `    # Isolated per-site PHP-FPM socket with preview indicator flag`,
      `    location ~ \\.php$ {`,
      `        try_files $uri =404;`,
      `        fastcgi_split_path_info ^(.+\\.php)(/.+)$;`,
      `        include fastcgi_params;`,
      `        fastcgi_index index.php;`,
      `        fastcgi_pass unix:${phpSocket};`,
      `        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;`,
      `        fastcgi_param HTTP_X_WPCLOUD_PREVIEW "1";`,
      `        fastcgi_read_timeout 300s;`,
      `        fastcgi_buffers 16 16k;`,
      `        fastcgi_buffer_size 32k;`,
      `    }`,
      ``,
      `    # Static asset handling`,
      `    location ~* \\.(?:css|js|jpg|jpeg|gif|png|ico|cur|gz|svg|svgz|mp4|ogg|ogv|webm|htc|woff2|woff|webp|avif)$ {`,
      `        expires 1h;`,
      `        access_log off;`,
      `        add_header Cache-Control "public, no-transform";`,
      `    }`,
      `}`,
      ``
    );
  }

  return lines.join("\n");
}

/**
 * Generates an isolated PHP-FPM pool config stored at /opt/wpcloud/php/<ver>/<domain>.conf
 * and symlinked into /etc/php/<ver>/fpm/pool.d/wpcloud-<domain>.conf
 */
export function generatePhpFpmPoolConfig(params: {
  domain: string;
  linuxUser: string;
  wpcloudRoot?: string;
  phpOptions: PhpPoolOptions;
}): string {
  const {
    domain,
    linuxUser,
    wpcloudRoot = "/opt/wpcloud",
    phpOptions,
  } = params;
  const siteDir = `${wpcloudRoot}/sites/${domain}`;
  const poolName = `wpcloud_${domain.replace(/[^a-z0-9]/gi, "_")}`;

  return [
    `; ============================================================================`,
    `; WPCloud Isolated PHP-FPM Pool for: ${domain} (PHP ${phpOptions.phpVersion})`,
    `; File: ${wpcloudRoot}/php/${phpOptions.phpVersion}/${domain}.conf`,
    `; ============================================================================`,
    `[${poolName}]`,
    `user = ${linuxUser}`,
    `group = ${linuxUser}`,
    `listen = /run/php/wpcloud-${domain}.sock`,
    `listen.owner = www-data`,
    `listen.group = www-data`,
    `listen.mode = 0660`,
    ``,
    `pm = dynamic`,
    `pm.max_children = ${phpOptions.maxChildren}`,
    `pm.start_servers = 2`,
    `pm.min_spare_servers = 1`,
    `pm.max_spare_servers = 4`,
    `pm.max_requests = 500`,
    ``,
    `chdir = ${siteDir}/public`,
    `security.limit_extensions = .php`,
    ``,
    `; Per-site PHP overrides & strict script-execution isolation`,
    `php_admin_value[memory_limit] = ${phpOptions.memoryLimitMb}M`,
    `php_admin_value[max_execution_time] = ${phpOptions.maxExecutionTime}`,
    `php_admin_value[upload_max_filesize] = ${phpOptions.uploadMaxFilesizeMb}M`,
    `php_admin_value[post_max_size] = ${phpOptions.uploadMaxFilesizeMb}M`,
    `php_admin_value[error_log] = ${siteDir}/logs/php-error.log`,
    `php_admin_flag[log_errors] = on`,
    `php_admin_flag[allow_url_include] = off`,
    `php_admin_flag[expose_php] = off`,
    `php_admin_value[disable_functions] = exec,passthru,shell_exec,system,proc_open,popen,pcntl_exec,pcntl_fork,pcntl_signal,pcntl_waitpid,pcntl_wexitstatus,pcntl_wifexited,pcntl_wifsignaled,pcntl_wifstopped,pcntl_wstopsig,pcntl_wtermsig,dl,posix_kill,posix_mkfifo,posix_setpgid,posix_setsid,posix_setuid,show_source,highlight_file`,
    `php_admin_value[sys_temp_dir] = ${siteDir}/tmp`,
    `php_admin_value[upload_tmp_dir] = ${siteDir}/tmp`,
    `php_admin_value[session.save_path] = ${siteDir}/tmp`,
    `php_admin_value[open_basedir] = ${siteDir}/public:${siteDir}/tmp:/usr/share/php`,
    ``,
  ].join("\n");
}

/**
 * Generates the WordPress MU-Plugin that routes wp_mail() through the configured
 * panel mailbox, Titan Mail SMTP, or external SMTP relay without needing third-party plugins.
 */
export function generateWpSmtpMuPlugin(
  domain: string,
  smtp: WpSmtpConfig
): string {
  const safeHost = smtp.host.replace(/'/g, "\\'");
  const safeUser = smtp.username.replace(/'/g, "\\'");
  const safePass = smtp.password.replace(/'/g, "\\'");
  const safeFromEmail = (smtp.fromEmail || `wordpress@${domain}`).replace(
    /'/g,
    "\\'"
  );
  const safeFromName = (smtp.fromName || domain).replace(/'/g, "\\'");
  const safeSecure = smtp.encryption === "none" ? "" : smtp.encryption;

  return `<?php
/**
 * Plugin Name: WPCloud Managed Outbound SMTP
 * Description: Automatically routes WordPress transactional emails (password resets, forms, WooCommerce) via WPCloud configured SMTP (${smtp.provider}).
 * Version: 1.0.0
 * Author: WPCloud Panel
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('phpmailer_init', function ($phpmailer) {
    $phpmailer->isSMTP();
    $phpmailer->Host       = '${safeHost}';
    $phpmailer->Port       = ${Number(smtp.port) || 587};
    $phpmailer->SMTPAuth   = ${smtp.username ? "true" : "false"};
    $phpmailer->Username   = '${safeUser}';
    $phpmailer->Password   = '${safePass}';
    $phpmailer->SMTPSecure = '${safeSecure}';
    $phpmailer->From       = '${safeFromEmail}';
    $phpmailer->FromName   = '${safeFromName}';
}, 999);
`;
}

/**
 * Generates the WordPress MU-Plugin that enables instant IP preview via dedicated port
 * without triggering WordPress canonical redirect loops back to the apex domain.
 */
export function generateWpPreviewMuPlugin(
  domain: string,
  previewPort?: number
): string {
  const safeDomain = domain.replace(/'/g, "\\'");
  const portCondition = previewPort
    ? `(isset($_SERVER['SERVER_PORT']) && (int)$_SERVER['SERVER_PORT'] === ${previewPort}) || `
    : "";

  return `<?php
/**
 * Plugin Name: WPCloud Instant IP Preview Helper
 * Description: Enables previewing WordPress sites via VPS IP before DNS propagation, without canonical redirect loops.
 * Version: 1.0.0
 * Author: WPCloud Panel
 */

if (!defined('ABSPATH')) {
    exit;
}

$is_preview = (
    ${portCondition}(isset($_SERVER['HTTP_X_WPCLOUD_PREVIEW']) && $_SERVER['HTTP_X_WPCLOUD_PREVIEW'] === '1') ||
    (isset($_SERVER['SERVER_PORT']) && (int)$_SERVER['SERVER_PORT'] >= 38080 && (int)$_SERVER['SERVER_PORT'] <= 38200)
);

if ($is_preview) {
    $preview_host = $_SERVER['HTTP_HOST'] ?? '';
    if (!empty($preview_host)) {
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $preview_url = $scheme . '://' . $preview_host;

        // 1. Dynamic home and siteurl override for preview requests
        add_filter('option_home', function() use ($preview_url) {
            return $preview_url;
        }, 9999);

        add_filter('option_siteurl', function() use ($preview_url) {
            return $preview_url;
        }, 9999);

        // 2. Disable canonical redirect so WordPress doesn't bounce visitor to the apex domain
        remove_action('template_redirect', 'redirect_canonical');
        add_filter('redirect_canonical', '__return_false', 9999);

        // 3. Keep internal HTML links and assets pointed to preview URL
        add_action('template_redirect', function() use ($preview_url) {
            ob_start(function($buffer) use ($preview_url) {
                if (empty($buffer) || !is_string($buffer)) {
                    return $buffer;
                }
                $target_domain = '${safeDomain}';
                if (!empty($target_domain)) {
                    $patterns = array(
                        'https://' . $target_domain,
                        'http://' . $target_domain,
                        'https://www.' . $target_domain,
                        'http://www.' . $target_domain,
                        '//' . $target_domain,
                        '//www.' . $target_domain,
                    );
                    $buffer = str_replace($patterns, $preview_url, $buffer);
                }
                return $buffer;
            });
        }, 1);

        // 4. Ensure wp-admin / wp-login redirects stay within preview URL
        add_filter('wp_redirect', function($location) use ($preview_url) {
            $target_domain = '${safeDomain}';
            if (!empty($target_domain) && is_string($location)) {
                $patterns = array(
                    'https://' . $target_domain,
                    'http://' . $target_domain,
                    'https://www.' . $target_domain,
                    'http://' . $target_domain,
                );
                $location = str_replace($patterns, $preview_url, $location);
            }
            return $location;
        }, 9999);
    }
}
`;
}

/**
 * Generates an Nginx reverse proxy vhost for either the Admin Panel or Customer Portal subdomain.
 * Port 80 serves ACME challenges and returns 404 until Let's Encrypt SSL is ready so panel login
 * is never exposed over plain HTTP.
 */
export function generatePanelNginxConfig(params: {
  domain: string;
  surface: "admin" | "portal";
  panelPort: number;
  wpcloudRoot?: string;
  sslEnabled: boolean;
}): string {
  const {
    domain,
    surface,
    panelPort,
    wpcloudRoot = "/opt/wpcloud",
    sslEnabled,
  } = params;
  const acmeWebroot = `${wpcloudRoot}/ssl/acme-webroot`;
  const adminerDir = `${wpcloudRoot}/adminer`;
  const sslCert = `/etc/letsencrypt/live/${domain}/fullchain.pem`;
  const sslKey = `/etc/letsencrypt/live/${domain}/privkey.pem`;
  const surfaceLabel = surface === "admin" ? "Admin Panel" : "Customer Portal";

  const lines: string[] = [
    `# ============================================================================`,
    `# WPCloud ${surfaceLabel} Nginx Proxy (${domain})`,
    `# Surface header enforced by Nginx: X-WPCloud-Surface = "${surface}"`,
    `# ============================================================================`,
    `server {`,
    `    listen 80;`,
    `    listen [::]:80;`,
    `    server_name ${domain};`,
    ``,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        root ${acmeWebroot};`,
    `        default_type "text/plain";`,
    `        allow all;`,
    `    }`,
    ``,
    `    location / {`,
    ...(sslEnabled
      ? [`        return 301 https://${domain}$request_uri;`]
      : [`        return 404;`]),
    `    }`,
    `}`,
    ``,
  ];

  if (!sslEnabled) {
    return lines.join("\n");
  }

  lines.push(
    `server {`,
    ...buildSslServerLines(sslCert, sslKey),
    `    server_name ${domain};`,
    `    client_max_body_size 128M;`,
    ``,
    ...buildSecurityHeaderLines(true, true),
    ``,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        root ${acmeWebroot};`,
    `        default_type "text/plain";`,
    `        allow all;`,
    `    }`,
    ``,
    `    # HTTPS Adminer database manager (avoids exposing plain HTTP :7071)`,
    `    location = /adminer {`,
    `        return 301 /adminer/;`,
    `    }`,
    ``,
    `    location ^~ /adminer/ {`,
    `        include fastcgi_params;`,
    `        fastcgi_pass unix:/run/php/php8.3-fpm.sock;`,
    `        fastcgi_param SCRIPT_FILENAME ${adminerDir}/index.php;`,
    `        fastcgi_param SCRIPT_NAME /adminer/index.php;`,
    `    }`,
    ``,
    `    location / {`,
    `        proxy_pass http://127.0.0.1:${panelPort};`,
    `        proxy_http_version 1.1;`,
    `        proxy_set_header Host $host;`,
    `        proxy_set_header X-Real-IP $remote_addr;`,
    `        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
    `        proxy_set_header X-Forwarded-Proto https;`,
    `        proxy_set_header Upgrade $http_upgrade;`,
    `        proxy_set_header Connection "upgrade";`,
    `        proxy_set_header X-WPCloud-Surface "${surface}";`,
    `        proxy_set_header X-WPCloud-Webmail-Domain "";`,
    `        proxy_read_timeout 300s;`,
    `    }`,
    `}`,
    ``
  );

  return lines.join("\n");
}

/**
 * Generates mandatory-only DNS records for pointing a WordPress domain to the VPS.
 * Existing external email (MX/SPF) records are kept separate and never mixed into required DNS.
 */
export function buildSiteDnsInstructions(params: {
  domain: string;
  vpsIpv4: string;
  vpsIpv6?: string;
  includeWww: boolean;
  canonicalHost?: string;
  existingMx?: string[];
  existingSpf?: string;
}): DnsRecordInstruction[] {
  const { domain, vpsIpv4, includeWww } = params;
  const records: DnsRecordInstruction[] = [
    {
      type: "A",
      name: "@",
      value: vpsIpv4,
      ttl: 300,
      purpose: `Points ${domain} to your VPS`,
    },
  ];

  if (includeWww) {
    records.push({
      type: "CNAME",
      name: "www",
      value: domain,
      ttl: 300,
      purpose: `Points www.${domain} to ${domain}`,
    });
  }

  return records;
}

/**
 * Generates the 6 mandatory DNS records required for WPCloud mail hosting & domain-locked HTTPS webmail.
 */
export function buildMailDomainDnsInstructions(
  mailDomain: MailDomainRecord,
  vpsIpv4: string
): DnsRecordInstruction[] {
  const webmailHostname =
    mailDomain.webmailHostname || `webmail.${mailDomain.domain}`;
  return [
    {
      type: "A",
      name: "mail",
      value: vpsIpv4,
      ttl: 300,
      purpose: `Points ${mailDomain.mailHostname} (IMAP/SMTP & SSL certificate) to your VPS`,
    },
    {
      type: "A",
      name: "webmail",
      value: vpsIpv4,
      ttl: 300,
      purpose: `Points ${webmailHostname} (HTTPS webmail & SSL certificate) to your VPS`,
    },
    {
      type: "MX",
      name: "@",
      value: `10 ${mailDomain.mailHostname}`,
      ttl: 3600,
      purpose: `Routes incoming email for @${mailDomain.domain} to this server`,
    },
    {
      type: "TXT",
      name: "@",
      value: `v=spf1 ip4:${vpsIpv4} mx ~all`,
      ttl: 3600,
      purpose: "Authorizes your VPS to send email for this domain (SPF)",
    },
    {
      type: "TXT",
      name: `${mailDomain.dkimSelector}._domainkey`,
      value: `v=DKIM1; k=rsa; p=${mailDomain.dkimPublicKey}`,
      ttl: 3600,
      purpose: "Cryptographic email signature (DKIM)",
    },
    {
      type: "TXT",
      name: "_dmarc",
      value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${mailDomain.domain}`,
      ttl: 3600,
      purpose: "Spoofing protection policy (DMARC)",
    },
  ];
}

/**
 * Generates a minimal HTTP-01 ACME challenge Nginx vhost for mail.<domain> and/or webmail.<domain>
 * so Certbot can issue a trusted SAN Let's Encrypt certificate.
 */
export function generateMailAcmeNginxConfig(
  hostnames: string | string[],
  acmeWebroot: string
): string {
  const list = (Array.isArray(hostnames) ? hostnames : [hostnames])
    .map((h) => h.trim())
    .filter(Boolean);
  if (list.length === 0) {
    throw new Error("At least one hostname is required for ACME Nginx config.");
  }
  const serverNames = list.join(" ");

  return [
    `# WPCloud ACME Webroot Helper for ${serverNames}`,
    `server {`,
    `    listen 80;`,
    `    listen [::]:80;`,
    `    server_name ${serverNames};`,
    ``,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        root ${acmeWebroot};`,
    `        default_type "text/plain";`,
    `        allow all;`,
    `    }`,
    ``,
    `    location / {`,
    `        return 404;`,
    `    }`,
    `}`,
    ``,
  ].join("\n");
}

/**
 * Generates the HTTPS domain-locked webmail Nginx reverse proxy for webmail.<domain>
 * using the SAN certificate stored at /etc/letsencrypt/live/mail.<domain>/.
 */
export function generateMailWebmailNginxConfig(params: {
  domain: string;
  mailHostname: string;
  webmailHostname: string;
  panelPort: number;
  acmeWebroot: string;
  wpcloudRoot?: string;
}): string {
  const {
    domain,
    mailHostname,
    webmailHostname,
    panelPort,
    acmeWebroot,
    wpcloudRoot = "/opt/wpcloud",
  } = params;
  const sslCert = `/etc/letsencrypt/live/${mailHostname}/fullchain.pem`;
  const sslKey = `/etc/letsencrypt/live/${mailHostname}/privkey.pem`;

  return [
    `# ============================================================================`,
    `# WPCloud Domain-Locked HTTPS Webmail Proxy for: ${domain}`,
    `# File: ${wpcloudRoot}/nginx/sites/${mailHostname}.conf`,
    `# ============================================================================`,
    `server {`,
    `    listen 80;`,
    `    listen [::]:80;`,
    `    server_name ${mailHostname} ${webmailHostname};`,
    ``,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        root ${acmeWebroot};`,
    `        default_type "text/plain";`,
    `        allow all;`,
    `    }`,
    ``,
    `    location / {`,
    `        return 301 https://${webmailHostname}$request_uri;`,
    `    }`,
    `}`,
    ``,
    `server {`,
    ...buildSslServerLines(sslCert, sslKey),
    `    server_name ${webmailHostname};`,
    `    client_max_body_size 32M;`,
    ``,
    ...buildSecurityHeaderLines(true, true),
    ``,
    `    location ^~ /.well-known/acme-challenge/ {`,
    `        root ${acmeWebroot};`,
    `        default_type "text/plain";`,
    `        allow all;`,
    `    }`,
    ``,
    `    location / {`,
    `        proxy_pass http://127.0.0.1:${panelPort};`,
    `        proxy_http_version 1.1;`,
    `        proxy_set_header Host $host;`,
    `        proxy_set_header X-Real-IP $remote_addr;`,
    `        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
    `        proxy_set_header X-Forwarded-Proto https;`,
    `        proxy_set_header Upgrade $http_upgrade;`,
    `        proxy_set_header Connection "upgrade";`,
    `        proxy_set_header X-WPCloud-Surface "webmail";`,
    `        proxy_set_header X-WPCloud-Webmail-Domain "${domain}";`,
    `        proxy_read_timeout 300s;`,
    `    }`,
    `}`,
    ``,
  ].join("\n");
}

function escapeXml(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates an Apple Mail / iOS .mobileconfig profile with IMAP (993 SSL) & SMTP (587 STARTTLS).
 */
export function generateAppleMailMobileConfig(params: {
  email: string;
  displayName: string;
  mailHostname: string;
  domain: string;
}): string {
  const email = escapeXml(params.email);
  const displayName = escapeXml(params.displayName || params.email);
  const host = escapeXml(params.mailHostname);
  const domain = escapeXml(params.domain);
  const accountUuid = `wpcloud-mail-${params.domain}-${params.email}`
    .replace(/[^a-zA-Z0-9.-]/g, "-")
    .slice(0, 60);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>EmailAccountDescription</key>
      <string>${email}</string>
      <key>EmailAccountName</key>
      <string>${displayName}</string>
      <key>EmailAccountType</key>
      <string>EmailTypeIMAP</string>
      <key>EmailAddress</key>
      <string>${email}</string>
      <key>IncomingMailServerAuthentication</key>
      <string>EmailAuthPassword</string>
      <key>IncomingMailServerHostName</key>
      <string>${host}</string>
      <key>IncomingMailServerPortNumber</key>
      <integer>993</integer>
      <key>IncomingMailServerUseSSL</key>
      <true/>
      <key>IncomingMailServerUsername</key>
      <string>${email}</string>
      <key>OutgoingMailServerAuthentication</key>
      <string>EmailAuthPassword</string>
      <key>OutgoingMailServerHostName</key>
      <string>${host}</string>
      <key>OutgoingMailServerPortNumber</key>
      <integer>587</integer>
      <key>OutgoingMailServerUseSSL</key>
      <true/>
      <key>OutgoingMailServerUsername</key>
      <string>${email}</string>
      <key>OutgoingPasswordSameAsIncomingPassword</key>
      <true/>
      <key>PayloadDescription</key>
      <string>Configures IMAP &amp; SMTP for ${email}</string>
      <key>PayloadDisplayName</key>
      <string>${email}</string>
      <key>PayloadIdentifier</key>
      <string>com.wpcloud.mail.${accountUuid}</string>
      <key>PayloadType</key>
      <string>com.apple.mail.managed</string>
      <key>PayloadUUID</key>
      <string>11111111-2222-4333-8444-555555555555</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDisplayName</key>
  <string>WPCloud Email (${email})</string>
  <key>PayloadIdentifier</key>
  <string>com.wpcloud.profile.${domain}</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}
