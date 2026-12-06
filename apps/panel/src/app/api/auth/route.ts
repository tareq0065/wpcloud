import { NextRequest, NextResponse } from "next/server";
import {
  createUserSessionToken,
  LEGACY_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  verifyPassword,
  verifyUserSessionToken,
} from "@/lib/auth";
import {
  errorJsonResponse,
  getClientIpKey,
  getSurfaceFromRequest,
  isRequestHttps,
  requireCustomerActor,
  sanitizeUser,
} from "@/lib/request-actor";
import {
  evaluateCustomerLoginEligibility,
  getDb,
  getUserByEmail,
  getUserById,
  saveDb,
  updateCustomerPassword,
} from "@/lib/store";

const MAX_FAILED_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failedLoginAttempts = new Map<
  string,
  { count: number; resetAt: number }
>();

export async function GET(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return NextResponse.json(
      { error: "Forbidden: customer auth is only available on the portal surface." },
      { status: 403 }
    );
  }

  const token = req.cookies.get(USER_SESSION_COOKIE)?.value;
  const session = verifyUserSessionToken(token);
  if (!session) {
    return NextResponse.json({ authenticated: false });
  }

  const user = await getUserById(session.sub);
  if (!user) {
    const res = NextResponse.json({ authenticated: false });
    res.cookies.delete(USER_SESSION_COOKIE);
    return res;
  }

  const eligibility = await evaluateCustomerLoginEligibility(user);
  if (!eligibility.allowed) {
    const res = NextResponse.json({
      authenticated: false,
      reason: eligibility.reason,
      error: eligibility.message,
    });
    res.cookies.delete(USER_SESSION_COOKIE);
    return res;
  }

  return NextResponse.json({
    authenticated: true,
    user: sanitizeUser(eligibility.user),
  });
}

export async function POST(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return NextResponse.json(
      { error: "Forbidden: customer login is only available on the portal surface." },
      { status: 403 }
    );
  }

  try {
    const clientKey = getClientIpKey(req);
    const now = Date.now();
    const record = failedLoginAttempts.get(clientKey);
    if (record && record.resetAt > now && record.count >= MAX_FAILED_ATTEMPTS) {
      return NextResponse.json(
        { error: "Too many failed login attempts. Try again later." },
        { status: 429 }
      );
    }

    const body = (await req.json()) as {
      email?: string;
      password?: string;
    };

    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required." },
        { status: 400 }
      );
    }

    const recordFailure = () => {
      const current = failedLoginAttempts.get(clientKey);
      if (!current || current.resetAt <= now) {
        failedLoginAttempts.set(clientKey, {
          count: 1,
          resetAt: now + WINDOW_MS,
        });
      } else {
        failedLoginAttempts.set(clientKey, {
          count: current.count + 1,
          resetAt: current.resetAt,
        });
      }
    };

    const user = await getUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      recordFailure();
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const eligibility = await evaluateCustomerLoginEligibility(user);
    if (!eligibility.allowed) {
      return NextResponse.json(
        { error: eligibility.message, reason: eligibility.reason },
        { status: 403 }
      );
    }

    failedLoginAttempts.delete(clientKey);

    const db = await getDb();
    const stored = db.users.find((u) => u.id === eligibility.user.id);
    if (stored) {
      stored.lastLoginAt = new Date().toISOString();
      await saveDb(db);
    }

    const token = createUserSessionToken({
      userId: eligibility.user.id,
      email: eligibility.user.email,
    });

    const res = NextResponse.json({
      ok: true,
      user: sanitizeUser(stored || eligibility.user),
    });
    res.cookies.set(USER_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isRequestHttps(req),
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    res.cookies.delete(LEGACY_SESSION_COOKIE);
    return res;
  } catch (err: unknown) {
    return errorJsonResponse(err, "Login failed", 400);
  }
}

export async function PUT(req: NextRequest) {
  const auth = await requireCustomerActor(req);
  if ("error" in auth) return auth.error;

  try {
    const body = (await req.json()) as {
      action?: string;
      currentPassword?: string;
      newPassword?: string;
    };

    if (body.action === "change_password") {
      const updated = await updateCustomerPassword(
        auth.actor.id,
        String(body.currentPassword || ""),
        String(body.newPassword || "")
      );
      return NextResponse.json({
        ok: true,
        user: sanitizeUser(updated),
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Password update failed", 400);
  }
}

export async function DELETE(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return NextResponse.json(
      { error: "Forbidden on this host surface." },
      { status: 403 }
    );
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.delete(USER_SESSION_COOKIE);
  res.cookies.delete(LEGACY_SESSION_COOKIE);
  return res;
}
