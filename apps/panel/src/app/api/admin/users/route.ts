import { NextRequest, NextResponse } from "next/server";
import { CreateUserInputSchema } from "@wpcloud/shared";
import {
  enrichUserForAdmin,
  errorJsonResponse,
  requireAdminActor,
} from "@/lib/request-actor";
import { createUser, getDb } from "@/lib/store";

export async function GET(req: NextRequest) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const db = await getDb();
    const nowMs = Date.now();
    const users = db.users.map((u) => enrichUserForAdmin(u, db, nowMs));
    return NextResponse.json({ users });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to list users", 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = requireAdminActor(req);
  if ("error" in auth) return auth.error;

  try {
    const body = await req.json();
    const parsed = CreateUserInputSchema.parse(body);
    const created = await createUser(parsed);
    const db = await getDb();
    return NextResponse.json(
      { ok: true, user: enrichUserForAdmin(created, db) },
      { status: 201 }
    );
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to create customer account", 400);
  }
}

