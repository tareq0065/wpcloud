"use client";

import React, { useEffect, useRef } from "react";
import { RefreshCw } from "lucide-react";

export interface InfiniteScrollSentinelProps {
  /** Whether more items remain to be loaded. */
  hasMore: boolean;
  /** Whether a page request is currently in flight. */
  loading: boolean;
  /** Callback fired when the sentinel enters the scroll root margin. */
  onLoadMore: () => void | Promise<void>;
  /** Optional scrollable container ref. Omit to observe against the viewport. */
  rootRef?: React.RefObject<HTMLElement | null>;
  /** Distance before the bottom edge to pre-fetch the next page. */
  rootMargin?: string;
  /** Label shown while fetching the next page. */
  loadingLabel?: string;
  /** Label shown on the manual fallback button when idle with more items. */
  loadMoreLabel?: string;
  /** Optional label shown once all items have been loaded. */
  endLabel?: string;
  /** Optional extra CSS classes for the wrapper. */
  className?: string;
}

/**
 * Reusable IntersectionObserver sentinel for infinite scrolling inside either
 * an overflow container (`rootRef`) or the browser viewport.
 */
export function InfiniteScrollSentinel({
  hasMore,
  loading,
  onLoadMore,
  rootRef,
  rootMargin = "220px",
  loadingLabel = "Loading more...",
  loadMoreLabel = "Load more",
  endLabel,
  className = "",
}: InfiniteScrollSentinelProps) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  const triggeredRef = useRef(false);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    if (!loading) {
      triggeredRef.current = false;
    }
  }, [loading, hasMore]);

  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || !hasMore || loading) return;

    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const isVisible = entries.some((entry) => entry.isIntersecting);
        if (isVisible && !triggeredRef.current) {
          triggeredRef.current = true;
          void onLoadMoreRef.current();
        }
      },
      {
        root: rootRef?.current ?? null,
        rootMargin,
        threshold: 0.01,
      }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loading, rootRef, rootMargin]);

  if (!hasMore && !loading && !endLabel) {
    return null;
  }

  return (
    <div
      ref={sentinelRef}
      className={`flex items-center justify-center py-3 text-[11px] text-slate-400 ${className}`}
    >
      {loading ? (
        <span className="inline-flex items-center gap-1.5 font-medium text-indigo-600">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          {loadingLabel}
        </span>
      ) : hasMore ? (
        <button
          type="button"
          onClick={() => {
            if (!triggeredRef.current) {
              triggeredRef.current = true;
              void onLoadMoreRef.current();
            }
          }}
          className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] font-semibold text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
        >
          {loadMoreLabel}
        </button>
      ) : endLabel ? (
        <span>{endLabel}</span>
      ) : null}
    </div>
  );
}

