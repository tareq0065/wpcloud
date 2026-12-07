"use client";

import React, { useEffect, useState } from "react";
import {
  CreateAndImportWizards,
  type WizardOwnerOption,
} from "@/components/CreateAndImportWizards";

export default function AdminImportSitePage() {
  const [users, setUsers] = useState<WizardOwnerOption[]>([]);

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
    <CreateAndImportWizards
      mode="import"
      role="admin"
      users={users}
      redirectPrefix="/admin/sites"
    />
  );
}

