"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue>({
  notify: () => {
    // Graceful no-op outside ToastProvider
  },
});

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

export function ToastProvider({
  children,
  position = "bottom-right",
}: {
  children: React.ReactNode;
  position?: "bottom-right" | "bottom-left";
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const dismiss = useCallback((id: number) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const scheduleDismiss = useCallback(
    (id: number, delayMs = 5000) => {
      const existing = timersRef.current.get(id);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        dismiss(id);
      }, delayMs);
      timersRef.current.set(id, timer);
    },
    [dismiss]
  );

  const pauseDismiss = useCallback((id: number) => {
    const existing = timersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
  }, []);

  const notify = useCallback(
    (message: string, tone: ToastTone = "success") => {
      const id = nextIdRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      scheduleDismiss(id, tone === "error" ? 6500 : 4800);
    },
    [scheduleDismiss]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}

      <div
        role="region"
        aria-label="Notifications"
        className={`pointer-events-none fixed bottom-4 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2 ${
          position === "bottom-left" ? "left-4" : "right-4"
        }`}
      >
        {toasts.map((toast) => {
          const isError = toast.tone === "error";
          const isInfo = toast.tone === "info";
          return (
            <div
              key={toast.id}
              role="status"
              aria-live={isError ? "assertive" : "polite"}
              onMouseEnter={() => pauseDismiss(toast.id)}
              onMouseLeave={() => scheduleDismiss(toast.id, 3000)}
              onFocus={() => pauseDismiss(toast.id)}
              onBlur={() => scheduleDismiss(toast.id, 3000)}
              className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 text-xs font-medium shadow-lg backdrop-blur-sm transition ${
                isError
                  ? "border-rose-200 bg-rose-950 text-rose-50"
                  : isInfo
                    ? "border-slate-700 bg-slate-900 text-slate-100"
                    : "border-emerald-800/40 bg-slate-900 text-white"
              }`}
            >
              {isError ? (
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-rose-400"
                  aria-hidden="true"
                />
              ) : isInfo ? (
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                  aria-hidden="true"
                />
              )}
              <span className="flex-1 leading-relaxed">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="rounded-md p-0.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

