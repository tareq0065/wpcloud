import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { errorJsonResponse } from "@/lib/request-actor";
import { reconcileAllUsersAndQuotas } from "@/lib/store";

export async function POST(req: NextRequest) {
  // Never accept Nginx-proxied public requests
  if (req.headers.get("x-wpcloud-surface")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const expectedSecret = process.env.WPCLOUD_SESSION_SECRET || "";
  const providedSecret = req.headers.get("x-wpcloud-internal-secret") || "";

  if (!expectedSecret || !providedSecret) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const providedBuf = Buffer.from(providedSecret, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const result = await reconcileAllUsersAndQuotas();
    return NextResponse.json({ ok: true, ...result });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Quota reconciliation failed", 500);
  }
}

