import { NextRequest, NextResponse } from "next/server";
import { UpdateUserInputSchema } from "@wpcloud/shared";
import {
  enrichUserForAdmin,
  errorJsonResponse,
  requireAdminActor,
} from "@/lib/request-actor";
import {
  createUserResetLink,
  deleteUser,
  getDb,
  getUserById,
  reconcileUserStorageAndMaintenance,
  renewUserPlan,
  updateUser,
} from "@/lib/store";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    const db = await getDb();
    const user = await getUserById(id);
    if (!user) {
      return NextResponse.json(
        { error: "Customer account not found." },
        { status: 404 }
      );
    }
    return NextResponse.json({ user: enrichUserForAdmin(user, db) });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load customer account", 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      action?: string;
      patch?: unknown;
      user?: unknown;
      years?: number | string;
      renewalDate?: string;
      newPassword?: string;
      [key: string]: unknown;
    };

    const action = body.action || "update";

    if (action === "update") {
      const candidate =
        body.patch && typeof body.patch === "object"
          ? body.patch
          : body.user && typeof body.user === "object"
            ? body.user
            : body;
      const parsedPatch = UpdateUserInputSchema.parse(candidate);
      const updated = await updateUser(id, parsedPatch);
      const db = await getDb();
      return NextResponse.json({
        ok: true,
        user: enrichUserForAdmin(updated, db),
      });
    }

    if (action === "renew") {
      const years =
        body.years !== undefined && body.years !== ""
          ? Number(body.years)
          : undefined;
      const renewalDate =
        typeof body.renewalDate === "string" && body.renewalDate.trim()
          ? body.renewalDate.trim()
          : undefined;
      const renewed = await renewUserPlan(id, { years, renewalDate });
      const db = await getDb();
      return NextResponse.json({
        ok: true,
        user: enrichUserForAdmin(renewed, db),
      });
    }

    if (action === "generate_reset_link") {
      const result = await createUserResetLink(id);
      return NextResponse.json({
        ok: true,
        resetUrl: result.resetUrl,
        expiresAt: result.expiresAt,
      });
    }

    if (action === "set_password") {
      const newPassword =
        typeof body.newPassword === "string" ? body.newPassword : "";
      if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
        return NextResponse.json(
          { error: "Password must be between 8 and 128 characters." },
          { status: 400 }
        );
      }
      const updated = await updateUser(id, { password: newPassword });
      const db = await getDb();
      return NextResponse.json({
        ok: true,
        user: enrichUserForAdmin(updated, db),
      });
    }

    if (action === "reconcile_quota") {
      const updated = await reconcileUserStorageAndMaintenance(id);
      const db = await getDb();
      return NextResponse.json({
        ok: true,
        user: enrichUserForAdmin(updated, db),
      });
    }

    return NextResponse.json({ error: "Unknown user action" }, { status: 400 });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to update customer account", 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const { id } = await context.params;
    await deleteUser(id);
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to delete customer account", 400);
  }
}

