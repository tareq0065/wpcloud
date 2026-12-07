"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
} from "lucide-react";

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const token = (searchParams.get("token") || "").trim();

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!token) {
      setError("Password reset token is missing from the link.");
      return;
    }
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to reset password");
      }
      setNewPassword("");
      setConfirmPassword("");
      setSuccessMessage(
        data.message || "Your password has been updated. You can now sign in."
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to reset password"
      );
    } finally {
      setLoading(false);
    }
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
          Choose a new password
        </h1>
        <p className="mt-1.5 text-center text-sm text-slate-500">
          Set a new password of at least 8 characters for your hosting account.
        </p>

        <div className="mt-7 rounded-2xl border border-slate-200/80 bg-white p-7 shadow-sm">
          {successMessage ? (
            <div className="space-y-5 text-center">
              <div
                role="status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-left text-xs text-emerald-950"
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <div>
                    <div className="font-semibold text-emerald-900">
                      Password Updated
                    </div>
                    <p className="mt-1 leading-relaxed">{successMessage}</p>
                  </div>
                </div>
              </div>

              <Link
                href="/login"
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500"
              >
                Sign In
              </Link>
            </div>
          ) : !token ? (
            <div className="space-y-5">
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <div className="font-semibold text-amber-900">
                      Invalid or Missing Reset Link
                    </div>
                    <p className="leading-relaxed">
                      This password reset URL is missing its security token.
                      Request a fresh reset link or ask your hosting
                      administrator to generate a new one.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-600"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back to Sign In
                </Link>
                <Link
                  href="/forgot-password"
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Request Reset Link
                </Link>
              </div>
            </div>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700"
                >
                  <div>{error}</div>
                  <Link
                    href="/forgot-password"
                    className="mt-1.5 inline-block font-semibold text-rose-800 underline hover:text-rose-900"
                  >
                    Request a new reset link
                  </Link>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="wpcloud-reset-new"
                      className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                    >
                      New Password (min 8 chars)
                    </label>
                    <button
                      type="button"
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
                    >
                      {showPassword ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                          Hide
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                          Show
                        </>
                      )}
                    </button>
                  </div>
                  <input
                    id="wpcloud-reset-new"
                    name="newPassword"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="wpcloud-reset-confirm"
                    className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                  >
                    Confirm New Password
                  </label>
                  <input
                    id="wpcloud-reset-confirm"
                    name="confirmPassword"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60"
                >
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  {loading ? "Updating Password..." : "Update Password"}
                </button>
              </form>

              <div className="mt-6 border-t border-slate-100 pt-4 text-center">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 transition hover:text-indigo-600"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back to Sign In
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#FAFAFB]">
          <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
            <RefreshCw
              className="h-4 w-4 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            Loading password reset...
          </div>
        </div>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}
