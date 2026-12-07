import { NextRequest, NextResponse } from "next/server";
import {
  CreateSiteInputSchema,
  ImportSiteInputSchema,
} from "@wpcloud/shared";
import { errorJsonResponse, requireScopedActor } from "@/lib/request-actor";
import {
  createNewWordPressSite,
  importExistingWordPressSite,
  listSitesForActor,
} from "@/lib/store";

export async function GET(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const sites = await listSitesForActor(auth.actor);
    return NextResponse.json({ sites });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to list sites", 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const targetOwnerId =
      auth.actor.role === "admin"
        ? typeof body.ownerId === "string" && body.ownerId.trim()
          ? body.ownerId.trim()
          : undefined
        : auth.actor.id;

    if (body.mode === "import") {
      const parsed = ImportSiteInputSchema.parse(body);
      const result = await importExistingWordPressSite(
        parsed,
        auth.actor,
        targetOwnerId
      );
      return NextResponse.json({ ok: true, ...result });
    }

    const parsed = CreateSiteInputSchema.parse(body);
    const result = await createNewWordPressSite(
      parsed,
      auth.actor,
      targetOwnerId
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to provision WordPress site", 400);
  }
}
