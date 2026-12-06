"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";

interface AccountBlockNotice {
  reason: "expired" | "suspended";
  message: string;
}

export default function CustomerLoginPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [blockNotice, setBlockNotice] = useState<AccountBlockNotice | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const res = await fetch("/api/auth");
        const data = await res.json();
        if (cancelled) return;
        if (res.ok && data.authenticated) {
          router.replace("/dashboard");
          return;
        }
        if (data.reason === "expired" || data.reason === "suspended") {
          setBlockNotice({
            reason: data.reason,
            message:
              data.error ||
              (data.reason === "expired"
                ? "Your annual hosting plan has expired. Please contact your hosting administrator to renew and complete payment."
                : "Your account is currently suspended. Please contact your hosting administrator."),
          });
        }
      } catch {
        // Render sign-in form cleanly if session probe fails
      } finally {
        if (!cancelled) setReady(true);
      }
    }
    void checkSession();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setBlockNotice(null);

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });
      const data = await res.json();

      if (
        res.status === 403 &&
        (data.reason === "expired" || data.reason === "suspended")
      ) {
        setBlockNotice({
          reason: data.reason,
          message:
            data.error ||
            (data.reason === "expired"
              ? "Your annual hosting plan has expired. Please contact your administrator to renew and complete payment."
              : "Your account is currently suspended. Please contact your administrator."),
        });
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || "Sign in failed");
      }

      router.replace("/dashboard");
      router.refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setLoading(false);
    }
  }

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB]">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
          <RefreshCw
            className="h-4 w-4 animate-spin text-indigo-600"
            aria-hidden="true"
          />
          Loading Customer Portal...
        </div>
      </div>
    );
  }

  return (
    <main className="flex min-h-screen flex-col justify-center bg-[#FAFAFB] px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="flex items-center justify-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-500/20">
            <Cloud className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <span className="text-xl font-bold tracking-tight text-slate-900">
              WPCloud
            </span>
            <span className="ml-2 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-600/15">
              Customer Portal
            </span>
          </div>
        </div>

        <h1 className="mt-6 text-center text-2xl font-semibold tracking-tight text-slate-900">
          Sign in to your hosting account
        </h1>
        <p className="mt-1.5 text-center text-sm text-slate-500">
          Manage your WordPress websites, SSL certificates, email mailboxes, and
          storage quota.
        </p>

        <div className="mt-7 rounded-2xl border border-slate-200/80 bg-white p-7 shadow-sm">
          {blockNotice && (
            <div
              role="alert"
              className={`mb-5 rounded-xl border px-4 py-3.5 text-xs ${
                blockNotice.reason === "expired"
                  ? "border-amber-300 bg-amber-50 text-amber-950"
                  : "border-rose-300 bg-rose-50 text-rose-950"
              }`}
            >
              <div className="flex items-start gap-2.5">
                {blockNotice.reason === "expired" ? (
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                    aria-hidden="true"
                  />
                ) : (
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                    aria-hidden="true"
                  />
                )}
                <div className="space-y-1">
                  <div className="font-bold">
                    {blockNotice.reason === "expired"
                      ? "Annual Plan Renewal Required"
                      : "Account Suspended"}
                  </div>
                  <p className="leading-relaxed">{blockNotice.message}</p>
                  <p
                    className={`leading-relaxed ${
                      blockNotice.reason === "expired"
                        ? "text-amber-800"
                        : "text-rose-800"
                    }`}
                  >
                    {blockNotice.reason === "expired"
                      ? "Your websites and mailbox data remain safely preserved. Please contact your hosting administrator to renew your plan and complete payment."
                      : "Please contact your hosting administrator for assistance restoring access to your account."}
                  </p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="wpcloud-portal-email"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Email Address
              </label>
              <input
                id="wpcloud-portal-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                placeholder="alice@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="wpcloud-portal-password"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  Password
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
                >
                  {showPassword ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> Hide
                      password
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Show
                      password
                    </>
                  )}
                </button>
              </div>
              <input
                id="wpcloud-portal-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                enterKeyHint="done"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
              <div className="mt-2 flex justify-end">
                <Link
                  href="/forgot-password"
                  className="text-xs font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              {loading ? "Signing in..." : "Sign In"}
            </button>
          </form>
        </div>

        <div className="mt-6 grid grid-cols-3 gap-2 text-center text-[11px] text-slate-500">
          <div className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/60 bg-white px-2.5 py-2">
            <Globe className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            <span>WordPress + SSL</span>
          </div>
          <div className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/60 bg-white px-2.5 py-2">
            <Mail className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
            <span>Domain Webmail</span>
          </div>
          <div className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/60 bg-white px-2.5 py-2">
            <HardDrive
              className="h-3.5 w-3.5 text-emerald-600"
              aria-hidden="true"
            />
            <span>Quota &amp; Backups</span>
          </div>
        </div>
      </div>
    </main>
  );
}
