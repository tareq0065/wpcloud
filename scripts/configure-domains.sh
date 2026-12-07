#!/usr/bin/env bash
# ==============================================================================
# WPCloud Dual-Domain & Let's Encrypt SSL Configuration Helper
# - Configures separate Admin Panel and Customer Portal subdomains with
#   Nginx reverse-proxy vhosts + auto-renewing Let's Encrypt HTTPS.
# - Safe & Zero-Downtime: NEVER stops/restarts nginx, mariadb, or php*-fpm,
#   and NEVER touches /etc/nginx/sites-enabled/* or /opt/wpcloud/sites/*.
# ==============================================================================
set -euo pipefail

WPCLOUD_ROOT="${WPCLOUD_ROOT:-/opt/wpcloud}"

if [[ "${EUID}" -ne 0 && "${WPCLOUD_DRY_RUN:-0}" != "1" ]]; then
  echo "[ERROR] Please run with sudo: sudo wpcloud configure-domains"
  exit 1
fi

node_major_version() {
  local bin="$1"
  local ver
  ver=$("${bin}" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo "0")
  if [[ "${ver}" =~ ^[0-9]+$ ]]; then
    echo "${ver}"
  else
    echo "0"
  fi
}

resolve_node_bin() {
  if [[ -n "${WPCLOUD_NODE_BIN:-}" && -x "${WPCLOUD_NODE_BIN}" ]]; then
    if [[ "$(node_major_version "${WPCLOUD_NODE_BIN}")" -ge 22 ]]; then
      echo "${WPCLOUD_NODE_BIN}"
      return 0
    fi
  fi

  if command -v node >/dev/null 2>&1; then
    local sys_node
    sys_node=$(command -v node)
    if [[ "$(node_major_version "${sys_node}")" -lt 22 ]]; then
      echo "[ERROR] System Node.js ($("${sys_node}" -v 2>/dev/null || true)) at ${sys_node} is < 22. Please upgrade Node.js manually." >&2
      return 1
    fi
    echo "${sys_node}"
    return 0
  fi

  local invoking_user="${SUDO_USER:-root}"
  local invoking_home=""
  if command -v getent >/dev/null 2>&1; then
    invoking_home=$(getent passwd "${invoking_user}" 2>/dev/null | cut -d: -f6 || echo "")
  fi
  local nvm_dir candidate ver

  for nvm_dir in "${invoking_home}/.nvm" "/root/.nvm"; do
    if [[ -n "${nvm_dir}" && -d "${nvm_dir}/versions/node" ]]; then
      while IFS= read -r candidate; do
        if [[ -x "${candidate}" ]]; then
          ver=$(node_major_version "${candidate}")
          if [[ "${ver}" -ge 22 ]]; then
            echo "${candidate}"
            return 0
          fi
        fi
      done < <(find "${nvm_dir}/versions/node" -maxdepth 3 -name node \( -type f -o -type l \) 2>/dev/null | sort -Vr)
    fi
  done

  return 1
}

NODE_BIN="$(resolve_node_bin || true)"
if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  echo "[ERROR] Could not locate manually installed system Node.js (>= 22)."
  exit 1
fi

SCRIPT_REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_JS="${WPCLOUD_ROOT}/app/apps/agent/dist/engine.js"
if [[ ! -f "${ENGINE_JS}" && -f "${SCRIPT_REPO_DIR}/apps/agent/dist/engine.js" ]]; then
  ENGINE_JS="${SCRIPT_REPO_DIR}/apps/agent/dist/engine.js"
fi
if [[ ! -f "${ENGINE_JS}" ]]; then
  echo "[ERROR] Compiled agent engine not found at ${ENGINE_JS}."
  echo "        Build WPCloud first with 'npm run build' or 'sudo wpcloud rebuild'."
  exit 1
fi

trim_value() {
  printf '%s' "$1" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

trim_lower() {
  trim_value "$1" | tr '[:upper:]' '[:lower:]'
}

is_valid_hostname() {
  local host="$1"
  [[ "${#host}" -ge 1 && "${#host}" -le 253 ]] || return 1
  [[ "${host}" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]
}

is_valid_email() {
  local email="$1"
  [[ "${email}" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]
}

EXISTING_ADMIN_DOMAIN=""
EXISTING_PORTAL_DOMAIN=""
EXISTING_SSL_EMAIL=""
CONFIG_PANEL_PORT=""
CONFIG_VPS_IPV4=""

{
  IFS= read -r EXISTING_ADMIN_DOMAIN || true
  IFS= read -r EXISTING_PORTAL_DOMAIN || true
  IFS= read -r EXISTING_SSL_EMAIL || true
  IFS= read -r CONFIG_PANEL_PORT || true
  IFS= read -r CONFIG_VPS_IPV4 || true
} < <(WPCLOUD_ROOT="${WPCLOUD_ROOT}" "${NODE_BIN}" --input-type=module -e '
  import fs from "node:fs";
  import path from "node:path";

  const root = process.env.WPCLOUD_ROOT || "/opt/wpcloud";
  const readJson = (p) => {
    try {
      const raw = fs.readFileSync(p, "utf8");
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const readEnvFile = (p) => {
    const out = {};
    try {
      for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
        const idx = line.indexOf("=");
        if (idx > 0 && !line.trimStart().startsWith("#")) {
          out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }
    } catch {}
    return out;
  };

  const cfg = readJson(path.join(root, "config", "config.json"));
  const db = readJson(path.join(root, "data", "panel-db.json"));
  const envCfg = readEnvFile(path.join(root, "config", "secrets.env"));
  const s = (db.settings && typeof db.settings === "object") ? db.settings : {};
  const clean = (v) => String(v ?? "").replace(/[\r\n]/g, "").trim();

  console.log(clean(cfg.adminDomain || s.adminDomain).toLowerCase());
  console.log(clean(cfg.portalDomain || s.portalDomain).toLowerCase());
  console.log(clean(cfg.letsencryptEmail || s.letsencryptEmail));
  console.log(clean(cfg.panelPort || s.panelPort || envCfg.WPCLOUD_PANEL_PORT));
  console.log(clean(cfg.vpsIpv4 || s.vpsIpv4 || envCfg.WPCLOUD_VPS_IPV4));
')

PANEL_PORT="${WPCLOUD_PANEL_PORT:-${CONFIG_PANEL_PORT:-7070}}"
if ! [[ "${PANEL_PORT}" =~ ^[0-9]+$ ]] || [[ "${PANEL_PORT}" -lt 1 || "${PANEL_PORT}" -gt 65535 ]]; then
  PANEL_PORT="7070"
fi

VPS_IPV4="${WPCLOUD_VPS_IPV4:-${CONFIG_VPS_IPV4:-}}"
if [[ -z "${VPS_IPV4}" && "${WPCLOUD_DRY_RUN:-0}" != "1" ]]; then
  VPS_IPV4="$(curl -4 -fsSL --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi

EXPLICIT_ADMIN_DOMAIN="$(trim_lower "${WPCLOUD_ADMIN_DOMAIN:-}")"
EXPLICIT_PORTAL_DOMAIN="$(trim_lower "${WPCLOUD_PORTAL_DOMAIN:-}")"
EXPLICIT_SSL_EMAIL="$(trim_value "${WPCLOUD_SSL_EMAIL:-}")"
HAS_EXPLICIT_DOMAIN_ENV=0
if [[ -n "${EXPLICIT_ADMIN_DOMAIN}" || -n "${EXPLICIT_PORTAL_DOMAIN}" ]]; then
  HAS_EXPLICIT_DOMAIN_ENV=1
fi

DEFAULT_ADMIN_DOMAIN="${EXPLICIT_ADMIN_DOMAIN:-${EXISTING_ADMIN_DOMAIN}}"
DEFAULT_PORTAL_DOMAIN="${EXPLICIT_PORTAL_DOMAIN:-${EXISTING_PORTAL_DOMAIN}}"
DEFAULT_SSL_EMAIL="${EXPLICIT_SSL_EMAIL:-${EXISTING_SSL_EMAIL}}"

ADMIN_DOMAIN=""
PORTAL_DOMAIN=""
SSL_EMAIL=""

print_fallback_notice() {
  echo ""
  echo "  • Dual-domain SSL setup skipped. Fallback IP HTTPS remains active:"
  echo "    https://${VPS_IPV4:-YOUR_VPS_IP}:${PANEL_PORT}"
  echo "  • Whenever your DNS A records are ready, run: sudo wpcloud configure-domains"
}

if [[ "${WPCLOUD_SKIP_DOMAIN_PROMPT:-0}" == "1" && "${HAS_EXPLICIT_DOMAIN_ENV}" -eq 0 ]]; then
  echo ""
  echo "  • Skipping panel domain configuration (WPCLOUD_SKIP_DOMAIN_PROMPT=1; existing config preserved)."
  if [[ -n "${EXISTING_ADMIN_DOMAIN}" && -n "${EXISTING_PORTAL_DOMAIN}" ]]; then
    echo "  • Existing configured domains: ${EXISTING_ADMIN_DOMAIN}, ${EXISTING_PORTAL_DOMAIN}"
  else
    echo "  • Fallback IP HTTPS: https://${VPS_IPV4:-YOUR_VPS_IP}:${PANEL_PORT}"
  fi
  echo "  • Run 'sudo wpcloud configure-domains' anytime to configure or re-issue SSL."
  exit 0
fi

if [[ -t 0 && "${WPCLOUD_SKIP_DOMAIN_PROMPT:-0}" != "1" ]]; then
  echo ""
  echo "------------------------------------------------------------------"
  echo "  WPCloud Dual-Domain & Let's Encrypt HTTPS Setup"
  echo "  Point two distinct DNS 'A' records to your VPS IP (${VPS_IPV4:-YOUR_VPS_IP}):"
  echo "    1. Admin Panel subdomain      (e.g. admin.example.com)"
  echo "    2. Customer Portal subdomain  (e.g. portal.example.com)"
  echo "  Press Enter to keep [current] values, or leave blank to skip."
  echo "------------------------------------------------------------------"

  while true; do
    if [[ -n "${DEFAULT_ADMIN_DOMAIN}" ]]; then
      printf "  1. Admin Panel subdomain (e.g. admin.example.com) [%s]: " "${DEFAULT_ADMIN_DOMAIN}"
    else
      printf "  1. Admin Panel subdomain (e.g. admin.example.com, Enter to skip): "
    fi
    IFS= read -r input_admin || input_admin=""
    input_admin="$(trim_lower "${input_admin}")"
    if [[ -z "${input_admin}" ]]; then
      ADMIN_DOMAIN="${DEFAULT_ADMIN_DOMAIN}"
      break
    fi
    if is_valid_hostname "${input_admin}"; then
      ADMIN_DOMAIN="${input_admin}"
      break
    fi
    echo "  [WARN] '${input_admin}' is not a valid hostname (e.g. admin.example.com)."
  done

  portal_blank_warned=0
  while true; do
    if [[ -n "${DEFAULT_PORTAL_DOMAIN}" ]]; then
      printf "  2. Customer Portal subdomain (e.g. portal.example.com) [%s]: " "${DEFAULT_PORTAL_DOMAIN}"
    else
      printf "  2. Customer Portal subdomain (e.g. portal.example.com, Enter to skip): "
    fi
    IFS= read -r input_portal || input_portal=""
    input_portal="$(trim_lower "${input_portal}")"
    if [[ -z "${input_portal}" ]]; then
      PORTAL_DOMAIN="${DEFAULT_PORTAL_DOMAIN}"
      if [[ -n "${ADMIN_DOMAIN}" && -z "${PORTAL_DOMAIN}" && "${portal_blank_warned}" -eq 0 ]]; then
        portal_blank_warned=1
        echo "  [WARN] Both Admin Panel and Customer Portal subdomains are required together."
        echo "         Enter a Customer Portal subdomain, or press Enter again to skip for now."
        continue
      fi
      break
    fi
    if ! is_valid_hostname "${input_portal}"; then
      echo "  [WARN] '${input_portal}' is not a valid hostname (e.g. portal.example.com)."
      continue
    fi
    if [[ -n "${ADMIN_DOMAIN}" && "${input_portal}" == "${ADMIN_DOMAIN}" ]]; then
      echo "  [WARN] Customer Portal subdomain must be distinct from Admin Panel (${ADMIN_DOMAIN})."
      continue
    fi
    PORTAL_DOMAIN="${input_portal}"
    break
  done

  if [[ -z "${ADMIN_DOMAIN}" || -z "${PORTAL_DOMAIN}" ]]; then
    print_fallback_notice
    exit 0
  fi

  while true; do
    if [[ -n "${DEFAULT_SSL_EMAIL}" ]]; then
      printf "  3. Let's Encrypt email (e.g. admin@example.com) [%s]: " "${DEFAULT_SSL_EMAIL}"
    else
      printf "  3. Let's Encrypt email (e.g. admin@example.com): "
    fi
    IFS= read -r input_email || input_email=""
    input_email="$(trim_value "${input_email}")"
    if [[ -z "${input_email}" ]]; then
      if [[ -n "${DEFAULT_SSL_EMAIL}" ]] && is_valid_email "${DEFAULT_SSL_EMAIL}"; then
        SSL_EMAIL="${DEFAULT_SSL_EMAIL}"
        break
      fi
      echo "  [WARN] A valid email address is required for Let's Encrypt SSL certificates."
      continue
    fi
    if is_valid_email "${input_email}"; then
      SSL_EMAIL="${input_email}"
      break
    fi
    echo "  [WARN] '${input_email}' is not a valid email address."
  done
else
  ADMIN_DOMAIN="${DEFAULT_ADMIN_DOMAIN}"
  PORTAL_DOMAIN="${DEFAULT_PORTAL_DOMAIN}"
  SSL_EMAIL="${DEFAULT_SSL_EMAIL}"

  if [[ -z "${ADMIN_DOMAIN}" && -z "${PORTAL_DOMAIN}" ]]; then
    print_fallback_notice
    exit 0
  fi

  non_interactive_issue=""
  if [[ -z "${ADMIN_DOMAIN}" || -z "${PORTAL_DOMAIN}" ]]; then
    non_interactive_issue="Both adminDomain and portalDomain must be configured together."
  elif ! is_valid_hostname "${ADMIN_DOMAIN}"; then
    non_interactive_issue="Invalid Admin Panel domain '${ADMIN_DOMAIN}'."
  elif ! is_valid_hostname "${PORTAL_DOMAIN}"; then
    non_interactive_issue="Invalid Customer Portal domain '${PORTAL_DOMAIN}'."
  elif [[ "${ADMIN_DOMAIN}" == "${PORTAL_DOMAIN}" ]]; then
    non_interactive_issue="Admin Panel domain and Customer Portal domain must be distinct."
  elif ! is_valid_email "${SSL_EMAIL}"; then
    non_interactive_issue="A valid Let's Encrypt email is required."
  fi

  if [[ -n "${non_interactive_issue}" ]]; then
    explicit_invalid_email=0
    if [[ -n "${EXPLICIT_SSL_EMAIL}" ]] && ! is_valid_email "${EXPLICIT_SSL_EMAIL}"; then
      explicit_invalid_email=1
    fi
    if [[ "${HAS_EXPLICIT_DOMAIN_ENV}" -eq 1 || "${explicit_invalid_email}" -eq 1 ]]; then
      echo "[ERROR] ${non_interactive_issue}" >&2
      exit 1
    fi
    echo ""
    echo "  [WARN] Skipping panel domain SSL configuration due to incomplete saved config: ${non_interactive_issue}"
    echo "  • Existing config was preserved and fallback IP HTTPS remains active: https://${VPS_IPV4:-YOUR_VPS_IP}:${PANEL_PORT}"
    echo "  • Run 'sudo wpcloud configure-domains' to complete dual-domain HTTPS setup."
    exit 0
  fi
fi

if [[ "${WPCLOUD_DRY_RUN:-0}" != "1" ]]; then
  if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    echo "  • Allowing TCP ports 80 and 443 in UFW for ACME challenges & HTTPS..."
    ufw allow 80/tcp comment "WPCloud HTTP / ACME" >/dev/null 2>&1 || true
    ufw allow 443/tcp comment "WPCloud HTTPS" >/dev/null 2>&1 || true
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now certbot.timer >/dev/null 2>&1 || true
  fi
fi

echo ""
echo "  • Applying panel domain Nginx vhosts & Let's Encrypt SSL..."
echo "    - Admin Panel:     ${ADMIN_DOMAIN}"
echo "    - Customer Portal: ${PORTAL_DOMAIN}"
echo "    - Let's Encrypt:   ${SSL_EMAIL}"

WPCLOUD_ROOT="${WPCLOUD_ROOT}" \
WPCLOUD_ENGINE_JS="${ENGINE_JS}" \
WPCLOUD_CFG_ADMIN_DOMAIN="${ADMIN_DOMAIN}" \
WPCLOUD_CFG_PORTAL_DOMAIN="${PORTAL_DOMAIN}" \
WPCLOUD_CFG_SSL_EMAIL="${SSL_EMAIL}" \
WPCLOUD_CFG_PANEL_PORT="${PANEL_PORT}" \
WPCLOUD_CFG_VPS_IPV4="${VPS_IPV4}" \
"${NODE_BIN}" --input-type=module -e '
  import crypto from "node:crypto";
  import fs from "node:fs";
  import path from "node:path";
  import { pathToFileURL } from "node:url";

  const wpcloudRoot = process.env.WPCLOUD_ROOT || "/opt/wpcloud";
  const engineJs = process.env.WPCLOUD_ENGINE_JS;
  const adminDomain = (process.env.WPCLOUD_CFG_ADMIN_DOMAIN || "").trim().toLowerCase();
  const portalDomain = (process.env.WPCLOUD_CFG_PORTAL_DOMAIN || "").trim().toLowerCase();
  const letsencryptEmail = (process.env.WPCLOUD_CFG_SSL_EMAIL || "").trim();
  const panelPort = Number(process.env.WPCLOUD_CFG_PANEL_PORT || 7070);
  const vpsIpv4 = (process.env.WPCLOUD_CFG_VPS_IPV4 || "").trim();

  function writeFileAtomicSync(targetPath, content, mode) {
    const resolved = path.resolve(targetPath);
    const dir = path.dirname(resolved);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.${path.basename(resolved)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
    );
    try {
      fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
      fs.renameSync(tmpPath, resolved);
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {}
      throw err;
    }
  }

  const { AgentEngine } = await import(pathToFileURL(engineJs).href);
  const engine = new AgentEngine({ wpcloudRoot });
  const result = await engine.configurePanelDomainsNginxAndSsl({
    adminDomain,
    portalDomain,
    letsencryptEmail,
    panelPort,
    vpsIpv4: vpsIpv4 || undefined,
    attemptSsl: true,
  });

  // Atomically merge updated domain settings into config/config.json (preserving all other keys)
  const cfgPath = path.join(wpcloudRoot, "config", "config.json");
  let existingCfg = {};
  if (fs.existsSync(cfgPath)) {
    const rawCfg = fs.readFileSync(cfgPath, "utf8");
    if (rawCfg.trim()) {
      const parsedCfg = JSON.parse(rawCfg);
      if (parsedCfg && typeof parsedCfg === "object" && !Array.isArray(parsedCfg)) {
        existingCfg = parsedCfg;
      }
    }
  }
  const nextCfg = {
    ...existingCfg,
    wpcloudRoot,
    panelPort: Number(existingCfg.panelPort || panelPort),
    adminerPort: Number(existingCfg.adminerPort || process.env.WPCLOUD_ADMINER_PORT || 7071),
    panelHttps: typeof existingCfg.panelHttps === "boolean" ? existingCfg.panelHttps : true,
    vpsIpv4: vpsIpv4 || existingCfg.vpsIpv4 || "",
    adminDomain,
    portalDomain,
    letsencryptEmail,
  };
  writeFileAtomicSync(cfgPath, JSON.stringify(nextCfg, null, 2) + "\n", 0o644);

  // Atomically sync settings into data/panel-db.json if it exists (never touch sites, users, mailServer, or jobs)
  const dbPath = path.join(wpcloudRoot, "data", "panel-db.json");
  if (fs.existsSync(dbPath)) {
    const rawDb = fs.readFileSync(dbPath, "utf8");
    if (rawDb.trim()) {
      const parsedDb = JSON.parse(rawDb);
      if (!parsedDb || typeof parsedDb !== "object" || Array.isArray(parsedDb)) {
        throw new Error(`Invalid panel-db.json structure at ${dbPath}`);
      }
      if (!parsedDb.settings || typeof parsedDb.settings !== "object" || Array.isArray(parsedDb.settings)) {
        parsedDb.settings = {};
      }
      parsedDb.settings.adminDomain = adminDomain;
      parsedDb.settings.portalDomain = portalDomain;
      parsedDb.settings.letsencryptEmail = letsencryptEmail;
      writeFileAtomicSync(dbPath, JSON.stringify(parsedDb, null, 2), 0o600);
    }
  }

  console.log("");
  if (result.adminSslReady) {
    console.log(`  [OK] Admin Panel HTTPS active:     https://${adminDomain}`);
  } else {
    console.log(`  [PENDING] Admin Panel SSL pending: https://${adminDomain}`);
  }
  if (result.portalSslReady) {
    console.log(`  [OK] Customer Portal HTTPS active: https://${portalDomain}`);
  } else {
    console.log(`  [PENDING] Customer Portal SSL pending: https://${portalDomain}`);
  }

  if (Array.isArray(result.warnings) && result.warnings.length > 0) {
    console.log("");
    console.log("  Warnings / Pending DNS Steps:");
    for (const warning of result.warnings) {
      console.log(`    - ${warning}`);
    }
    console.log("");
    console.log("  Required DNS A Records:");
    console.log(`    • A  ${adminDomain}  -> ${vpsIpv4 || "YOUR_VPS_IP"}`);
    console.log(`    • A  ${portalDomain} -> ${vpsIpv4 || "YOUR_VPS_IP"}`);
    console.log(`  Fallback IP HTTPS remains active: https://${vpsIpv4 || "YOUR_VPS_IP"}:${panelPort}`);
    console.log("  Once DNS propagates, run: sudo wpcloud configure-domains");
  }
'

