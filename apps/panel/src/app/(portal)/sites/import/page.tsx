"use client";

import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  CreateAndImportWizards,
  type WizardQuotaSummary,
} from "@/components/CreateAndImportWizards";

export default function CustomerImportSitePage() {
  const [quotaSummary, setQuotaSummary] = useState<
    WizardQuotaSummary | undefined
  >(undefined);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function loadQuota() {
      try {
        const res = await fetch("/api/overview");
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data.user) {
          setQuotaSummary({
            sitesUsed: (data.sites || []).length,
            maxSites: data.user.maxSites,
            storageUsedMb: data.user.storageUsedMb,
            storageLimitMb: data.user.storageLimitMb,
            storageExceeded: Boolean(data.user.storageExceeded),
          });
        }
      } catch {
        // Render wizard; backend enforces limits authoritatively on upload/POST
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadQuota();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Checking account limits...
        </div>
      </div>
    );
  }

  return (
    <CreateAndImportWizards
      mode="import"
      role="customer"
      redirectPrefix="/sites"
      quotaSummary={quotaSummary}
    />
  );
}
