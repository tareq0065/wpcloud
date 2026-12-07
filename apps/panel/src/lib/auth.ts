import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
  verifyAdminSessionToken,
  type AdminSessionPayload,
} from "./auth-core";

export * from "./auth-core";

/**
 * Compatibility alias until Task 5 migrates existing API routes to explicit
 * ADMIN_SESSION_COOKIE / USER_SESSION_COOKIE checks.
 */
export const SESSION_COOKIE_NAME = ADMIN_SESSION_COOKIE;

export function createSessionToken(username: string): string {
  return createAdminSessionToken(username);
}

export function verifySessionToken(
  token?: string | null
): AdminSessionPayload | null {
  return verifyAdminSessionToken(token);
}

export function requireAdminSession(req: NextRequest): NextResponse | null {
  const token = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  const session = verifyAdminSessionToken(token);
  if (!session) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }
  return null;
}
