"use client";

import React from "react";
import { useParams } from "next/navigation";
import { SiteDetailWorkspace } from "@/components/SiteDetailWorkspace";

export default function AdminSiteDetailPage() {
  const params = useParams<{ id: string }>();
  const siteId = typeof params?.id === "string" ? params.id : "";

  return (
    <SiteDetailWorkspace
      siteId={siteId}
      role="admin"
      backHref="/admin/sites"
      mailHref="/admin/mail"
    />
  );
}

