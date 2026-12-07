"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { MailServerView } from "@/components/MailServerView";

function AdminMailContent() {
  const searchParams = useSearchParams();
  const domainFilter = searchParams.get("domain") || undefined;
  const [users, setUsers] = useState<
    { id: string; email: string; name: string }[]
  >([]);

  useEffect(() => {
    let cancelled = false;
    async function loadCustomers() {
      try {
        const res = await fetch("/api/admin/users");
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          setUsers(
            (data.users || []).map(
              (u: { id: string; email: string; name: string }) => ({
                id: u.id,
                email: u.email,
                name: u.name,
              })
            )
          );
        }
      } catch {
        // non-blocking
      }
    }
    void loadCustomers();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <MailServerView
      role="admin"
      initialDomainFilter={domainFilter}
      users={users}
    />
  );
}

export default function AdminMailPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-2xl border border-slate-200/80 bg-white p-8 shadow-2xs">
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Loading Mail Server...
          </div>
        </div>
      }
    >
      <AdminMailContent />
    </Suspense>
  );
}

