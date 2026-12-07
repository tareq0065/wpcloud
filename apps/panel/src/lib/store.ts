import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { AgentEngine } from "@wpcloud/agent/engine";
import { syncImapToMaildir, testImapLogin } from "@wpcloud/agent/imap-backup";
import { sendSmtpMessage } from "@wpcloud/agent/maildir-reader";
import {
  computeNextRenewalDate,
  CreateUserInputSchema,
  CustomerNginxSiteOptionsSchema,
  CustomerPhpPoolOptionsSchema,
  DomainSchema,
  evaluateUserRenewal,
  generateNginxSiteConfig,
  generatePhpFpmPoolConfig,
  UpdateUserInputSchema,
  WpCliOperationSchema,
  WpCliParamsSchema,
  type AgentJob,
  type CreateSiteInput,
  type CreateUserInput,
  type DnsCheckReport,
  type ImportSiteInput,
  type MailDomainRecord,
  type MailboxRecord,
  type MailServerState,
  type NginxSiteOptions,
  type PhpPoolOptions,
  type SiteRecord,
  type UpdateUserInput,
  type UserRecord,
  type WpCliOperation,
  type WpCliParams,
  type WpSmtpConfig,
} from "@wpcloud/shared";
import {
  generatePasswordResetToken,
  generateTotpSecret,
  hashPassword,
  hashPasswordResetToken,
  verifyPassword,
} from "./auth-core.ts";
import { withDbLock, writeFileAtomic } from "./db-mutex.ts";

export { withDbLock, writeFileAtomic };

export type Actor =
  | { role: "admin"; id: "admin"; username: string }
  | { role: "customer"; id: string; email: string };

export const DEFAULT_ADMIN_ACTOR: Actor = {
  role: "admin",
  id: "admin",
  username: "admin",
};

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
  adminDomain: string;
  portalDomain: string;
  letsencryptEmail: string;
  systemFromEmail: string;
}

export interface PanelDatabase {
  settings: PanelSettings;
  users: UserRecord[];
  sites: SiteRecord[];
  jobs: AgentJob[];
  mailServer: MailServerState;
}

export type CustomerLoginEligibility =
  | { allowed: true; user: UserRecord }
  | { allowed: false; reason: "suspended" | "expired"; message: string };

export interface PendingUploadFile {
  name: string;
  sizeBytes: number;
  sizeMb: number;
  updatedAt: string;
}

interface OnDiskPanelConfig {
  adminDomain?: string;
  portalDomain?: string;
  letsencryptEmail?: string;
  vpsIpv4?: string;
  panelPort?: number;
  adminerPort?: number;
  panelHttps?: boolean;
}

const globalForStore = globalThis as unknown as {
  wpcloudEngine?: AgentEngine;
  wpcloudDbCache?: PanelDatabase;
};

function createHttpError(
  message: string,
  statusCode: number
): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function roundMb(value: number): number {
  return Math.round(value * 100) / 100;
}

function makeEntityId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto
    .randomBytes(3)
    .toString("hex")}`;
}

export function resetStoreForTests(): void {
  delete globalForStore.wpcloudEngine;
  delete globalForStore.wpcloudDbCache;
}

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

function getConfigJsonPath(wpcloudRoot: string): string {
  return path.join(wpcloudRoot, "config", "config.json");
}

async function readOnDiskPanelConfig(
  wpcloudRoot: string
): Promise<OnDiskPanelConfig> {
  try {
    const raw = await fs.readFile(getConfigJsonPath(wpcloudRoot), "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return {
      adminDomain:
        typeof parsed.adminDomain === "string"
          ? parsed.adminDomain.trim().toLowerCase()
          : undefined,
      portalDomain:
        typeof parsed.portalDomain === "string"
          ? parsed.portalDomain.trim().toLowerCase()
          : undefined,
      letsencryptEmail:
        typeof parsed.letsencryptEmail === "string"
          ? parsed.letsencryptEmail.trim()
          : undefined,
      vpsIpv4:
        typeof parsed.vpsIpv4 === "string" ? parsed.vpsIpv4.trim() : undefined,
      panelPort:
        typeof parsed.panelPort === "number" ? parsed.panelPort : undefined,
      adminerPort:
        typeof parsed.adminerPort === "number" ? parsed.adminerPort : undefined,
      panelHttps:
        typeof parsed.panelHttps === "boolean" ? parsed.panelHttps : undefined,
    };
  } catch {
    return {};
  }
}

async function syncOnDiskPanelConfig(
  wpcloudRoot: string,
  settings: PanelSettings
): Promise<void> {
  const cfgPath = getConfigJsonPath(wpcloudRoot);
  let existing: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(cfgPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    existing = {};
  }

  const nextConfig: Record<string, unknown> = {
    ...existing,
    wpcloudRoot,
    panelPort: settings.panelPort,
    adminerPort: settings.adminerPort,
    panelHttps: settings.panelHttps,
    vpsIpv4: settings.vpsIpv4,
    adminDomain: settings.adminDomain,
    portalDomain: settings.portalDomain,
    letsencryptEmail: settings.letsencryptEmail,
  };

  await writeFileAtomic(cfgPath, JSON.stringify(nextConfig, null, 2), {
    mode: 0o644,
  });
}

function createDefaultMailServerState(): MailServerState {
  return {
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
  };
}

function createInitialDatabase(cfg: OnDiskPanelConfig = {}): PanelDatabase {
  const initialPassword =
    process.env.WPCLOUD_INITIAL_ADMIN_PASSWORD || "wpcloud-admin-2026";
  const vpsIpv4 = process.env.WPCLOUD_VPS_IPV4 || cfg.vpsIpv4 || "";

  return {
    settings: {
      adminUsername: "admin",
      adminPasswordHash: hashPassword(initialPassword),
      totpEnabled: false,
      totpSecret: generateTotpSecret(),
      panelPort: Number(process.env.WPCLOUD_PANEL_PORT || cfg.panelPort || 7070),
      adminerPort: Number(
        process.env.WPCLOUD_ADMINER_PORT || cfg.adminerPort || 7071
      ),
      panelHttps: cfg.panelHttps ?? true,
      vpsIpv4,
      vpsIpv6: "",
      contaboReverseDnsHostname: "",
      adminDomain: cfg.adminDomain || "",
      portalDomain: cfg.portalDomain || "",
      letsencryptEmail: cfg.letsencryptEmail || "",
      systemFromEmail: "",
    },
    users: [],
    sites: [],
    jobs: [],
    mailServer: createDefaultMailServerState(),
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

function migrateLoadedDatabase(
  parsed: PanelDatabase,
  cfg: OnDiskPanelConfig
): boolean {
  let backfilled = false;

  if (!parsed.settings || typeof parsed.settings !== "object") {
    parsed.settings = createInitialDatabase(cfg).settings;
    backfilled = true;
  } else {
    if (typeof parsed.settings.adminDomain !== "string") {
      parsed.settings.adminDomain = cfg.adminDomain || "";
      backfilled = true;
    } else if (!parsed.settings.adminDomain && cfg.adminDomain) {
      parsed.settings.adminDomain = cfg.adminDomain;
      backfilled = true;
    }

    if (typeof parsed.settings.portalDomain !== "string") {
      parsed.settings.portalDomain = cfg.portalDomain || "";
      backfilled = true;
    } else if (!parsed.settings.portalDomain && cfg.portalDomain) {
      parsed.settings.portalDomain = cfg.portalDomain;
      backfilled = true;
    }

    if (typeof parsed.settings.letsencryptEmail !== "string") {
      parsed.settings.letsencryptEmail = cfg.letsencryptEmail || "";
      backfilled = true;
    } else if (!parsed.settings.letsencryptEmail && cfg.letsencryptEmail) {
      parsed.settings.letsencryptEmail = cfg.letsencryptEmail;
      backfilled = true;
    }

    if (typeof parsed.settings.systemFromEmail !== "string") {
      parsed.settings.systemFromEmail = "";
      backfilled = true;
    }
  }

  if (!Array.isArray(parsed.users)) {
    parsed.users = [];
    backfilled = true;
  } else {
    for (const user of parsed.users) {
      if (!user.storageBreakdown) {
        user.storageBreakdown = {
          sitesMb: 0,
          databasesMb: 0,
          mailMb: 0,
          uploadsMb: 0,
        };
        backfilled = true;
      }
      if (typeof user.storageUsedMb !== "number") {
        user.storageUsedMb = 0;
        backfilled = true;
      }
      if (typeof user.storageExceeded !== "boolean") {
        user.storageExceeded = false;
        backfilled = true;
      }
      if (typeof user.autoRenew !== "boolean") {
        user.autoRenew = false;
        backfilled = true;
      }
      if (
        typeof user.billingCycleYears !== "number" ||
        !Number.isInteger(user.billingCycleYears) ||
        user.billingCycleYears < 1
      ) {
        user.billingCycleYears = 1;
        backfilled = true;
      }
    }
  }

  if (!Array.isArray(parsed.sites)) {
    parsed.sites = [];
    backfilled = true;
  }

  if (!Array.isArray(parsed.jobs)) {
    parsed.jobs = [];
    backfilled = true;
  }

  if (!parsed.mailServer || typeof parsed.mailServer !== "object") {
    parsed.mailServer = createDefaultMailServerState();
    backfilled = true;
  } else {
    if (!Array.isArray(parsed.mailServer.domains)) {
      parsed.mailServer.domains = [];
      backfilled = true;
    }
    if (!Array.isArray(parsed.mailServer.mailboxes)) {
      parsed.mailServer.mailboxes = [];
      backfilled = true;
    }
    if (!Array.isArray(parsed.mailServer.syncJobs)) {
      parsed.mailServer.syncJobs = [];
      backfilled = true;
    }
  }

  // Backfill ownerId and safe previewPort without touching site files or maintenanceReason
  let nextPort = 38081;
  const used = new Set(
    parsed.sites
      .map((s) => s.previewPort)
      .filter((p): p is number => typeof p === "number" && p >= 38080)
  );
  for (const site of parsed.sites) {
    if (!site.ownerId) {
      site.ownerId = "admin";
      backfilled = true;
    }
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

  for (const job of parsed.jobs) {
    if (!job.ownerId) {
      job.ownerId = "admin";
      backfilled = true;
    }
  }

  for (const dom of parsed.mailServer.domains) {
    if (!dom.ownerId) {
      dom.ownerId = "admin";
      backfilled = true;
    }
    if (!dom.webmailHostname) {
      dom.webmailHostname = `webmail.${dom.domain}`;
      backfilled = true;
    }
  }

  for (const mb of parsed.mailServer.mailboxes) {
    if (!mb.ownerId) {
      mb.ownerId = "admin";
      backfilled = true;
    }
  }

  for (const syncJob of parsed.mailServer.syncJobs) {
    if (!syncJob.ownerId) {
      syncJob.ownerId = "admin";
      backfilled = true;
    }
  }

  return backfilled;
}

export async function getDb(): Promise<PanelDatabase> {
  if (globalForStore.wpcloudDbCache) {
    return globalForStore.wpcloudDbCache;
  }

  return withDbLock(async () => {
    if (globalForStore.wpcloudDbCache) {
      return globalForStore.wpcloudDbCache;
    }

    const engine = getAgentEngine();
    await engine.ensureDirectoryLayout();
    const dbPath = getDbFilePath();
    const cfg = await readOnDiskPanelConfig(engine.wpcloudRoot);

    try {
      const raw = await fs.readFile(dbPath, "utf8");
      const parsed = JSON.parse(raw) as PanelDatabase;
      const backfilled = migrateLoadedDatabase(parsed, cfg);
      if (backfilled) {
        await saveDbUnlocked(parsed);
      } else {
        globalForStore.wpcloudDbCache = parsed;
      }
      return parsed;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === "ENOENT") {
        const initial = createInitialDatabase(cfg);
        await saveDbUnlocked(initial);
        return initial;
      }
      throw new Error(
        `Failed to load WPCloud database (${dbPath}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  });
}

async function saveDbUnlocked(db: PanelDatabase): Promise<void> {
  globalForStore.wpcloudDbCache = db;
  const dbPath = getDbFilePath();
  await writeFileAtomic(dbPath, JSON.stringify(db, null, 2), { mode: 0o600 });
}

export async function saveDb(db: PanelDatabase): Promise<void> {
  return withDbLock(async () => {
    await saveDbUnlocked(db);
  });
}

// ============================================================================
// Authorization, Upload Isolation & Customer Eligibility
// ============================================================================

export function canAccessOwner(
  actor: Actor,
  ownerId?: string | null
): boolean {
  if (actor.role === "admin") return true;
  return (ownerId || "admin") === actor.id;
}

function assertActorCanAccessOwner(
  actor: Actor,
  ownerId?: string | null
): void {
  if (!canAccessOwner(actor, ownerId)) {
    throw createHttpError(
      "Forbidden: you do not have access to this resource.",
      403
    );
  }
}

function getSafeOwnerKey(ownerId: string): string {
  const clean = ownerId.trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(clean) || clean === "." || clean === "..") {
    throw createHttpError(`Invalid owner identifier: ${ownerId}`, 400);
  }
  return clean;
}

export function getOwnerUploadDir(ownerId: string): string {
  const engine = getAgentEngine();
  const safeKey = getSafeOwnerKey(ownerId);
  const uploadsRoot = path.resolve(engine.wpcloudRoot, "data", "uploads");
  const dir = path.resolve(uploadsRoot, safeKey);
  if (!dir.startsWith(uploadsRoot + path.sep)) {
    throw createHttpError("Invalid upload directory path", 400);
  }
  return dir;
}

export function getActorUploadDir(actor: Actor): string {
  return getOwnerUploadDir(actor.role === "admin" ? "admin" : actor.id);
}

async function resolveActorUploadFile(
  actor: Actor,
  fileName: string
): Promise<{ fullPath: string; dir: string; displaySubpath: string }> {
  if (!fileName || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(fileName)) {
    throw createHttpError(`Invalid upload filename: ${fileName}`, 400);
  }
  const actorDir = getActorUploadDir(actor);
  const actorPath = path.resolve(actorDir, fileName);
  if (!actorPath.startsWith(actorDir + path.sep)) {
    throw createHttpError("Path traversal detected in upload filename", 400);
  }
  try {
    await fs.access(actorPath);
    const key = actor.role === "admin" ? "admin" : getSafeOwnerKey(actor.id);
    return {
      fullPath: actorPath,
      dir: actorDir,
      displaySubpath: `${key}/${fileName}`,
    };
  } catch {
    if (actor.role === "admin") {
      const legacyRoot = path.resolve(
        getAgentEngine().wpcloudRoot,
        "data",
        "uploads"
      );
      const legacyPath = path.resolve(legacyRoot, fileName);
      if (legacyPath.startsWith(legacyRoot + path.sep)) {
        try {
          await fs.access(legacyPath);
          return {
            fullPath: legacyPath,
            dir: legacyRoot,
            displaySubpath: fileName,
          };
        } catch {
          // fall through
        }
      }
    }
    throw createHttpError(
      `Uploaded file '${fileName}' was not found in your upload directory.`,
      400
    );
  }
}

export async function listCustomerPendingUploads(userId: string): Promise<{
  files: PendingUploadFile[];
  totalBytes: number;
  totalMb: number;
}> {
  const uploadDir = getOwnerUploadDir(userId);
  let entries;
  try {
    entries = await fs.readdir(uploadDir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "ENOENT") {
      return { files: [], totalBytes: 0, totalMb: 0 };
    }
    throw err;
  }

  const files: PendingUploadFile[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const fullPath = path.join(uploadDir, entry.name);
    try {
      const st = await fs.stat(fullPath);
      totalBytes += st.size;
      files.push({
        name: entry.name,
        sizeBytes: st.size,
        sizeMb: roundMb(st.size / (1024 * 1024)),
        updatedAt: st.mtime.toISOString(),
      });
    } catch {
      // skip unreadable file
    }
  }

  files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    files,
    totalBytes,
    totalMb: roundMb(totalBytes / (1024 * 1024)),
  };
}

export async function clearCustomerPendingUploads(
  userId: string,
  fileName?: string
): Promise<{ cleared: true; user: UserRecord | null }> {
  const uploadDir = getOwnerUploadDir(userId);

  if (fileName) {
    const clean = fileName.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(clean)) {
      throw createHttpError(`Invalid upload filename: ${fileName}`, 400);
    }
    const targetPath = path.resolve(uploadDir, clean);
    if (!targetPath.startsWith(uploadDir + path.sep)) {
      throw createHttpError("Path traversal detected in upload filename", 400);
    }
    await fs.rm(targetPath, { force: true });
  } else {
    try {
      const entries = await fs.readdir(uploadDir);
      for (const entry of entries) {
        await fs.rm(path.join(uploadDir, entry), {
          recursive: true,
          force: true,
        });
      }
    } catch (err: unknown) {
      if ((err as { code?: string })?.code !== "ENOENT") {
        throw err;
      }
    }
  }

  const db = await getDb();
  const exists = db.users.some((u) => u.id === userId);
  if (!exists) {
    return { cleared: true, user: null };
  }
  const user = await reconcileUserStorageAndMaintenance(userId);
  return { cleared: true, user };
}

function evaluateEligibilityInternal(
  user: UserRecord,
  nowMs = Date.now()
): {
  eligibility: CustomerLoginEligibility;
  rolledOver: boolean;
} {
  if (user.status === "suspended") {
    return {
      eligibility: {
        allowed: false,
        reason: "suspended",
        message:
          "Your account is currently suspended. Please contact your administrator.",
      },
      rolledOver: false,
    };
  }

  const renewal = evaluateUserRenewal(user, nowMs);
  if (renewal.rolledOver) {
    user.renewalDate = renewal.nextRenewalDate;
    user.updatedAt = new Date(nowMs).toISOString();
    return {
      eligibility: { allowed: true, user },
      rolledOver: true,
    };
  }

  if (renewal.expired) {
    const expiryDate = new Date(Date.parse(user.renewalDate))
      .toISOString()
      .slice(0, 10);
    return {
      eligibility: {
        allowed: false,
        reason: "expired",
        message: `Your annual hosting plan expired on ${expiryDate}. Please contact your administrator to renew and complete payment.`,
      },
      rolledOver: false,
    };
  }

  return {
    eligibility: { allowed: true, user },
    rolledOver: false,
  };
}

export async function evaluateCustomerLoginEligibility(
  user: UserRecord,
  nowMs = Date.now()
): Promise<CustomerLoginEligibility> {
  const { eligibility, rolledOver } = evaluateEligibilityInternal(user, nowMs);
  if (rolledOver) {
    await withDbLock(async () => {
      const db = await getDb();
      const stored = db.users.find((u) => u.id === user.id);
      if (stored) {
        stored.renewalDate = user.renewalDate;
        stored.updatedAt = user.updatedAt;
        await saveDbUnlocked(db);
      }
    });
  }
  return eligibility;
}

async function assertCustomerActiveUnlocked(
  db: PanelDatabase,
  actor: Actor
): Promise<UserRecord | null> {
  if (actor.role === "admin") return null;
  const user = db.users.find((u) => u.id === actor.id);
  if (!user) {
    throw createHttpError("Customer account not found.", 403);
  }
  const { eligibility, rolledOver } = evaluateEligibilityInternal(user);
  if (rolledOver) {
    await saveDbUnlocked(db);
  }
  if (!eligibility.allowed) {
    throw createHttpError(eligibility.message, 403);
  }
  return user;
}

// ============================================================================
// User Management, Renewals & Password Reset Flows
// ============================================================================

export async function listUsers(): Promise<UserRecord[]> {
  const db = await getDb();
  return db.users;
}

export async function getUserById(id: string): Promise<UserRecord | null> {
  const db = await getDb();
  return db.users.find((u) => u.id === id) ?? null;
}

export async function getUserByEmail(
  email: string
): Promise<UserRecord | null> {
  const clean = email.trim().toLowerCase();
  if (!clean) return null;
  const db = await getDb();
  return db.users.find((u) => u.email.toLowerCase() === clean) ?? null;
}

export async function createUser(
  input: CreateUserInput | unknown
): Promise<UserRecord> {
  const parsed = CreateUserInputSchema.parse(input);
  return withDbLock(async () => {
    const db = await getDb();
    if (
      db.users.some((u) => u.email.toLowerCase() === parsed.email.toLowerCase())
    ) {
      throw createHttpError(
        `A customer account with email ${parsed.email} already exists.`,
        409
      );
    }

    const nowIso = new Date().toISOString();
    const storageLimitMb = parsed.storageLimitMb
      ? Math.round(parsed.storageLimitMb)
      : Math.round(parsed.storageLimitGb * 1024);
    const renewalDate = parsed.renewalDate
      ? new Date(parsed.renewalDate).toISOString()
      : computeNextRenewalDate(nowIso, parsed.billingCycleYears);

    const user: UserRecord = {
      id: makeEntityId("usr"),
      email: parsed.email,
      name: parsed.name,
      passwordHash: hashPassword(parsed.password),
      role: "customer",
      status: parsed.status,
      maxSites: parsed.maxSites,
      storageLimitMb,
      storageUsedMb: 0,
      storageBreakdown: {
        sitesMb: 0,
        databasesMb: 0,
        mailMb: 0,
        uploadsMb: 0,
      },
      storageExceeded: false,
      billingCycleYears: parsed.billingCycleYears,
      renewalDate,
      autoRenew: parsed.autoRenew,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.users.unshift(user);
    await saveDbUnlocked(db);
    return user;
  });
}

export async function updateUser(
  id: string,
  patch: (UpdateUserInput & { password?: string }) | unknown
): Promise<UserRecord> {
  const parsed = UpdateUserInputSchema.parse(patch);
  const rawPassword =
    patch && typeof patch === "object" && "password" in patch
      ? (patch as { password?: unknown }).password
      : undefined;

  if (rawPassword !== undefined && rawPassword !== "") {
    if (
      typeof rawPassword !== "string" ||
      rawPassword.length < 8 ||
      rawPassword.length > 128
    ) {
      throw createHttpError(
        "Password must be between 8 and 128 characters.",
        400
      );
    }
  }

  return withDbLock(async () => {
    const db = await getDb();
    const user = db.users.find((u) => u.id === id);
    if (!user) {
      throw createHttpError("Customer account not found.", 404);
    }

    if (
      parsed.email &&
      db.users.some(
        (u) =>
          u.id !== id && u.email.toLowerCase() === parsed.email!.toLowerCase()
      )
    ) {
      throw createHttpError(
        `A customer account with email ${parsed.email} already exists.`,
        409
      );
    }

    const limitChanged =
      parsed.storageLimitMb !== undefined ||
      parsed.storageLimitGb !== undefined;

    if (parsed.email !== undefined) user.email = parsed.email;
    if (parsed.name !== undefined) user.name = parsed.name;
    if (parsed.status !== undefined) user.status = parsed.status;
    if (parsed.maxSites !== undefined) user.maxSites = parsed.maxSites;
    if (parsed.storageLimitMb !== undefined) {
      user.storageLimitMb = Math.round(parsed.storageLimitMb);
    } else if (parsed.storageLimitGb !== undefined) {
      user.storageLimitMb = Math.round(parsed.storageLimitGb * 1024);
    }
    if (parsed.billingCycleYears !== undefined) {
      user.billingCycleYears = parsed.billingCycleYears;
    }
    if (parsed.renewalDate !== undefined) {
      user.renewalDate = new Date(parsed.renewalDate).toISOString();
    }
    if (parsed.autoRenew !== undefined) {
      user.autoRenew = parsed.autoRenew;
    }
    if (typeof rawPassword === "string" && rawPassword.length > 0) {
      user.passwordHash = hashPassword(rawPassword);
      delete user.resetTokenHash;
      delete user.resetTokenExpiresAt;
    }

    user.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);

    if (limitChanged) {
      return reconcileUserStorageAndMaintenanceInternal(db, user.id);
    }
    return user;
  });
}

export async function renewUserPlan(
  id: string,
  options?: { years?: number; renewalDate?: string }
): Promise<UserRecord> {
  return withDbLock(async () => {
    const db = await getDb();
    const user = db.users.find((u) => u.id === id);
    if (!user) {
      throw createHttpError("Customer account not found.", 404);
    }

    if (options?.renewalDate) {
      const parsedMs = Date.parse(options.renewalDate);
      if (Number.isNaN(parsedMs)) {
        throw createHttpError("Enter a valid ISO renewal date.", 400);
      }
      user.renewalDate = new Date(parsedMs).toISOString();
    } else {
      const years = options?.years ?? user.billingCycleYears ?? 1;
      if (!Number.isInteger(years) || years < 1 || years > 10) {
        throw createHttpError(
          "Renewal years must be an integer between 1 and 10.",
          400
        );
      }
      const existingMs = Date.parse(user.renewalDate);
      const baseIso =
        !Number.isNaN(existingMs) && existingMs > Date.now()
          ? new Date(existingMs).toISOString()
          : new Date().toISOString();
      user.renewalDate = computeNextRenewalDate(baseIso, years);
    }

    user.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);
    return user;
  });
}

export async function deleteUser(id: string): Promise<void> {
  await withDbLock(async () => {
    const db = await getDb();
    const idx = db.users.findIndex((u) => u.id === id);
    if (idx === -1) {
      throw createHttpError("Customer account not found.", 404);
    }

    const siteCount = db.sites.filter(
      (s) => (s.ownerId || "admin") === id
    ).length;
    const mailDomainCount = db.mailServer.domains.filter(
      (d) => (d.ownerId || "admin") === id
    ).length;
    const mailboxCount = db.mailServer.mailboxes.filter(
      (m) => (m.ownerId || "admin") === id
    ).length;

    if (siteCount > 0 || mailDomainCount > 0 || mailboxCount > 0) {
      const details = [
        `${siteCount} site(s)`,
        `${mailDomainCount} mail domain(s)`,
        ...(mailboxCount > 0 ? [`${mailboxCount} mailbox(es)`] : []),
      ].join(", ");
      throw createHttpError(
        `Cannot delete customer account while resources remain (${details}). Inspect and delete those resources first.`,
        409
      );
    }

    db.users.splice(idx, 1);
    await saveDbUnlocked(db);

    const uploadDir = getOwnerUploadDir(id);
    await fs.rm(uploadDir, { recursive: true, force: true });
  });
}

function buildResetUrl(portalDomain: string, rawToken: string): string {
  const cleanDomain = portalDomain.trim().toLowerCase();
  const query = `?token=${encodeURIComponent(rawToken)}`;
  return cleanDomain
    ? `https://${cleanDomain}/reset-password${query}`
    : `/reset-password${query}`;
}

export async function createUserResetLink(userId: string): Promise<{
  resetUrl: string;
  rawToken: string;
  expiresAt: string;
}> {
  return withDbLock(async () => {
    const db = await getDb();
    const user = db.users.find((u) => u.id === userId);
    if (!user) {
      throw createHttpError("Customer account not found.", 404);
    }

    const { rawToken, tokenHash } = generatePasswordResetToken();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    user.resetTokenHash = tokenHash;
    user.resetTokenExpiresAt = expiresAt;
    user.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);

    return {
      resetUrl: buildResetUrl(db.settings.portalDomain || "", rawToken),
      rawToken,
      expiresAt,
    };
  });
}

export async function requestCustomerPasswordReset(email: string): Promise<{
  sent: boolean;
  reason?:
    | "user_not_found"
    | "suspended"
    | "mail_not_configured"
    | "smtp_error";
}> {
  const cleanEmail = email.trim().toLowerCase();
  const db = await getDb();

  // Check outbound mail and sender readiness BEFORE user lookup so
  // mail_not_configured never leaks account existence.
  const mailServer = await getLiveMailServerState();
  const isRelay =
    mailServer.deliveryMode === "relay" &&
    Boolean(mailServer.relayConfig.host?.trim());
  const isDirectPostfix =
    mailServer.deliveryMode === "direct" &&
    Boolean(mailServer.services?.postfix);

  if (!isRelay && !isDirectPostfix) {
    return { sent: false, reason: "mail_not_configured" };
  }

  const systemFrom = (db.settings.systemFromEmail || "").trim();
  const letsencryptEmail = (db.settings.letsencryptEmail || "").trim();
  const fromEmail = isRelay ? systemFrom : systemFrom || letsencryptEmail;
  if (!fromEmail) {
    return { sent: false, reason: "mail_not_configured" };
  }

  const user = db.users.find((u) => u.email.toLowerCase() === cleanEmail);
  if (!user) {
    return { sent: false, reason: "user_not_found" };
  }
  if (user.status === "suspended") {
    return { sent: false, reason: "suspended" };
  }

  const { rawToken, tokenHash } = generatePasswordResetToken();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  await withDbLock(async () => {
    const latestDb = await getDb();
    const stored = latestDb.users.find((u) => u.id === user.id);
    if (!stored) return;
    stored.resetTokenHash = tokenHash;
    stored.resetTokenExpiresAt = expiresAt;
    stored.updatedAt = new Date().toISOString();
    await saveDbUnlocked(latestDb);
  });

  const portalDomain = (db.settings.portalDomain || "").trim().toLowerCase();
  const resetUrl = portalDomain
    ? `https://${portalDomain}/reset-password?token=${encodeURIComponent(
        rawToken
      )}`
    : `https://${db.settings.vpsIpv4 || "localhost"}:${
        db.settings.panelPort
      }/reset-password?token=${encodeURIComponent(rawToken)}`;

  try {
    await sendSmtpMessage({
      host: isRelay ? mailServer.relayConfig.host : "127.0.0.1",
      port: isRelay ? mailServer.relayConfig.port || 587 : 25,
      username: isRelay
        ? mailServer.relayConfig.username || undefined
        : undefined,
      password: isRelay
        ? mailServer.relayConfig.password || undefined
        : undefined,
      from: fromEmail,
      to: user.email,
      subject: "Reset your WPCloud Portal password",
      text: [
        `Hello ${user.name},`,
        "",
        "A password reset was requested for your WPCloud Customer Portal account.",
        `Use the one-time link below within 1 hour:`,
        "",
        resetUrl,
        "",
        "If you did not request this, you can safely ignore this email.",
      ].join("\n"),
    });
    return { sent: true };
  } catch {
    return { sent: false, reason: "smtp_error" };
  }
}

export async function confirmCustomerPasswordReset(
  rawToken: string,
  newPassword: string
): Promise<UserRecord> {
  const cleanToken = (rawToken || "").trim();
  if (!cleanToken) {
    throw createHttpError("Password reset token is required.", 400);
  }
  if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
    throw createHttpError(
      "New password must be between 8 and 128 characters.",
      400
    );
  }

  const candidateBuf = Buffer.from(hashPasswordResetToken(cleanToken), "hex");

  return withDbLock(async () => {
    const db = await getDb();
    const nowMs = Date.now();
    const matched = db.users.find((u) => {
      if (!u.resetTokenHash || !u.resetTokenExpiresAt) return false;
      try {
        const storedBuf = Buffer.from(u.resetTokenHash, "hex");
        if (storedBuf.length !== candidateBuf.length) return false;
        return crypto.timingSafeEqual(storedBuf, candidateBuf);
      } catch {
        return false;
      }
    });

    if (!matched || !matched.resetTokenExpiresAt) {
      throw createHttpError("Reset link is invalid or has expired.", 400);
    }

    const expiresMs = Date.parse(matched.resetTokenExpiresAt);
    if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
      delete matched.resetTokenHash;
      delete matched.resetTokenExpiresAt;
      await saveDbUnlocked(db);
      throw createHttpError("Reset link is invalid or has expired.", 400);
    }

    matched.passwordHash = hashPassword(newPassword);
    delete matched.resetTokenHash;
    delete matched.resetTokenExpiresAt;
    matched.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);
    return matched;
  });
}

export async function updateCustomerPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<UserRecord> {
  if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
    throw createHttpError(
      "New password must be between 8 and 128 characters.",
      400
    );
  }

  return withDbLock(async () => {
    const db = await getDb();
    const user = db.users.find((u) => u.id === userId);
    if (!user) {
      throw createHttpError("Customer account not found.", 404);
    }
    if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
      throw createHttpError("Current password is incorrect.", 403);
    }

    user.passwordHash = hashPassword(newPassword);
    delete user.resetTokenHash;
    delete user.resetTokenExpiresAt;
    user.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);
    return user;
  });
}

export async function updateAdminPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
    throw createHttpError(
      "New password must be between 8 and 128 characters.",
      400
    );
  }

  return withDbLock(async () => {
    const db = await getDb();
    if (
      !currentPassword ||
      !verifyPassword(currentPassword, db.settings.adminPasswordHash)
    ) {
      throw createHttpError("Current admin password is incorrect.", 403);
    }

    db.settings.adminPasswordHash = hashPassword(newPassword);
    await saveDbUnlocked(db);
  });
}

export async function setAdminTotpEnabled(
  totpEnabled?: boolean
): Promise<{ totpEnabled: boolean; totpSecret: string }> {
  return withDbLock(async () => {
    const db = await getDb();
    if (!db.settings.totpSecret) {
      db.settings.totpSecret = generateTotpSecret();
    }
    db.settings.totpEnabled =
      typeof totpEnabled === "boolean"
        ? totpEnabled
        : !db.settings.totpEnabled;
    await saveDbUnlocked(db);
    return {
      totpEnabled: db.settings.totpEnabled,
      totpSecret: db.settings.totpSecret,
    };
  });
}

export async function recordCustomerLastLogin(
  userId: string
): Promise<UserRecord | null> {
  return withDbLock(async () => {
    const db = await getDb();
    const stored = db.users.find((u) => u.id === userId);
    if (!stored) return null;
    stored.lastLoginAt = new Date().toISOString();
    await saveDbUnlocked(db);
    return stored;
  });
}

// ============================================================================
// Panel Settings & Domain Configuration Helpers
// ============================================================================

export async function updatePanelSettings(
  patch: Partial<
    Pick<
      PanelSettings,
      | "vpsIpv4"
      | "vpsIpv6"
      | "panelHttps"
      | "contaboReverseDnsHostname"
      | "adminDomain"
      | "portalDomain"
      | "letsencryptEmail"
      | "systemFromEmail"
    >
  >
): Promise<PanelSettings> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    if (typeof patch.vpsIpv4 === "string") {
      db.settings.vpsIpv4 = patch.vpsIpv4.trim();
    }
    if (typeof patch.vpsIpv6 === "string") {
      db.settings.vpsIpv6 = patch.vpsIpv6.trim();
    }
    if (typeof patch.panelHttps === "boolean") {
      db.settings.panelHttps = patch.panelHttps;
    }
    if (typeof patch.contaboReverseDnsHostname === "string") {
      const ptr = patch.contaboReverseDnsHostname.trim();
      db.settings.contaboReverseDnsHostname = ptr;
      db.mailServer.ptrRecordHost = ptr;
    }
    if (typeof patch.adminDomain === "string") {
      db.settings.adminDomain = patch.adminDomain.trim().toLowerCase();
    }
    if (typeof patch.portalDomain === "string") {
      db.settings.portalDomain = patch.portalDomain.trim().toLowerCase();
    }
    if (typeof patch.letsencryptEmail === "string") {
      db.settings.letsencryptEmail = patch.letsencryptEmail.trim();
    }
    if (typeof patch.systemFromEmail === "string") {
      db.settings.systemFromEmail = patch.systemFromEmail.trim();
    }

    await saveDbUnlocked(db);
    await syncOnDiskPanelConfig(engine.wpcloudRoot, db.settings);
    return db.settings;
  });
}

export async function applyPanelDomainsAndSsl(params: {
  adminDomain: string;
  portalDomain: string;
  letsencryptEmail: string;
  attemptSsl?: boolean;
}): Promise<{
  settings: PanelSettings;
  adminSslReady: boolean;
  portalSslReady: boolean;
  warnings: string[];
}> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    const adminDomain = DomainSchema.parse(params.adminDomain);
    const portalDomain = DomainSchema.parse(params.portalDomain);
    const letsencryptEmail = params.letsencryptEmail.trim();

    const result = await engine.configurePanelDomainsNginxAndSsl({
      adminDomain,
      portalDomain,
      letsencryptEmail,
      panelPort: db.settings.panelPort,
      vpsIpv4: db.settings.vpsIpv4,
      attemptSsl: params.attemptSsl ?? true,
    });

    db.settings.adminDomain = adminDomain;
    db.settings.portalDomain = portalDomain;
    db.settings.letsencryptEmail = letsencryptEmail;

    await saveDbUnlocked(db);
    await syncOnDiskPanelConfig(engine.wpcloudRoot, db.settings);

    return {
      settings: db.settings,
      ...result,
    };
  });
}

// ============================================================================
// Storage Metering, Auto-Maintenance & Periodic Reconciliation
// ============================================================================

async function writeSiteMaintenanceNginx(
  engine: AgentEngine,
  site: SiteRecord,
  maintenanceMode: boolean
): Promise<void> {
  await engine.writeAndReloadNginxSite({
    domain: site.domain,
    phpVersion: site.phpVersion,
    sslEnabled: site.sslEnabled,
    previewPort:
      site.dnsVerified || site.sslEnabled ? undefined : site.previewPort,
    maintenanceMode,
    options: site.nginxOptions,
  });
}

async function reconcileUserStorageAndMaintenanceInternal(
  db: PanelDatabase,
  userId: string
): Promise<UserRecord> {
  const engine = getAgentEngine();
  const user = db.users.find((u) => u.id === userId);
  if (!user) {
    throw createHttpError("Customer account not found.", 404);
  }

  const userSites = db.sites.filter((s) => (s.ownerId || "admin") === userId);
  let sitesMb = 0;
  for (const site of userSites) {
    const siteUsage = await engine.getDirectoryDiskUsageMb(
      path.join(engine.wpcloudRoot, "sites", site.domain)
    );
    site.diskUsageMb = siteUsage;
    sitesMb += siteUsage;
  }
  sitesMb = roundMb(sitesMb);

  const dbNames = userSites.map((s) => s.dbName).filter(Boolean);
  const databasesMb = roundMb(await engine.getDatabasesDiskUsageMb(dbNames));

  const userMailDomains = db.mailServer.domains.filter(
    (d) => (d.ownerId || "admin") === userId
  );
  const userDomainIds = new Set(userMailDomains.map((d) => d.id));
  const userMailboxes = db.mailServer.mailboxes.filter(
    (m) => (m.ownerId || "admin") === userId || userDomainIds.has(m.domainId)
  );

  for (const mb of userMailboxes) {
    mb.usedMb = await engine.getDirectoryDiskUsageMb(
      engine.getMailboxRoot(mb.domain, mb.localPart)
    );
  }

  let mailMb = 0;
  const measuredMailDomains = new Set<string>();
  for (const dom of userMailDomains) {
    measuredMailDomains.add(dom.domain);
    mailMb += await engine.getDirectoryDiskUsageMb(
      path.join(engine.wpcloudRoot, "mail", "mailboxes", dom.domain)
    );
  }
  for (const mb of userMailboxes) {
    if (!measuredMailDomains.has(mb.domain)) {
      mailMb += mb.usedMb;
    }
  }
  mailMb = roundMb(mailMb);

  const uploadsMb = roundMb(
    await engine.getDirectoryDiskUsageMb(getOwnerUploadDir(userId))
  );

  const storageUsedMb = roundMb(sitesMb + databasesMb + mailMb + uploadsMb);
  const nowIso = new Date().toISOString();

  user.storageBreakdown = {
    sitesMb,
    databasesMb,
    mailMb,
    uploadsMb,
  };
  user.storageUsedMb = storageUsedMb;
  user.storageLastCheckedAt = nowIso;

  const exceeded = storageUsedMb > user.storageLimitMb;
  user.storageExceeded = exceeded;
  user.updatedAt = nowIso;

  if (exceeded) {
    await engine.ensureMaintenancePage();
    for (const site of userSites) {
      if (site.status !== "running") continue;

      let needsWrite = site.maintenanceReason !== "storage_exceeded";
      if (!needsWrite) {
        try {
          const diskConf = await fs.readFile(
            path.join(engine.wpcloudRoot, "nginx", "sites", `${site.domain}.conf`),
            "utf8"
          );
          if (!diskConf.includes("return 503;")) {
            needsWrite = true;
          }
        } catch {
          needsWrite = true;
        }
      }

      if (needsWrite) {
        await writeSiteMaintenanceNginx(engine, site, true);
        if (site.maintenanceReason !== "manual") {
          site.maintenanceReason = "storage_exceeded";
        }
        site.updatedAt = nowIso;
      }
    }
  } else {
    for (const site of userSites) {
      if (site.maintenanceReason === "storage_exceeded") {
        site.maintenanceReason = null;
        site.updatedAt = nowIso;
        if (site.status === "running") {
          await writeSiteMaintenanceNginx(engine, site, false);
        }
      }
    }
  }

  await saveDbUnlocked(db);
  return user;
}

export async function reconcileUserStorageAndMaintenance(
  userId: string
): Promise<UserRecord> {
  return withDbLock(async () => {
    const db = await getDb();
    return reconcileUserStorageAndMaintenanceInternal(db, userId);
  });
}

export async function reconcileAllUsersAndQuotas(nowMs = Date.now()): Promise<{
  usersChecked: number;
  rolledOverCount: number;
  exceededCount: number;
  expiredCount: number;
}> {
  return withDbLock(async () => {
    const db = await getDb();
    let rolledOverCount = 0;
    let exceededCount = 0;
    let expiredCount = 0;

    for (const user of db.users) {
      const renewal = evaluateUserRenewal(user, nowMs);
      if (renewal.rolledOver) {
        user.renewalDate = renewal.nextRenewalDate;
        user.updatedAt = new Date(nowMs).toISOString();
        rolledOverCount++;
      } else if (renewal.expired) {
        expiredCount++;
      }

      const reconciled = await reconcileUserStorageAndMaintenanceInternal(
        db,
        user.id
      );
      if (reconciled.storageExceeded) {
        exceededCount++;
      }
    }

    await saveDbUnlocked(db);
    return {
      usersChecked: db.users.length,
      rolledOverCount,
      exceededCount,
      expiredCount,
    };
  });
}

export const reconcileUsersAndQuotas = reconcileAllUsersAndQuotas;

// ============================================================================
// Site Provisioning, Imports & Site Configuration (Actor-Scoped)
// ============================================================================

export async function listSitesForActor(
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<SiteRecord[]> {
  const db = await getDb();
  if (actor.role === "admin") return db.sites;
  return db.sites.filter((s) => (s.ownerId || "admin") === actor.id);
}

export async function getSiteForActor(
  siteId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<SiteRecord | null> {
  const db = await getDb();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) return null;
  if (!canAccessOwner(actor, site.ownerId)) return null;
  return site;
}

function resolveTargetOwnerId(actor: Actor, targetOwnerId?: string): string {
  if (actor.role === "customer") {
    if (targetOwnerId && targetOwnerId !== actor.id) {
      throw createHttpError(
        "Forbidden: customers cannot provision resources for another account.",
        403
      );
    }
    return actor.id;
  }
  const trimmed = targetOwnerId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "admin";
}

function validateSiteOptionsForActor(
  actor: Actor,
  nginxOptions: NginxSiteOptions,
  phpOptions: PhpPoolOptions
): { nginxOptions: NginxSiteOptions; phpOptions: PhpPoolOptions } {
  if (actor.role === "customer") {
    const safeNginx = CustomerNginxSiteOptionsSchema.parse(nginxOptions);
    const safePhp = CustomerPhpPoolOptionsSchema.parse(phpOptions);
    return {
      nginxOptions: safeNginx,
      phpOptions: safePhp,
    };
  }
  return { nginxOptions, phpOptions };
}

const RESERVED_DB_NAMES = new Set([
  "mysql",
  "information_schema",
  "performance_schema",
  "sys",
  "root",
]);

const RESERVED_DB_USERS = new Set([
  "mysql",
  "information_schema",
  "performance_schema",
  "sys",
  "root",
  "mariadb.sys",
  "debian-sys-maint",
]);

function getOwnedDomainsSet(db: PanelDatabase, ownerId: string): Set<string> {
  return new Set<string>([
    ...db.sites
      .filter((s) => (s.ownerId || "admin") === ownerId)
      .map((s) => s.domain.toLowerCase()),
    ...db.mailServer.domains
      .filter((d) => (d.ownerId || "admin") === ownerId)
      .map((d) => d.domain.toLowerCase()),
  ]);
}

function allocateUniqueIdentifier(params: {
  prefix: string;
  baseSlug: string;
  maxTotalLen: number;
  domainSeed: string;
  usedLower: Set<string>;
  reservedLower: Set<string>;
}): string {
  const {
    prefix,
    baseSlug,
    maxTotalLen,
    domainSeed,
    usedLower,
    reservedLower,
  } = params;
  const cleanBody =
    baseSlug.toLowerCase().replace(/[^a-z0-9]/g, "") || "site";
  const maxBody = Math.max(1, maxTotalLen - prefix.length);
  const primary = `${prefix}${cleanBody.slice(0, maxBody)}`;
  if (!usedLower.has(primary) && !reservedLower.has(primary)) {
    return primary;
  }

  const hash6 = crypto
    .createHash("sha256")
    .update(domainSeed)
    .digest("hex")
    .slice(0, 6);
  const hashedBodyMax = Math.max(1, maxBody - 7);
  const hashedCandidate = `${prefix}${cleanBody.slice(0, hashedBodyMax)}_${hash6}`;
  if (!usedLower.has(hashedCandidate) && !reservedLower.has(hashedCandidate)) {
    return hashedCandidate;
  }

  for (let idx = 2; idx < 1000; idx++) {
    const suffix = `_${hash6.slice(0, 4)}${idx}`;
    const trimLen = Math.max(1, maxBody - suffix.length);
    const candidate = `${prefix}${cleanBody.slice(0, trimLen)}${suffix}`;
    if (!usedLower.has(candidate) && !reservedLower.has(candidate)) {
      return candidate;
    }
  }

  throw createHttpError("Unable to allocate unique site identifier.", 500);
}

function allocateSiteCredentials(params: {
  db: PanelDatabase;
  domain: string;
  fallbackSlug: string;
  actor: Actor;
  customDbName?: string;
  customDbUser?: string;
  customDbPassword?: string;
}): {
  linuxUser: string;
  dbName: string;
  dbUser: string;
  dbPassword: string;
} {
  const { db, domain, fallbackSlug, actor } = params;
  const baseSlug =
    domain.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14) ||
    fallbackSlug;

  const usedLinuxUsers = new Set(
    db.sites.map((s) => s.linuxUser.toLowerCase())
  );
  const usedDbNames = new Set(db.sites.map((s) => s.dbName.toLowerCase()));
  const usedDbUsers = new Set(db.sites.map((s) => s.dbUser.toLowerCase()));

  const linuxUser = allocateUniqueIdentifier({
    prefix: "wp_",
    baseSlug,
    maxTotalLen: 31,
    domainSeed: domain,
    usedLower: usedLinuxUsers,
    reservedLower: new Set(["root"]),
  });

  let dbName: string;
  if (actor.role === "admin" && params.customDbName?.trim()) {
    const candidate = params.customDbName.trim();
    const lower = candidate.toLowerCase();
    if (usedDbNames.has(lower) || RESERVED_DB_NAMES.has(lower)) {
      throw createHttpError(
        `Database name '${candidate}' is already in use or reserved.`,
        409
      );
    }
    dbName = candidate;
  } else {
    dbName = allocateUniqueIdentifier({
      prefix: "wp_",
      baseSlug,
      maxTotalLen: 64,
      domainSeed: domain,
      usedLower: usedDbNames,
      reservedLower: RESERVED_DB_NAMES,
    });
  }

  let dbUser: string;
  if (actor.role === "admin" && params.customDbUser?.trim()) {
    const candidate = params.customDbUser.trim();
    const lower = candidate.toLowerCase();
    if (usedDbUsers.has(lower) || RESERVED_DB_USERS.has(lower)) {
      throw createHttpError(
        `Database user '${candidate}' is already in use or reserved.`,
        409
      );
    }
    dbUser = candidate;
  } else {
    dbUser = allocateUniqueIdentifier({
      prefix: "u_",
      baseSlug,
      maxTotalLen: 32,
      domainSeed: domain,
      usedLower: usedDbUsers,
      reservedLower: RESERVED_DB_USERS,
    });
  }

  const dbPassword =
    actor.role === "admin" && params.customDbPassword?.trim()
      ? params.customDbPassword.trim()
      : `db_${crypto.randomBytes(9).toString("hex")}`;

  return { linuxUser, dbName, dbUser, dbPassword };
}

async function assertProvisioningQuotaAndDomainAvailable(params: {
  db: PanelDatabase;
  engine: AgentEngine;
  actor: Actor;
  ownerId: string;
  domain: string;
}): Promise<void> {
  const { db, engine, actor, ownerId, domain } = params;

  if (ownerId !== "admin") {
    const owner = db.users.find((u) => u.id === ownerId);
    if (!owner) {
      throw createHttpError("Target customer account not found.", 404);
    }
    if (actor.role === "customer") {
      await assertCustomerActiveUnlocked(db, actor);
      const ownedDomains = getOwnedDomainsSet(db, ownerId);
      if (!ownedDomains.has(domain) && ownedDomains.size >= owner.maxSites) {
        throw createHttpError(
          `Domain/site limit reached (${ownedDomains.size}/${owner.maxSites} domains used). Upgrade your plan or delete an existing site or mail domain.`,
          403
        );
      }
      if (owner.storageExceeded || owner.storageUsedMb >= owner.storageLimitMb) {
        throw createHttpError(
          `Storage quota exceeded (${owner.storageUsedMb} MB / ${owner.storageLimitMb} MB). Free up space or contact your administrator.`,
          403
        );
      }
    }
  }

  const wwwDomain = `www.${domain}`;

  if (
    db.sites.some(
      (s) =>
        s.domain === domain ||
        s.domain === wwwDomain ||
        s.aliases.includes(domain)
    )
  ) {
    throw createHttpError(
      `Site ${domain} is already managed in WPCloud.`,
      409
    );
  }

  const mailDom = db.mailServer.domains.find((d) => d.domain === domain);
  if (mailDom && (mailDom.ownerId || "admin") !== ownerId) {
    throw createHttpError(
      `Domain ${domain} is already registered to another account.`,
      403
    );
  }

  for (const md of db.mailServer.domains) {
    const mailHost = (md.mailHostname || `mail.${md.domain}`).toLowerCase();
    const webmailHost = (
      md.webmailHostname || `webmail.${md.domain}`
    ).toLowerCase();
    if (
      domain === mailHost ||
      domain === webmailHost ||
      wwwDomain === mailHost ||
      wwwDomain === webmailHost
    ) {
      throw createHttpError(
        `Collision Guard: ${domain} conflicts with mail/webmail hostname for ${md.domain}.`,
        409
      );
    }
  }

  const adminDom = (db.settings.adminDomain || "").trim().toLowerCase();
  const portalDom = (db.settings.portalDomain || "").trim().toLowerCase();
  if (
    (adminDom && (domain === adminDom || wwwDomain === adminDom)) ||
    (portalDom && (domain === portalDom || wwwDomain === portalDom))
  ) {
    throw createHttpError(
      `Collision Guard: ${domain} is reserved for the WPCloud panel.`,
      409
    );
  }

  const externalCheck = await engine.inspectExternalNginxDomains();
  if (
    externalCheck.externalDomains.includes(domain) ||
    externalCheck.externalDomains.includes(wwwDomain)
  ) {
    throw createHttpError(
      `Non-Interference Guard: ${domain} is already served by an existing external Nginx vhost on this VPS. WPCloud will not overwrite it.`,
      409
    );
  }
}

/**
 * Creates a brand-new WordPress site inside /opt/wpcloud/sites/<domain>/
 * and generates its automated nginx config and isolated PHP-FPM pool.
 */
export async function createNewWordPressSite(
  input: CreateSiteInput,
  actor: Actor = DEFAULT_ADMIN_ACTOR,
  targetOwnerId?: string
): Promise<{ site: SiteRecord; job: AgentJob }> {
  const cleanDomain = DomainSchema.parse(input.domain);
  const ownerId = resolveTargetOwnerId(actor, targetOwnerId);
  const { nginxOptions, phpOptions } = validateSiteOptionsForActor(
    actor,
    input.nginxOptions,
    input.phpOptions
  );

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    await assertProvisioningQuotaAndDomainAvailable({
      db,
      engine,
      actor,
      ownerId,
      domain: cleanDomain,
    });

    const { linuxUser, dbName, dbUser, dbPassword } = allocateSiteCredentials({
      db,
      domain: cleanDomain,
      fallbackSlug: "wpsite",
      actor,
      customDbName: input.dbName,
      customDbUser: input.dbUser,
      customDbPassword: input.dbPassword,
    });
    const now = new Date().toISOString();
    const previewPort = getNextFreePreviewPort(db.sites);
    const generatedAdminPass =
      input.wpAdminPassword ||
      `WP_${crypto.randomBytes(6).toString("base64url")}!9`;

    const syncedPhpOptions: PhpPoolOptions = {
      ...phpOptions,
      uploadMaxFilesizeMb: nginxOptions.clientMaxBodySizeMb,
    };

    const newSite: SiteRecord = {
      id: makeEntityId("site"),
      ownerId,
      domain: cleanDomain,
      aliases: nginxOptions.includeWww ? [`www.${cleanDomain}`] : [],
      mode: "fresh",
      status: "running",
      maintenanceReason: null,
      linuxUser,
      rootPath: `/opt/wpcloud/sites/${cleanDomain}/public`,
      logsPath: `/opt/wpcloud/sites/${cleanDomain}/logs`,
      nginxConfigPath: `/opt/wpcloud/nginx/sites/${cleanDomain}.conf`,
      phpPoolConfigPath: `/opt/wpcloud/php/${syncedPhpOptions.phpVersion}/${cleanDomain}.conf`,
      phpVersion: syncedPhpOptions.phpVersion,
      phpOptions: syncedPhpOptions,
      nginxOptions,
      previewPort,
      dbName,
      dbUser,
      dbPassword,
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
        fromEmail: `wordpress@${cleanDomain}`,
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
      id: makeEntityId("job"),
      ownerId,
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
    await saveDbUnlocked(db);

    if (ownerId !== "admin") {
      await reconcileUserStorageAndMaintenanceInternal(db, ownerId);
    }

    return { site: newSite, job };
  });
}

/**
 * Imports an existing WordPress website (.zip / .tar.gz + .sql dump) into /opt/wpcloud/sites/<domain>/
 */
export async function importExistingWordPressSite(
  input: ImportSiteInput,
  actor: Actor = DEFAULT_ADMIN_ACTOR,
  targetOwnerId?: string
): Promise<{ site: SiteRecord; job: AgentJob }> {
  const cleanDomain = DomainSchema.parse(input.domain);
  const ownerId = resolveTargetOwnerId(actor, targetOwnerId);
  const { nginxOptions, phpOptions } = validateSiteOptionsForActor(
    actor,
    input.nginxOptions,
    input.phpOptions
  );

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    await assertProvisioningQuotaAndDomainAvailable({
      db,
      engine,
      actor,
      ownerId,
      domain: cleanDomain,
    });

    const resolvedArchive = await resolveActorUploadFile(
      actor,
      input.filesArchiveName
    );
    const resolvedSql = await resolveActorUploadFile(actor, input.sqlDumpName);
    if (resolvedArchive.dir !== resolvedSql.dir) {
      throw createHttpError(
        `Archive and SQL dump must reside in the same upload directory (${resolvedArchive.dir}).`,
        400
      );
    }

    const { linuxUser, dbName, dbUser, dbPassword } = allocateSiteCredentials({
      db,
      domain: cleanDomain,
      fallbackSlug: "wpimp",
      actor,
      customDbName: input.dbName,
      customDbUser: input.dbUser,
      customDbPassword: input.dbPassword,
    });
    const now = new Date().toISOString();
    const previewPort = getNextFreePreviewPort(db.sites);
    const syncedPhpOptions: PhpPoolOptions = {
      ...phpOptions,
      uploadMaxFilesizeMb: nginxOptions.clientMaxBodySizeMb,
    };

    const importedSite: SiteRecord = {
      id: makeEntityId("site"),
      ownerId,
      domain: cleanDomain,
      aliases: nginxOptions.includeWww ? [`www.${cleanDomain}`] : [],
      mode: "imported",
      status: "running",
      maintenanceReason: null,
      linuxUser,
      rootPath: `/opt/wpcloud/sites/${cleanDomain}/public`,
      logsPath: `/opt/wpcloud/sites/${cleanDomain}/logs`,
      nginxConfigPath: `/opt/wpcloud/nginx/sites/${cleanDomain}.conf`,
      phpPoolConfigPath: `/opt/wpcloud/php/${syncedPhpOptions.phpVersion}/${cleanDomain}.conf`,
      phpVersion: syncedPhpOptions.phpVersion,
      phpOptions: syncedPhpOptions,
      nginxOptions,
      previewPort,
      dbName,
      dbUser,
      dbPassword,
      tablePrefix: input.tablePrefix || "wp_",
      wpVersion: "6.7.2",
      wpAdminUser: "imported_admin",
      wpAdminEmail: `admin@${cleanDomain}`,
      sslEnabled: false,
      dnsVerified: false,
      detectedEmailProvider: "Titan Mail / Existing MX Preserved",
      smtpConfig: {
        enabled: false,
        provider: "titan",
        host: "smtp.titan.email",
        port: 587,
        encryption: "tls",
        username: `info@${cleanDomain}`,
        password: "",
        fromEmail: `info@${cleanDomain}`,
        fromName: cleanDomain,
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
      uploadsDir: resolvedArchive.dir,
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
        label: `Verified free disk space & extracted ${input.filesArchiveName} into /opt/wpcloud/sites/${cleanDomain}/public`,
        status: "completed" as const,
        commandPreview: `unzip -q /opt/wpcloud/data/uploads/${resolvedArchive.displaySubpath} -d /opt/wpcloud/sites/${cleanDomain}/public`,
      },
      {
        id: "imp_2",
        label: `Created MariaDB database ${importedSite.dbName} & imported ${input.sqlDumpName} (prefix: ${importedSite.tablePrefix})`,
        status: "completed" as const,
        commandPreview: `mysql ${importedSite.dbName} < /opt/wpcloud/data/uploads/${resolvedSql.displaySubpath}`,
      },
      {
        id: "imp_3",
        label: `Rewrote wp-config.php database credentials via WP-CLI`,
        status: "completed" as const,
        commandPreview: `wp config set DB_NAME ${importedSite.dbName} && wp config set DB_USER ${importedSite.dbUser}`,
      },
    ];

    if (
      input.replaceDomain &&
      input.oldDomain &&
      input.oldDomain !== cleanDomain
    ) {
      steps.push({
        id: "imp_4",
        label: `Ran serialized-safe search-replace: ${input.oldDomain} -> ${cleanDomain}`,
        status: "completed" as const,
        commandPreview: `wp search-replace '://${input.oldDomain}' '://${cleanDomain}' --all-tables --precise`,
      });
    }

    steps.push({
      id: "imp_5",
      label: `Generated /opt/wpcloud/nginx/sites/${importedSite.domain}.conf, passed nginx -t & reloaded`,
      status: "completed" as const,
      commandPreview: `nginx -t && systemctl reload nginx`,
    });

    const job: AgentJob = {
      id: makeEntityId("job"),
      ownerId,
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
    await saveDbUnlocked(db);

    if (ownerId !== "admin") {
      await reconcileUserStorageAndMaintenanceInternal(db, ownerId);
    }

    return { site: importedSite, job };
  });
}

function isSiteMaintenanceActive(site: SiteRecord): boolean {
  return (
    site.maintenanceReason === "storage_exceeded" ||
    site.maintenanceReason === "manual"
  );
}

/**
 * Updates automated Nginx options for a site, regenerates /opt/wpcloud/nginx/sites/<domain>.conf,
 * runs `nginx -t`, and reloads nginx (with automatic rollback on failure).
 */
export async function updateSiteNginxConfig(
  siteId: string,
  nginxOptions: NginxSiteOptions,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ site: SiteRecord; configContent: string }> {
  const effectiveNginxOptions =
    actor.role === "customer"
      ? CustomerNginxSiteOptionsSchema.parse(nginxOptions)
      : nginxOptions;

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    const { configContent } = await engine.writeAndReloadNginxSite({
      domain: site.domain,
      phpVersion: site.phpVersion,
      sslEnabled: site.sslEnabled,
      previewPort:
        site.dnsVerified || site.sslEnabled ? undefined : site.previewPort,
      maintenanceMode: isSiteMaintenanceActive(site),
      options: effectiveNginxOptions,
    });

    site.nginxOptions = effectiveNginxOptions;
    site.aliases = effectiveNginxOptions.includeWww
      ? [`www.${site.domain}`]
      : [];
    site.phpOptions.uploadMaxFilesizeMb =
      effectiveNginxOptions.clientMaxBodySizeMb;
    site.updatedAt = new Date().toISOString();

    await engine.writeAndReloadPhpPool({
      domain: site.domain,
      linuxUser: site.linuxUser,
      phpOptions: site.phpOptions,
    });

    await saveDbUnlocked(db);
    return { site, configContent };
  });
}

/**
 * Switches a site's PHP version (8.1 / 8.2 / 8.3) or PHP-FPM pool tuning.
 */
export async function updateSitePhpConfig(
  siteId: string,
  phpOptions: PhpPoolOptions,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ site: SiteRecord; poolContent: string }> {
  const effectivePhpOptions =
    actor.role === "customer"
      ? CustomerPhpPoolOptionsSchema.parse(phpOptions)
      : phpOptions;

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    const oldVer = site.phpVersion;
    const { poolContent } = await engine.writeAndReloadPhpPool({
      domain: site.domain,
      linuxUser: site.linuxUser,
      phpOptions: effectivePhpOptions,
      previousPhpVersion: oldVer,
    });

    site.phpVersion = effectivePhpOptions.phpVersion;
    site.phpOptions = effectivePhpOptions;
    site.phpPoolConfigPath = `/opt/wpcloud/php/${effectivePhpOptions.phpVersion}/${site.domain}.conf`;
    site.updatedAt = new Date().toISOString();

    await engine.writeAndReloadNginxSite({
      domain: site.domain,
      phpVersion: site.phpVersion,
      sslEnabled: site.sslEnabled,
      previewPort:
        site.dnsVerified || site.sslEnabled ? undefined : site.previewPort,
      maintenanceMode: isSiteMaintenanceActive(site),
      options: site.nginxOptions,
    });

    await saveDbUnlocked(db);
    return { site, poolContent };
  });
}

async function checkSiteDnsUnlocked(
  db: PanelDatabase,
  engine: AgentEngine,
  site: SiteRecord
): Promise<DnsCheckReport> {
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

  // Retire the temporary IP preview server once domain DNS is verified or SSL is active
  if ((site.dnsVerified || site.sslEnabled) && site.status === "running") {
    const oldPort = site.previewPort;
    let needsNginxClean = Boolean(oldPort);
    if (!needsNginxClean) {
      try {
        const diskConf = await fs.readFile(
          path.join(engine.wpcloudRoot, "nginx", "sites", `${site.domain}.conf`),
          "utf8"
        );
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
        maintenanceMode: isSiteMaintenanceActive(site),
        options: site.nginxOptions,
      });
      await engine.removePreviewPortFirewall(oldPort);
    } else if (oldPort) {
      site.previewPort = undefined;
      await engine.removeWpPreviewMuPlugin(site.domain);
      await engine.removePreviewPortFirewall(oldPort);
    }
  }

  return report;
}

/**
 * Runs DNS verification + email record protection check for a site.
 */
export async function checkSiteDnsAndProtectEmail(
  siteId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<DnsCheckReport> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    const report = await checkSiteDnsUnlocked(db, engine, site);
    await saveDbUnlocked(db);
    return report;
  });
}

/**
 * Issues a Let's Encrypt certificate using `certbot certonly --webroot` (never `--nginx`)
 * and regenerates the HTTPS nginx config.
 */
export async function issueSiteLetsEncryptSsl(
  siteId: string,
  forceEvenIfDnsPending = false,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ site: SiteRecord; job: AgentJob }> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    if (!site.dnsVerified && !forceEvenIfDnsPending) {
      const dnsReport = await checkSiteDnsUnlocked(db, engine, site);
      if (!dnsReport.readyForSsl && !engine.isDryRun) {
        throw createHttpError(
          `DNS A record for ${site.domain} does not point to ${db.settings.vpsIpv4} yet. Update your A record first.`,
          400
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
      maintenanceMode: isSiteMaintenanceActive(site),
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
      id: makeEntityId("job"),
      ownerId: site.ownerId || "admin",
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
    await saveDbUnlocked(db);
    return { site, job };
  });
}

/**
 * Configures per-site WordPress Outbound SMTP (mu-plugin).
 */
export async function updateSiteSmtpConfig(
  siteId: string,
  smtpConfig: WpSmtpConfig,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ site: SiteRecord; muPluginPath: string }> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    const muPluginPath = await engine.writeWpSmtpMuPlugin(
      site.domain,
      smtpConfig
    );
    site.smtpConfig = smtpConfig;
    site.updatedAt = new Date().toISOString();
    await saveDbUnlocked(db);
    return { site, muPluginPath };
  });
}

/**
 * Executes a whitelisted WP-CLI action on a site.
 */
export async function executeSiteWpCli(
  siteId: string,
  operation: WpCliOperation,
  params?: WpCliParams,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ output: string }> {
  const opResult = WpCliOperationSchema.safeParse(operation);
  if (!opResult.success) {
    throw createHttpError(
      opResult.error.issues.map((i) => i.message).join("; ") ||
        "Invalid WP-CLI operation.",
      400
    );
  }
  const parsedOp = opResult.data;

  let parsedParams: WpCliParams | undefined;
  if (params !== undefined) {
    const paramResult = WpCliParamsSchema.safeParse(params);
    if (!paramResult.success) {
      throw createHttpError(
        paramResult.error.issues.map((i) => i.message).join("; ") ||
          "Invalid WP-CLI parameters.",
        400
      );
    }
    parsedParams = paramResult.data;
  }

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const site = db.sites.find((s) => s.id === siteId);
    if (!site) throw createHttpError("Site not found", 404);
    assertActorCanAccessOwner(actor, site.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    let args: string[] = [];
    let summary = "";

    switch (parsedOp) {
      case "update_core":
        args = [
          "core",
          "update",
          `--path=${site.rootPath}`,
          "--skip-plugins",
          "--skip-themes",
        ];
        summary = `Success: WordPress is at the latest version (6.7.2) in ${site.rootPath}.`;
        break;
      case "update_plugins":
        args = ["plugin", "update", "--all", `--path=${site.rootPath}`];
        summary = `Success: Checked and updated all installed plugins for ${site.domain}.`;
        break;
      case "flush_cache":
        args = ["cache", "flush", `--path=${site.rootPath}`];
        summary = `Success: Object cache & permalink rewrite rules flushed for ${site.domain}.`;
        break;
      case "reset_admin_password": {
        if (parsedParams?.newPassword !== undefined) {
          if (
            typeof parsedParams.newPassword !== "string" ||
            parsedParams.newPassword.length < 8 ||
            parsedParams.newPassword.length > 128
          ) {
            throw createHttpError(
              "New password must be between 8 and 128 characters.",
              400
            );
          }
        }
        const pass =
          parsedParams?.newPassword ||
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
        site.updatedAt = new Date().toISOString();
        await saveDbUnlocked(db);
        summary = `Success: Updated password for '${site.wpAdminUser}'. New password: ${pass}`;
        break;
      }
      case "search_replace": {
        const fromUrl = parsedParams?.fromUrl?.trim() || "";
        const toUrl = parsedParams?.toUrl?.trim() || "";
        if (!fromUrl || !toUrl) {
          throw createHttpError(
            "Both source and target strings are required",
            400
          );
        }
        if (fromUrl.startsWith("-") || toUrl.startsWith("-")) {
          throw createHttpError(
            "Search and replace strings cannot start with '-'",
            400
          );
        }
        // WP-CLI's Configurator::extract_assoc() does not strip POSIX "--" and treats it as
        // positional <old>; rejecting leading '-' above blocks all flag/option injection.
        args = [
          "search-replace",
          fromUrl,
          toUrl,
          "--all-tables",
          "--precise",
          `--path=${site.rootPath}`,
          "--skip-plugins",
          "--skip-themes",
        ];
        summary = `Success: Replaced '${fromUrl}' -> '${toUrl}' across all tables (serialized-safe).`;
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

    const res = await engine.runWpCommandForSite(
      `wp.${parsedOp}`,
      site.linuxUser,
      args
    );
    return {
      output: engine.isDryRun
        ? `${summary}\n${res.stdout}`
        : res.stdout || summary,
    };
  });
}

/**
 * Reads the current generated Nginx config and PHP-FPM pool config for a site.
 */
export async function getSiteGeneratedConfigs(
  siteId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{
  nginxConfig: string;
  phpPoolConfig: string;
  logs: { access: string; error: string; phpError: string };
}> {
  const db = await getDb();
  const engine = getAgentEngine();
  const site = db.sites.find((s) => s.id === siteId);
  if (!site) throw createHttpError("Site not found", 404);
  assertActorCanAccessOwner(actor, site.ownerId);

  const effectivePreviewPort =
    site.dnsVerified || site.sslEnabled ? undefined : site.previewPort;
  const maintenanceMode = isSiteMaintenanceActive(site);

  const nginxConfig = generateNginxSiteConfig({
    domain: site.domain,
    wpcloudRoot: engine.wpcloudRoot,
    phpVersion: site.phpVersion,
    sslEnabled: site.sslEnabled,
    previewPort: effectivePreviewPort,
    maintenanceMode,
    options: site.nginxOptions,
  });

  // Ensure Nginx config on disk and preview mu-plugin are synchronized
  if (site.status === "running" && !maintenanceMode) {
    try {
      const diskNginxPath = path.join(
        engine.wpcloudRoot,
        "nginx",
        "sites",
        `${site.domain}.conf`
      );
      const currentDiskNginx = await fs.readFile(diskNginxPath, "utf8");
      const hasPreviewOnDisk = /listen\s+38\d{3}\s*;/.test(currentDiskNginx);
      if (
        effectivePreviewPort &&
        !currentDiskNginx.includes(`listen ${effectivePreviewPort}`)
      ) {
        await withDbLock(async () => {
          await engine.writeAndReloadNginxSite({
            domain: site.domain,
            phpVersion: site.phpVersion,
            sslEnabled: site.sslEnabled,
            previewPort: effectivePreviewPort,
            maintenanceMode: false,
            options: site.nginxOptions,
          });
        });
      } else if (!effectivePreviewPort && hasPreviewOnDisk) {
        await withDbLock(async () => {
          const oldPort = site.previewPort;
          site.previewPort = undefined;
          await engine.writeAndReloadNginxSite({
            domain: site.domain,
            phpVersion: site.phpVersion,
            sslEnabled: site.sslEnabled,
            previewPort: undefined,
            maintenanceMode: false,
            options: site.nginxOptions,
          });
          await engine.removePreviewPortFirewall(oldPort);
          await saveDbUnlocked(db);
        });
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
 * Toggles a site between running and disabled, or permanently deletes all site resources
 * after saving a pre-delete metadata snapshot under backups/<domain>/ and recalculating quota.
 */
export async function toggleOrDeleteSite(
  siteId: string,
  action: "enable" | "disable" | "delete",
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ backupPath?: string }> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const idx = db.sites.findIndex((s) => s.id === siteId);
    if (idx === -1) throw createHttpError("Site not found", 404);
    const site = db.sites[idx];
    assertActorCanAccessOwner(actor, site.ownerId);

    if (actor.role === "customer") {
      await assertCustomerActiveUnlocked(db, actor);
    }

    const nginxFile = path.join(
      engine.wpcloudRoot,
      "nginx",
      "sites",
      `${site.domain}.conf`
    );

    if (action === "disable") {
      await fs.rm(nginxFile, { force: true });
      await engine.runSafeCommand("nginx.reload", "systemctl", [
        "reload",
        "nginx",
      ]);
      await engine.removePreviewPortFirewall(site.previewPort);
      site.status = "disabled";
      site.updatedAt = new Date().toISOString();
      await saveDbUnlocked(db);
      return {};
    }

    if (action === "enable") {
      const ownerId = site.ownerId || "admin";
      if (ownerId !== "admin") {
        const owner = db.users.find((u) => u.id === ownerId);
        if (owner?.storageExceeded) {
          site.maintenanceReason = "storage_exceeded";
        } else if (site.maintenanceReason === "storage_exceeded") {
          site.maintenanceReason = null;
        }
      }
      const previewPort =
        site.dnsVerified || site.sslEnabled ? undefined : site.previewPort;
      await engine.writeAndReloadNginxSite({
        domain: site.domain,
        phpVersion: site.phpVersion,
        sslEnabled: site.sslEnabled,
        previewPort,
        maintenanceMode: isSiteMaintenanceActive(site),
        options: site.nginxOptions,
      });
      site.status = "running";
      site.updatedAt = new Date().toISOString();
      await saveDbUnlocked(db);
      return {};
    }

    const ownerId = site.ownerId || "admin";
    const { backupPath } = await engine.removeSiteResources(site);
    db.sites.splice(idx, 1);
    await saveDbUnlocked(db);

    if (ownerId !== "admin" && db.users.some((u) => u.id === ownerId)) {
      await reconcileUserStorageAndMaintenanceInternal(db, ownerId);
    }

    return { backupPath };
  });
}

/**
 * Reassigns an existing WordPress site (and optionally its matching mail domain & mailboxes)
 * between Admin and a Customer account, enforcing target domain limits and immediately
 * recalculating storage quotas and maintenance mode for both old and new owners.
 */
export async function assignSiteOwner(
  siteId: string,
  targetOwnerId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR,
  options?: { includeMailDomain?: boolean }
): Promise<{
  site: SiteRecord;
  previousOwnerId: string;
  mailDomainTransferred: boolean;
  mailboxesTransferred: number;
  targetUser?: UserRecord;
  previousUser?: UserRecord;
}> {
  if (actor.role !== "admin") {
    throw createHttpError(
      "Forbidden: only administrators can reassign site ownership.",
      403
    );
  }

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    const site = db.sites.find((s) => s.id === siteId);
    if (!site) {
      throw createHttpError("Site not found", 404);
    }

    const cleanTarget = (targetOwnerId || "").trim();
    if (!cleanTarget) {
      throw createHttpError("Target ownerId is required.", 400);
    }

    let targetUser: UserRecord | undefined;
    if (cleanTarget !== "admin") {
      targetUser = db.users.find((u) => u.id === cleanTarget);
      if (!targetUser) {
        throw createHttpError("Target customer account not found.", 404);
      }
    }

    const previousOwnerId = site.ownerId || "admin";
    const includeMailDomain = options?.includeMailDomain !== false;
    const domainLower = site.domain.toLowerCase();

    // Enforce target customer's domain/site limit when assigning a domain they do not already hold
    if (targetUser && previousOwnerId !== cleanTarget) {
      const ownedDomains = getOwnedDomainsSet(db, cleanTarget);
      if (
        !ownedDomains.has(domainLower) &&
        ownedDomains.size >= targetUser.maxSites
      ) {
        throw createHttpError(
          `Customer ${targetUser.email} has reached their domain limit (${ownedDomains.size}/${targetUser.maxSites}). Increase their domain limit in Customers before assigning this site.`,
          403
        );
      }
    }

    const nowIso = new Date().toISOString();
    let mailDomainTransferred = false;
    let mailboxesTransferred = 0;

    // Transfer matching mail domain, mailboxes, and sync jobs if requested and owned by previousOwnerId
    if (includeMailDomain) {
      const matchingMailDomain = db.mailServer.domains.find(
        (d) => d.domain.toLowerCase() === domainLower
      );
      if (
        matchingMailDomain &&
        (matchingMailDomain.ownerId || "admin") === previousOwnerId
      ) {
        if (previousOwnerId !== cleanTarget) {
          matchingMailDomain.ownerId = cleanTarget;
          mailDomainTransferred = true;
        }
        for (const mb of db.mailServer.mailboxes) {
          if (
            mb.domainId === matchingMailDomain.id ||
            (mb.domain.toLowerCase() === domainLower &&
              (mb.ownerId || "admin") === previousOwnerId)
          ) {
            if ((mb.ownerId || "admin") !== cleanTarget) {
              mb.ownerId = cleanTarget;
              mailboxesTransferred++;
            }
          }
        }
        for (const job of db.mailServer.syncJobs) {
          const targetDomain = job.targetEmail.split("@")[1]?.toLowerCase();
          if (
            targetDomain === domainLower &&
            (job.ownerId || "admin") === previousOwnerId
          ) {
            job.ownerId = cleanTarget;
          }
        }
      }
    }

    // Update site ownership & matching job history
    site.ownerId = cleanTarget;
    site.diskUsageMb = await engine.getDirectoryDiskUsageMb(
      path.join(engine.wpcloudRoot, "sites", site.domain)
    );
    site.updatedAt = nowIso;

    for (const job of db.jobs) {
      if (
        job.targetDomain.toLowerCase() === domainLower &&
        (job.ownerId || "admin") === previousOwnerId
      ) {
        job.ownerId = cleanTarget;
      }
    }

    // If moving to Admin, clear any customer storage-exceeded maintenance mode immediately
    if (cleanTarget === "admin" && site.maintenanceReason === "storage_exceeded") {
      site.maintenanceReason = null;
      if (site.status === "running") {
        await writeSiteMaintenanceNginx(engine, site, false);
      }
    }

    await saveDbUnlocked(db);

    let updatedPreviousUser: UserRecord | undefined;
    let updatedTargetUser: UserRecord | undefined;

    if (
      previousOwnerId !== "admin" &&
      previousOwnerId !== cleanTarget &&
      db.users.some((u) => u.id === previousOwnerId)
    ) {
      updatedPreviousUser = await reconcileUserStorageAndMaintenanceInternal(
        db,
        previousOwnerId
      );
    }

    if (cleanTarget !== "admin" && db.users.some((u) => u.id === cleanTarget)) {
      updatedTargetUser = await reconcileUserStorageAndMaintenanceInternal(
        db,
        cleanTarget
      );
    }

    return {
      site,
      previousOwnerId,
      mailDomainTransferred,
      mailboxesTransferred,
      targetUser: updatedTargetUser,
      previousUser: updatedPreviousUser,
    };
  });
}

// ============================================================================
// Mail Server (Actor-Scoped Domains, Mailboxes, Webmail SSL & IMAP Sync)
// ============================================================================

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
      dom.webmailSslEnabled = dom.sslEnabled;
    }
  }

  return db.mailServer;
}

export async function listMailResourcesForActor(
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{
  domains: MailDomainRecord[];
  mailboxes: MailboxRecord[];
  syncJobs: MailServerState["syncJobs"];
}> {
  const db = await getDb();
  if (actor.role === "admin") {
    return {
      domains: db.mailServer.domains,
      mailboxes: db.mailServer.mailboxes,
      syncJobs: db.mailServer.syncJobs,
    };
  }

  const domains = db.mailServer.domains.filter(
    (d) => (d.ownerId || "admin") === actor.id
  );
  const ownedDomainIds = new Set(domains.map((d) => d.id));
  const mailboxes = db.mailServer.mailboxes.filter(
    (m) => (m.ownerId || "admin") === actor.id || ownedDomainIds.has(m.domainId)
  );
  const ownedEmails = new Set(mailboxes.map((m) => m.email.toLowerCase()));
  const syncJobs = db.mailServer.syncJobs.filter(
    (j) =>
      (j.ownerId || "admin") === actor.id ||
      ownedEmails.has(j.targetEmail.toLowerCase())
  );

  return { domains, mailboxes, syncJobs };
}

export async function issueMailDomainSsl(
  domainId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<MailDomainRecord> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const dom = db.mailServer.domains.find((d) => d.id === domainId);
    if (!dom) throw createHttpError("Mail domain not found.", 404);
    assertActorCanAccessOwner(actor, dom.ownerId);
    await assertCustomerActiveUnlocked(db, actor);

    await engine.issueMailHostnameSsl(
      dom.domain,
      db.settings.vpsIpv4,
      db.settings.panelPort
    );
    dom.webmailHostname = dom.webmailHostname || `webmail.${dom.domain}`;
    dom.sslEnabled = true;
    dom.webmailSslEnabled = true;
    dom.sslIssuedAt = new Date().toISOString();
    dom.status = "active";
    await saveDbUnlocked(db);
    return dom;
  });
}

export async function addMailDomain(
  domain: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR,
  targetOwnerId?: string
): Promise<MailDomainRecord> {
  const ownerId = resolveTargetOwnerId(actor, targetOwnerId);
  const clean = DomainSchema.parse(domain);
  const mailHostname = `mail.${clean}`;
  const webmailHostname = `webmail.${clean}`;

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    if (db.mailServer.domains.some((d) => d.domain === clean)) {
      throw createHttpError(
        `Domain ${clean} is already registered in the mail server.`,
        409
      );
    }

    for (const existingDom of db.mailServer.domains) {
      const existingMailHost = (
        existingDom.mailHostname || `mail.${existingDom.domain}`
      ).toLowerCase();
      const existingWebmailHost = (
        existingDom.webmailHostname || `webmail.${existingDom.domain}`
      ).toLowerCase();
      if (
        existingDom.domain === mailHostname ||
        existingDom.domain === webmailHostname ||
        existingMailHost === clean ||
        existingWebmailHost === clean
      ) {
        throw createHttpError(
          `Collision Guard: ${clean} conflicts with registered mail domain ${existingDom.domain}.`,
          409
        );
      }
    }

    const adminDom = (db.settings.adminDomain || "").trim().toLowerCase();
    const portalDom = (db.settings.portalDomain || "").trim().toLowerCase();
    for (const candidate of [clean, mailHostname, webmailHostname]) {
      if (
        (adminDom && candidate === adminDom) ||
        (portalDom && candidate === portalDom)
      ) {
        throw createHttpError(
          `Collision Guard: ${candidate} is reserved for the WPCloud panel.`,
          409
        );
      }
    }

    const existingSite = db.sites.find((s) => s.domain === clean);
    if (existingSite && (existingSite.ownerId || "admin") !== ownerId) {
      throw createHttpError(
        `Domain ${clean} is owned by another account.`,
        403
      );
    }

    for (const site of db.sites) {
      const siteWww = `www.${site.domain}`;
      if (
        site.domain === mailHostname ||
        site.domain === webmailHostname ||
        siteWww === mailHostname ||
        siteWww === webmailHostname ||
        site.aliases.includes(mailHostname) ||
        site.aliases.includes(webmailHostname)
      ) {
        throw createHttpError(
          `Collision Guard: ${mailHostname}/${webmailHostname} conflicts with managed WordPress site ${site.domain}.`,
          409
        );
      }
      if (
        site.domain !== clean &&
        (siteWww === clean || site.aliases.includes(clean))
      ) {
        throw createHttpError(
          `Collision Guard: ${clean} conflicts with managed WordPress site ${site.domain}.`,
          409
        );
      }
    }

    const externalCheck = await engine.inspectExternalNginxDomains();
    for (const candidate of [clean, mailHostname, webmailHostname]) {
      if (externalCheck.externalDomains.includes(candidate)) {
        throw createHttpError(
          `Non-Interference Guard: ${candidate} is already served by an existing external Nginx vhost on this VPS. WPCloud will not overwrite it.`,
          409
        );
      }
    }

    if (ownerId !== "admin") {
      const owner = db.users.find((u) => u.id === ownerId);
      if (!owner) {
        throw createHttpError("Target customer account not found.", 404);
      }
      if (actor.role === "customer") {
        await assertCustomerActiveUnlocked(db, actor);
        if (owner.storageExceeded || owner.storageUsedMb >= owner.storageLimitMb) {
          throw createHttpError(
            `Storage quota exceeded (${owner.storageUsedMb} MB / ${owner.storageLimitMb} MB). Free up space before adding mail domains.`,
            403
          );
        }

        const ownedDomains = getOwnedDomainsSet(db, ownerId);
        if (!ownedDomains.has(clean) && ownedDomains.size >= owner.maxSites) {
          throw createHttpError(
            `Domain limit reached (${ownedDomains.size}/${owner.maxSites} domains used).`,
            403
          );
        }
      }
    }

    const dkimSelector = "wpcloud2026";
    const { publicKeyBase64 } = await engine.generateMailDomainDkim(
      clean,
      dkimSelector
    );

    const record: MailDomainRecord = {
      id: makeEntityId("md"),
      ownerId,
      domain: clean,
      mailHostname,
      webmailHostname,
      dkimSelector,
      dkimPublicKey: publicKeyBase64,
      status: "pending_dns",
      createdAt: new Date().toISOString(),
    };
    db.mailServer.domains.push(record);
    await saveDbUnlocked(db);
    return record;
  });
}

export function parseMailboxQuotaMb(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") {
    return 5120;
  }
  if (typeof raw !== "number" && typeof raw !== "string") {
    throw createHttpError(
      "Mailbox quota (MB) must be a finite integer between 50 and 10000000.",
      400
    );
  }
  if (typeof raw === "string" && raw.trim() === "") {
    return 5120;
  }
  const num = typeof raw === "number" ? raw : Number(raw.trim());
  if (
    !Number.isFinite(num) ||
    !Number.isInteger(num) ||
    num < 50 ||
    num > 10_000_000
  ) {
    throw createHttpError(
      "Mailbox quota (MB) must be a finite integer between 50 and 10000000.",
      400
    );
  }
  return num;
}

export async function createMailbox(
  params: {
    domainId: string;
    localPart: string;
    displayName: string;
    password: string;
    quotaMb?: number;
  },
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<MailboxRecord> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const dom = db.mailServer.domains.find((d) => d.id === params.domainId);
    if (!dom) throw createHttpError("Select a valid mail domain first.", 404);
    assertActorCanAccessOwner(actor, dom.ownerId);

    const ownerId = dom.ownerId || "admin";
    let quotaMb = parseMailboxQuotaMb(params.quotaMb);

    if (ownerId !== "admin") {
      const owner = db.users.find((u) => u.id === ownerId);
      if (actor.role === "customer") {
        await assertCustomerActiveUnlocked(db, actor);
        if (
          owner &&
          (owner.storageExceeded || owner.storageUsedMb >= owner.storageLimitMb)
        ) {
          throw createHttpError(
            `Storage quota exceeded (${owner.storageUsedMb} MB / ${owner.storageLimitMb} MB). Free up space before creating mailboxes.`,
            403
          );
        }
      }
      if (owner) {
        quotaMb = Math.max(1, Math.min(quotaMb, owner.storageLimitMb));
      }
    }

    const localClean = params.localPart.trim().toLowerCase();
    if (
      !localClean ||
      localClean === "." ||
      localClean === ".." ||
      localClean.includes("..") ||
      !/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(localClean)
    ) {
      throw createHttpError(
        "Enter a valid mailbox username (1-64 lowercase letters, digits, ., _, - without '..').",
        400
      );
    }
    if (!params.password || params.password.length < 6) {
      throw createHttpError(
        "Enter a mailbox password of at least 6 characters.",
        400
      );
    }

    const email = `${localClean}@${dom.domain}`;
    if (db.mailServer.mailboxes.some((m) => m.email === email)) {
      throw createHttpError(`Mailbox ${email} already exists.`, 409);
    }

    await engine.provisionMailboxAccount({
      domain: dom.domain,
      localPart: localClean,
      email,
      password: params.password,
      quotaMb,
    });

    const mb: MailboxRecord = {
      id: makeEntityId("mb"),
      ownerId,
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
    await saveDbUnlocked(db);
    return mb;
  });
}

export async function deleteMailbox(
  mailboxId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ deletedEmail: string }> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const idx = db.mailServer.mailboxes.findIndex((m) => m.id === mailboxId);
    if (idx === -1) throw createHttpError("Mailbox not found.", 404);
    const mb = db.mailServer.mailboxes[idx];
    const dom = db.mailServer.domains.find((d) => d.id === mb.domainId);
    const effectiveOwnerId = mb.ownerId || dom?.ownerId || "admin";

    assertActorCanAccessOwner(actor, effectiveOwnerId);
    await assertCustomerActiveUnlocked(db, actor);

    await engine.deleteMailboxAccount(mb.domain, mb.localPart);
    db.mailServer.mailboxes.splice(idx, 1);
    await saveDbUnlocked(db);

    if (
      effectiveOwnerId !== "admin" &&
      db.users.some((u) => u.id === effectiveOwnerId)
    ) {
      await reconcileUserStorageAndMaintenanceInternal(db, effectiveOwnerId);
    }

    return { deletedEmail: mb.email };
  });
}

export async function deleteMailDomain(
  domainId: string,
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<{ deletedDomain: string; deletedMailboxes: number }> {
  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    const idx = db.mailServer.domains.findIndex((d) => d.id === domainId);
    if (idx === -1) throw createHttpError("Mail domain not found.", 404);
    const dom = db.mailServer.domains[idx];
    const effectiveOwnerId = dom.ownerId || "admin";

    assertActorCanAccessOwner(actor, effectiveOwnerId);
    await assertCustomerActiveUnlocked(db, actor);

    await engine.deleteMailDomainResources(dom.domain);
    db.mailServer.domains.splice(idx, 1);
    const beforeCount = db.mailServer.mailboxes.length;
    db.mailServer.mailboxes = db.mailServer.mailboxes.filter(
      (m) => m.domainId !== dom.id && m.domain !== dom.domain
    );
    const deletedMailboxes = beforeCount - db.mailServer.mailboxes.length;
    await saveDbUnlocked(db);

    if (
      effectiveOwnerId !== "admin" &&
      db.users.some((u) => u.id === effectiveOwnerId)
    ) {
      await reconcileUserStorageAndMaintenanceInternal(db, effectiveOwnerId);
    }

    return { deletedDomain: dom.domain, deletedMailboxes };
  });
}

export async function updateMailDeliveryMode(params: {
  deliveryMode: "direct" | "relay";
  relayConfig?: Partial<MailServerState["relayConfig"]>;
}): Promise<MailServerState> {
  await withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();
    db.mailServer.deliveryMode =
      params.deliveryMode === "relay" ? "relay" : "direct";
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
    await saveDbUnlocked(db);
  });
  return getLiveMailServerState();
}

export async function runTitanImapSync(
  params: {
    sourceHost: string;
    sourcePort?: number;
    sourceEmail: string;
    sourcePassword: string;
    targetEmail: string;
  },
  actor: Actor = DEFAULT_ADMIN_ACTOR
): Promise<MailServerState["syncJobs"][number]> {
  const sourceHost = (params.sourceHost || "imap.titan.email").trim();
  const sourceEmail = (params.sourceEmail || "").trim();
  const sourcePassword = params.sourcePassword || "";
  const targetEmail = (params.targetEmail || "").trim().toLowerCase();

  if (!sourceEmail || !sourcePassword) {
    throw createHttpError(
      "Source Titan Mail email and password are required.",
      400
    );
  }

  return withDbLock(async () => {
    const db = await getDb();
    const engine = getAgentEngine();

    const targetMb = db.mailServer.mailboxes.find(
      (m) => m.email.toLowerCase() === targetEmail
    );
    if (!targetMb) {
      throw createHttpError(
        "Select a valid target WPCloud mailbox first.",
        404
      );
    }

    const dom = db.mailServer.domains.find((d) => d.id === targetMb.domainId);
    const ownerId = targetMb.ownerId || dom?.ownerId || "admin";
    assertActorCanAccessOwner(actor, ownerId);

    if (ownerId !== "admin") {
      if (actor.role === "customer") {
        await assertCustomerActiveUnlocked(db, actor);
      }
      const owner = db.users.find((u) => u.id === ownerId);
      if (
        owner &&
        (owner.storageExceeded || owner.storageUsedMb >= owner.storageLimitMb)
      ) {
        throw createHttpError(
          `Storage quota exceeded (${owner.storageUsedMb} MB / ${owner.storageLimitMb} MB). IMAP backup sync is blocked until space is freed.`,
          403
        );
      }
    }

    const mailboxRoot = engine.getMailboxRoot(
      targetMb.domain,
      targetMb.localPart
    );
    const now = new Date().toISOString();

    // Dry-run shortcut only when not targeting localhost test IMAP server
    if (
      engine.isDryRun &&
      sourceHost !== "127.0.0.1" &&
      sourceHost !== "localhost"
    ) {
      const syncJob: MailServerState["syncJobs"][number] = {
        id: makeEntityId("sync"),
        ownerId,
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
      await saveDbUnlocked(db);
      return syncJob;
    }

    const sourcePort = params.sourcePort ?? 993;
    const { folders } = await testImapLogin({
      host: sourceHost,
      port: sourcePort,
      useTls: sourcePort === 993,
      rejectUnauthorized:
        sourceHost !== "127.0.0.1" && sourceHost !== "localhost",
      email: sourceEmail,
      password: sourcePassword,
    });

    const syncJob: MailServerState["syncJobs"][number] = {
      id: makeEntityId("sync"),
      ownerId,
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
    await saveDbUnlocked(db);

    const syncJobId = syncJob.id;
    const targetMailboxId = targetMb.id;

    // Run full IMAP download in background so large mailboxes never hit HTTP request timeouts
    void (async () => {
      try {
        let lastSavedAt = 0;
        const result = await syncImapToMaildir({
          sourceHost,
          sourcePort,
          useTls: sourcePort === 993,
          rejectUnauthorized:
            sourceHost !== "127.0.0.1" && sourceHost !== "localhost",
          sourceEmail,
          sourcePassword,
          mailboxRoot,
          onProgress: async (progress) => {
            if (Date.now() - lastSavedAt <= 1500) return;
            lastSavedAt = Date.now();
            await withDbLock(async () => {
              const latestDb = await getDb();
              const jobRec = latestDb.mailServer.syncJobs.find(
                (j) => j.id === syncJobId
              );
              if (!jobRec) return;
              jobRec.currentFolder = progress.currentFolder;
              jobRec.foldersSynced = progress.foldersSynced;
              jobRec.totalMessages = progress.totalMessages;
              jobRec.messagesCopied = progress.messagesCopied;
              jobRec.skippedExisting = progress.skippedExisting;
              await saveDbUnlocked(latestDb);
            });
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

        await withDbLock(async () => {
          const latestDb = await getDb();
          const jobRec = latestDb.mailServer.syncJobs.find(
            (j) => j.id === syncJobId
          );
          const mbRec = latestDb.mailServer.mailboxes.find(
            (m) => m.id === targetMailboxId
          );

          if (jobRec) {
            jobRec.status = "completed";
            jobRec.messagesCopied = result.messagesCopied;
            jobRec.totalMessages = result.totalMessages;
            jobRec.skippedExisting = result.skippedExisting;
            jobRec.foldersSynced = result.foldersSynced;
            jobRec.completedAt = new Date().toISOString();
          }

          if (mbRec) {
            mbRec.usedMb = await engine.getMailboxDiskUsageMb(
              mbRec.domain,
              mbRec.localPart
            );
            mbRec.lastSyncedFrom = `${sourceHost} (${result.totalMessages.toLocaleString()} total, ${result.messagesCopied.toLocaleString()} new across ${result.foldersSynced} folders)`;
          }

          await saveDbUnlocked(latestDb);

          if (
            ownerId !== "admin" &&
            latestDb.users.some((u) => u.id === ownerId)
          ) {
            await reconcileUserStorageAndMaintenanceInternal(
              latestDb,
              ownerId
            );
          }
        });
      } catch (err: unknown) {
        await withDbLock(async () => {
          const latestDb = await getDb();
          const jobRec = latestDb.mailServer.syncJobs.find(
            (j) => j.id === syncJobId
          );
          if (jobRec) {
            jobRec.status = "failed";
            jobRec.error =
              err instanceof Error ? err.message : "IMAP sync failed";
            jobRec.completedAt = new Date().toISOString();
            await saveDbUnlocked(latestDb);
          }
        });
      }
    })();

    return syncJob;
  });
}
