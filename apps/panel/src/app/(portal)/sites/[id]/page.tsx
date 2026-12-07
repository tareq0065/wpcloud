"use client";

import React from "react";
import { useParams } from "next/navigation";
import { SiteDetailWorkspace } from "@/components/SiteDetailWorkspace";

export default function CustomerSiteDetailPage() {
  const params = useParams<{ id: string }>();
  const siteId = typeof params?.id === "string" ? params.id : "";

  return (
    <SiteDetailWorkspace
      siteId={siteId}
      role="customer"
      backHref="/dashboard"
      mailHref="/mail-server"
      onSiteUpdated={() => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("wpcloud:portal-refresh"));
        }
      }}
    />
  );
}
