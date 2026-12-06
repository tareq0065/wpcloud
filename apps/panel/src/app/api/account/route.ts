import { NextRequest, NextResponse } from "next/server";
import {
  computeRenewalStatus,
  errorJsonResponse,
  requireCustomerActor,
  sanitizeUser,
} from "@/lib/request-actor";
import {
  clearCustomerPendingUploads,
  getDb,
  listCustomerPendingUploads,
} from "@/lib/store";

export async function GET(req: NextRequest) {
  const auth = await requireCustomerActor(req);
  if ("error" in auth) return auth.error;

  try {
    const db = await getDb();
    const user = auth.user;
    const customerSites = db.sites.filter(
      (s) => (s.ownerId || "admin") === user.id
    );
    const customerDomains = db.mailServer.domains.filter(
      (d) => (d.ownerId || "admin") === user.id
    );
    const customerMailboxes = db.mailServer.mailboxes.filter(
      (m) => (m.ownerId || "admin") === user.id
    );
    const ownedUniqueDomains = new Set<string>([
      ...customerSites.map((s) => s.domain.toLowerCase()),
      ...customerDomains.map((d) => d.domain.toLowerCase()),
    ]);

    const pendingUploads = await listCustomerPendingUploads(user.id);
    const renewalStatus = computeRenewalStatus(user);

    return NextResponse.json({
      user: sanitizeUser(user),
      limits: {
        maxSites: user.maxSites,
        sitesUsed: customerSites.length,
        domainsUsed: ownedUniqueDomains.size,
        mailDomainsUsed: customerDomains.length,
        mailboxesUsed: customerMailboxes.length,
        storageLimitMb: user.storageLimitMb,
        storageUsedMb: user.storageUsedMb,
        storageExceeded: user.storageExceeded,
      },
      renewal: {
        billingCycleYears: user.billingCycleYears,
        renewalDate: user.renewalDate,
        autoRenew: user.autoRenew,
        status: renewalStatus,
      },
      storageBreakdown: user.storageBreakdown,
      pendingUploads,
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to load account details", 500);
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireCustomerActor(req);
  if ("error" in auth) return auth.error;

  try {
    const queryFile = req.nextUrl.searchParams.get("fileName") || undefined;
    let bodyFile: string | undefined;
    try {
      const text = await req.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as { fileName?: string };
        if (typeof parsed.fileName === "string" && parsed.fileName.trim()) {
          bodyFile = parsed.fileName.trim();
        }
      }
    } catch {
      // Ignore empty/non-JSON DELETE body
    }

    const fileName = queryFile || bodyFile;
    const result = await clearCustomerPendingUploads(auth.actor.id, fileName);
    const pendingUploads = await listCustomerPendingUploads(auth.actor.id);

    return NextResponse.json({
      ok: true,
      cleared: true,
      user: result.user ? sanitizeUser(result.user) : null,
      pendingUploads,
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Failed to clear pending uploads", 400);
  }
}

