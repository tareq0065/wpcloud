import { headers } from "next/headers";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function RootSurfaceRedirectPage() {
  const hdrs = await headers();
  const surface = (hdrs.get("x-wpcloud-surface") || "").trim().toLowerCase();

  if (surface === "admin") {
    redirect("/admin");
  }
  if (surface === "webmail") {
    redirect("/mail");
  }
  redirect("/dashboard");
}
