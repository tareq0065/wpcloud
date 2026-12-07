import crypto from "node:crypto";

const globalForAuth = globalThis as unknown as {
  wpcloudEphemeralSecret?: string;
};

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export const ADMIN_SESSION_COOKIE = "wpcloud_admin_session";
export const USER_SESSION_COOKIE = "wpcloud_user_session";
export const WEBMAIL_COOKIE_NAME = "wpcloud_webmail_session";
export const LEGACY_SESSION_COOKIE = "wpcloud_session";

export interface AdminSessionPayload {
  sub: string;
  role: "admin";
  exp: number;
}

export interface UserSessionPayload {
  sub: string;
  email: string;
  role: "customer";
  exp: number;
}

export interface WebmailSessionPayload {
  email: string;
  domain: string;
  localPart: string;
  boundDomain: string;
  exp: number;
}

function getSessionSecret(): string {
  if (process.env.WPCLOUD_SESSION_SECRET) {
    return process.env.WPCLOUD_SESSION_SECRET;
  }
  if (!globalForAuth.wpcloudEphemeralSecret) {
    globalForAuth.wpcloudEphemeralSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalForAuth.wpcloudEphemeralSecret;
}

function signTokenPayload(payloadObj: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function verifySignedPayload(
  token?: string | null
): Record<string, unknown> | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expBuf)
  ) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.exp !== "number" ||
      !Number.isFinite(record.exp) ||
      Date.now() > record.exp
    ) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

export function hashPassword(password: string, salt?: string): string {
  const actualSalt = salt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, actualSalt, 64).toString("hex");
  return `${actualSalt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, key] = storedHash.split(":");
  if (!salt || !key) return false;
  const derivedBuffer = crypto.scryptSync(password, salt, 64);
  const keyBuffer = Buffer.from(key, "hex");
  if (derivedBuffer.length !== keyBuffer.length) return false;
  return crypto.timingSafeEqual(derivedBuffer, keyBuffer);
}

export function createAdminSessionToken(username: string): string {
  const exp = Date.now() + SESSION_TTL_MS;
  return signTokenPayload({
    scope: "admin",
    role: "admin",
    sub: username,
    exp,
  });
}

export function verifyAdminSessionToken(
  token?: string | null
): AdminSessionPayload | null {
  const parsed = verifySignedPayload(token);
  if (!parsed) return null;
  if (parsed.scope !== "admin" || parsed.role !== "admin") return null;
  if (typeof parsed.sub !== "string" || parsed.sub.length === 0) return null;
  return {
    sub: parsed.sub,
    role: "admin",
    exp: parsed.exp as number,
  };
}

export function createUserSessionToken(params: {
  userId: string;
  email: string;
}): string {
  const exp = Date.now() + SESSION_TTL_MS;
  return signTokenPayload({
    scope: "customer",
    role: "customer",
    sub: params.userId,
    email: params.email.trim().toLowerCase(),
    exp,
  });
}

export function verifyUserSessionToken(
  token?: string | null
): UserSessionPayload | null {
  const parsed = verifySignedPayload(token);
  if (!parsed) return null;
  if (parsed.scope !== "customer" || parsed.role !== "customer") return null;
  if (typeof parsed.sub !== "string" || parsed.sub.length === 0) return null;
  if (typeof parsed.email !== "string" || parsed.email.length === 0) return null;
  return {
    sub: parsed.sub,
    email: parsed.email,
    role: "customer",
    exp: parsed.exp as number,
  };
}

export function createWebmailToken(params: {
  email: string;
  domain: string;
  localPart: string;
  boundDomain?: string;
}): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const cleanDomain = params.domain.trim().toLowerCase();
  const cleanBoundDomain = (params.boundDomain ?? cleanDomain)
    .trim()
    .toLowerCase();

  return signTokenPayload({
    scope: "webmail",
    email: params.email.trim().toLowerCase(),
    domain: cleanDomain,
    localPart: params.localPart.trim().toLowerCase(),
    boundDomain: cleanBoundDomain,
    exp,
  });
}

export function verifyWebmailToken(
  token: string | null | undefined,
  expectedDomain?: string | null,
  enforceDomain = expectedDomain !== undefined
): WebmailSessionPayload | null {
  const parsed = verifySignedPayload(token);
  if (!parsed) return null;
  if (parsed.scope !== "webmail") return null;

  if (
    typeof parsed.email !== "string" ||
    parsed.email.length === 0 ||
    typeof parsed.domain !== "string" ||
    parsed.domain.length === 0 ||
    typeof parsed.localPart !== "string" ||
    parsed.localPart.length === 0 ||
    typeof parsed.boundDomain !== "string" ||
    parsed.boundDomain.length === 0
  ) {
    return null;
  }

  const domain = parsed.domain.trim().toLowerCase();
  const boundDomain = parsed.boundDomain.trim().toLowerCase();
  if (!domain || !boundDomain || domain !== boundDomain) return null;

  if (enforceDomain) {
    if (typeof expectedDomain !== "string") return null;
    const normalizedExpected = expectedDomain.trim().toLowerCase();
    if (!normalizedExpected) return null;
    if (boundDomain !== normalizedExpected || domain !== normalizedExpected) {
      return null;
    }
  }

  return {
    email: parsed.email,
    domain,
    localPart: parsed.localPart,
    boundDomain,
    exp: parsed.exp as number,
  };
}

export function hashPasswordResetToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generatePasswordResetToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return {
    rawToken,
    tokenHash: hashPasswordResetToken(rawToken),
  };
}

// Base32 helpers for RFC 6238 TOTP 2FA
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): string {
  const bytes = crypto.randomBytes(20);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += BASE32_ALPHABET[bytes[i] % 32];
  }
  return out;
}

function base32ToBuffer(base32: string): Buffer {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const ch of clean) {
    const val = BASE32_ALPHABET.indexOf(ch);
    if (val >= 0) bits += val.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secret: string, windowOffset = 0): string {
  const key = base32ToBuffer(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + windowOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return code.toString().padStart(6, "0");
}

export function verifyTotpCode(secret: string, token: string): boolean {
  const clean = token.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    if (generateTotpCode(secret, offset) === clean) {
      return true;
    }
  }
  return false;
}
