import { NextRequest, NextResponse } from "next/server";
import { errorJsonResponse, getSurfaceFromRequest } from "@/lib/request-actor";
import { confirmCustomerPasswordReset } from "@/lib/store";

export async function POST(req: NextRequest) {
  const surface = getSurfaceFromRequest(req);
  if (surface !== "portal") {
    return NextResponse.json(
      { error: "Forbidden: password reset is only available on the portal surface." },
      { status: 403 }
    );
  }

  try {
    const body = (await req.json()) as {
      token?: string;
      newPassword?: string;
    };

    await confirmCustomerPasswordReset(
      String(body.token || ""),
      String(body.newPassword || "")
    );

    return NextResponse.json({
      ok: true,
      message: "Your password has been updated. You can now sign in.",
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to reset password", 400);
  }
}

