"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Mail,
} from "lucide-react";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sentMessage, setSentMessage] = useState("");
  const [notConfiguredMessage, setNotConfiguredMessage] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setSentMessage("");
    setNotConfiguredMessage("");

    try {
      const res = await fetch("/api/auth/reset-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      const data = await res.json();

      if (res.status === 503) {
        setNotConfiguredMessage(
          data.message ||
            data.error ||
            "Outbound email is not configured on this server. Please contact your hosting administrator for a password reset link."
        );
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || "Unable to submit password reset request");
      }

      setSentMessage(
        data.message ||
          "If an account exists for that email, a password reset link has been sent."
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to submit password reset request"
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
          Reset your password
        </h1>
        <p className="mt-1.5 text-center text-sm text-slate-500">
          Enter your account email address to receive a one-time password reset
          link.
        </p>

        <div className="mt-7 rounded-2xl border border-slate-200/80 bg-white p-7 shadow-sm">
          {sentMessage && (
            <div
              role="status"
              className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3.5 text-xs text-emerald-950"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <div className="font-semibold text-emerald-900">
                    Check your inbox
                  </div>
                  <p className="leading-relaxed">{sentMessage}</p>
                  <p className="text-emerald-800">
                    The reset link expires in 1 hour.
                  </p>
                </div>
              </div>
            </div>
          )}

          {notConfiguredMessage && (
            <div
              role="status"
              className="mb-5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-xs text-amber-950"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <div className="font-semibold text-amber-900">
                    Contact Your Hosting Administrator
                  </div>
                  <p className="leading-relaxed">{notConfiguredMessage}</p>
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
                htmlFor="wpcloud-forgot-email"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Account Email Address
              </label>
              <input
                id="wpcloud-forgot-email"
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

            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60"
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              {loading ? "Sending Reset Link..." : "Send Reset Link"}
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
        </div>
      </div>
    </main>
  );
}
