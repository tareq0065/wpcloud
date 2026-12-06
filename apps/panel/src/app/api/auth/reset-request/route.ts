import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  errorJsonResponse,
  getClientIpKey,
  getSurfaceFromRequest,
} from "@/lib/request-actor";
import { requestCustomerPasswordReset } from "@/lib/store";

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address.");

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 15;
const MAX_PER_IP_EMAIL = 5;

const ipBuckets = new Map<string, { count: number; resetAt: number }>();
const ipEmailBuckets = new Map<string, { count: number; resetAt: number }>();

function checkAndIncrement(
  map: Map<string, { count: number; resetAt: number }>,
  key: string,
  limit: number,
  now: number
): boolean {
  const existing = map.get(key);
  if (!existing || existing.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (existing.count >= limit) {
    return false;
  }
  existing.count += 1;
  return true;
}

const GENERIC_RESET_MESSAGE =
  "If an account exists for that email, a password reset link has been sent.";

export async function POST(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return NextResponse.json(
      { error: "Forbidden: password reset is only available on the portal surface." },
      { status: 403 }
    );
  }

  try {
    const body = (await req.json()) as { email?: string };
    const email = EmailSchema.parse(body?.email || "");

    const ip = getClientIpKey(req);
    const now = Date.now();
    if (
      !checkAndIncrement(ipBuckets, ip, MAX_PER_IP, now) ||
      !checkAndIncrement(ipEmailBuckets, `${ip}:${email}`, MAX_PER_IP_EMAIL, now)
    ) {
      return NextResponse.json(
        {
          error:
            "Too many password reset requests. Please wait 15 minutes before trying again.",
        },
        { status: 429 }
      );
    }

    const result = await requestCustomerPasswordReset(email);
    if (result.reason === "mail_not_configured") {
      const msg =
        "Outbound email is not configured on this server. Please contact your administrator for a password reset link.";
      return NextResponse.json(
        {
          ok: false,
          mailConfigured: false,
          error: msg,
          message: msg,
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      ok: true,
      message: GENERIC_RESET_MESSAGE,
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Password reset request failed", 400);
  }
}

