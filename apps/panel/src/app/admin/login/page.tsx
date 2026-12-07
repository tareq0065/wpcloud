"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { LoginView } from "@/components/LoginView";

export default function AdminLoginPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [totpEnabled, setTotpEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const res = await fetch("/api/admin/auth");
        const data = await res.json();
        if (cancelled) return;
        if (res.ok && data.authenticated) {
          router.replace("/admin");
          return;
        }
        setTotpEnabled(Boolean(data.totpEnabled));
      } catch {
        // render login form cleanly
      } finally {
        if (!cancelled) setReady(true);
      }
    }
    void checkSession();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB]">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading Admin Sign-In...
        </div>
      </div>
    );
  }

  return (
    <LoginView
      totpEnabled={totpEnabled}
      onSuccess={() => {
        router.replace("/admin");
        router.refresh();
      }}
    />
  );
}

