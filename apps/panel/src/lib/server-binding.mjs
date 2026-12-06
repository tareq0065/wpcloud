import fs from "node:fs";
import path from "node:path";

const DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Resolves the panel's listen address and TLS mode safely.
 * Switches to plain HTTP on 127.0.0.1 ONLY when adminDomain is configured,
 * its Nginx vhost exists, and its Let's Encrypt certificate is on disk.
 * Otherwise keeps 0.0.0.0 fallback so the server owner is never locked out.
 */
export function resolvePanelBinding({
  wpcloudRoot = process.env.WPCLOUD_ROOT || "/opt/wpcloud",
  letsencryptLiveDir = process.env.WPCLOUD_LETSENCRYPT_LIVE_DIR ||
    "/etc/letsencrypt/live",
  envPanelHttps = process.env.WPCLOUD_PANEL_HTTPS,
} = {}) {
  const certPath = path.join(wpcloudRoot, "ssl", "panel", "cert.pem");
  const keyPath = path.join(wpcloudRoot, "ssl", "panel", "key.pem");
  const configPath = path.join(wpcloudRoot, "config", "config.json");
  const adminNginxConfPath = path.join(
    wpcloudRoot,
    "nginx",
    "sites",
    "01-wpcloud-admin.conf"
  );

  let adminDomain = "";
  let cfgPanelHttps;

  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (typeof cfg?.adminDomain === "string") {
        adminDomain = cfg.adminDomain.trim().toLowerCase();
      }
      if (typeof cfg?.panelHttps === "boolean") {
        cfgPanelHttps = cfg.panelHttps;
      }
    }
  } catch {
    // Ignore malformed config and fall back safely
  }

  const validAdminDomain = Boolean(adminDomain && DOMAIN_REGEX.test(adminDomain));
  const resolvedLiveRoot = path.resolve(letsencryptLiveDir);
  const adminLeCertPath = validAdminDomain
    ? path.resolve(resolvedLiveRoot, adminDomain, "fullchain.pem")
    : "";
  const safeLeCertPath = Boolean(
    adminLeCertPath && adminLeCertPath.startsWith(resolvedLiveRoot + path.sep)
  );

  const behindNginx = Boolean(
    validAdminDomain &&
      safeLeCertPath &&
      fs.existsSync(adminNginxConfPath) &&
      fs.existsSync(adminLeCertPath)
  );

  if (behindNginx) {
    return {
      hostname: "127.0.0.1",
      useHttps: false,
      behindNginx: true,
      adminDomain,
      certPath,
      keyPath,
    };
  }

  let useHttps = envPanelHttps !== "false";
  if (typeof cfgPanelHttps === "boolean") {
    useHttps = cfgPanelHttps;
  }
  const hasSelfSignedCert = fs.existsSync(certPath) && fs.existsSync(keyPath);

  return {
    hostname: "0.0.0.0",
    useHttps: Boolean(useHttps && hasSelfSignedCert),
    behindNginx: false,
    adminDomain: validAdminDomain ? adminDomain : "",
    certPath,
    keyPath,
  };
}

/**
 * Prevents header spoofing on the direct :7070 pre-SSL fallback listener in production.
 * When Nginx is NOT in front (!behindNginx), inbound X-WPCloud-Surface and
 * X-WPCloud-Webmail-Domain headers cannot be trusted from external clients.
 * Loopback internal reconcile calls preserve their headerless path so /api/internal/reconcile works.
 */
export function applyFallbackSurfaceHeaders(req, { dev, behindNginx }) {
  if (dev || behindNginx) return;

  delete req.headers["x-wpcloud-webmail-domain"];

  const pathname = String(req.url || "").split("?")[0];
  const remoteAddr = String(req.socket?.remoteAddress || "");
  const isLoopback =
    remoteAddr === "127.0.0.1" ||
    remoteAddr === "::1" ||
    remoteAddr === "::ffff:127.0.0.1";
  const isInternalReconcile =
    isLoopback &&
    pathname === "/api/internal/reconcile" &&
    Boolean(req.headers["x-wpcloud-internal-secret"]);

  if (isInternalReconcile) {
    delete req.headers["x-wpcloud-surface"];
  } else {
    req.headers["x-wpcloud-surface"] = "admin";
  }
}
