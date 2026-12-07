"use client";

import React, { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { MailServerView } from "@/components/MailServerView";

function CustomerMailContent() {
  const searchParams = useSearchParams();
  const domainFilter = searchParams.get("domain") || undefined;

  return (
    <MailServerView role="customer" initialDomainFilter={domainFilter} />
  );
}

export default function CustomerMailServerPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Loading Email &amp; Backups...
          </div>
        </div>
      }
    >
      <CustomerMailContent />
    </Suspense>
  );
}
