"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { RichTextEditor } from "./RichTextEditor";

export interface ComposeDraftState {
  key: string;
  mode: "new" | "reply" | "reply_all" | "forward" | "draft";
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  replyFolder?: string;
  replyId?: string;
  draftId?: string;
}

interface WebmailComposerProps {
  variant: "floating" | "inline";
  draft: ComposeDraftState;
  canSendSmtp: boolean;
  onSend: (payload: {
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    text: string;
    files: File[];
    inReplyTo?: string;
    references?: string;
    replyFolder?: string;
    replyId?: string;
    draftId?: string;
  }) => Promise<void>;
  onSaveDraft: (payload: {
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    text: string;
    files: File[];
    inReplyTo?: string;
    references?: string;
    existingDraftId?: string;
  }) => Promise<string | null>;
  onDiscard: (draftId?: string) => Promise<void> | void;
  onClose: () => void;
  onPopOut?: (current: ComposeDraftState) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WebmailComposer({
  variant,
  draft,
  canSendSmtp,
  onSend,
  onSaveDraft,
  onDiscard,
  onClose,
  onPopOut,
}: WebmailComposerProps) {
  const [to, setTo] = useState(draft.to);
  const [cc, setCc] = useState(draft.cc);
  const [bcc, setBcc] = useState(draft.bcc);
  const [showCc, setShowCc] = useState(Boolean(draft.cc));
  const [showBcc, setShowBcc] = useState(Boolean(draft.bcc));
  const [subject, setSubject] = useState(draft.subject);
  const [html, setHtml] = useState(draft.html);
  const [text, setText] = useState(draft.text);
  const [files, setFiles] = useState<File[]>([]);
  const [currentDraftId, setCurrentDraftId] = useState<string | undefined>(
    draft.draftId
  );

  const [minimized, setMinimized] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string>("");
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setTo(draft.to);
    setCc(draft.cc);
    setBcc(draft.bcc);
    setShowCc(Boolean(draft.cc));
    setShowBcc(Boolean(draft.bcc));
    setSubject(draft.subject);
    setHtml(draft.html);
    setText(draft.text);
    setFiles([]);
    setCurrentDraftId(draft.draftId);
    setDraftSavedAt("");
    setError("");
    setMinimized(false);
  }, [draft]);

  function handleAddFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files || []);
    if (picked.length > 0) {
      setFiles((prev) => [...prev, ...picked]);
    }
    e.target.value = "";
  }

  function removeFile(idx: number) {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  async function triggerSaveDraft(silent = false): Promise<string | null> {
    if (!to.trim() && !cc.trim() && !bcc.trim() && !subject.trim() && !text.trim() && files.length === 0) {
      return currentDraftId || null;
    }
    setSavingDraft(true);
    if (!silent) setError("");
    try {
      const savedId = await onSaveDraft({
        to,
        cc,
        bcc,
        subject,
        html,
        text,
        files,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
        existingDraftId: currentDraftId,
      });
      if (savedId) {
        setCurrentDraftId(savedId);
        setDraftSavedAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        );
      }
      return savedId;
    } catch (err: unknown) {
      if (!silent) {
        setError(err instanceof Error ? err.message : "Failed to save draft");
      }
      return null;
    } finally {
      setSavingDraft(false);
    }
  }

  async function triggerSend() {
    setError("");
    if (!to.trim() && !cc.trim() && !bcc.trim()) {
      setError("Please add at least one recipient.");
      return;
    }
    if (!subject.trim()) {
      setError("Please add a subject line.");
      return;
    }
    setSending(true);
    try {
      await onSend({
        to,
        cc,
        bcc,
        subject,
        html,
        text,
        files,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
        replyFolder: draft.replyFolder,
        replyId: draft.replyId,
        draftId: currentDraftId,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send email");
    } finally {
      setSending(false);
    }
  }

  async function handleCloseWithAutoSave() {
    if (to.trim() || subject.trim() || text.trim() || files.length > 0) {
      await triggerSaveDraft(true);
    }
    onClose();
  }

  const titleLabel =
    draft.mode === "reply"
      ? "Reply"
      : draft.mode === "reply_all"
        ? "Reply All"
        : draft.mode === "forward"
          ? "Forward"
          : draft.mode === "draft"
            ? "Edit Draft"
            : "New Message";

  const bodyContent = (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="divide-y divide-slate-100 border-b border-slate-100 px-4">
        {/* To */}
        <div className="flex items-center gap-2 py-2 text-xs">
          <label
            htmlFor={`compose-to-${draft.key}`}
            className="w-12 shrink-0 font-medium text-slate-500"
          >
            To
          </label>
          <input
            id={`compose-to-${draft.key}`}
            type="text"
            spellCheck={false}
            placeholder="recipient@example.com (comma separated)"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 focus:outline-none"
          />
          <div className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-slate-500">
            {!showCc && (
              <button
                type="button"
                onClick={() => setShowCc(true)}
                className="rounded px-1.5 py-0.5 hover:bg-slate-100 hover:text-slate-900"
              >
                Cc
              </button>
            )}
            {!showBcc && (
              <button
                type="button"
                onClick={() => setShowBcc(true)}
                className="rounded px-1.5 py-0.5 hover:bg-slate-100 hover:text-slate-900"
              >
                Bcc
              </button>
            )}
          </div>
        </div>

        {showCc && (
          <div className="flex items-center gap-2 py-2 text-xs">
            <label
              htmlFor={`compose-cc-${draft.key}`}
              className="w-12 shrink-0 font-medium text-slate-500"
            >
              Cc
            </label>
            <input
              id={`compose-cc-${draft.key}`}
              type="text"
              spellCheck={false}
              placeholder="cc@example.com"
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 focus:outline-none"
            />
          </div>
        )}

        {showBcc && (
          <div className="flex items-center gap-2 py-2 text-xs">
            <label
              htmlFor={`compose-bcc-${draft.key}`}
              className="w-12 shrink-0 font-medium text-slate-500"
            >
              Bcc
            </label>
            <input
              id={`compose-bcc-${draft.key}`}
              type="text"
              spellCheck={false}
              placeholder="bcc@example.com"
              value={bcc}
              onChange={(e) => setBcc(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 focus:outline-none"
            />
          </div>
        )}

        {/* Subject */}
        <div className="flex items-center gap-2 py-2 text-xs">
          <label
            htmlFor={`compose-subj-${draft.key}`}
            className="w-12 shrink-0 font-medium text-slate-500"
          >
            Subject
          </label>
          <input
            id={`compose-subj-${draft.key}`}
            type="text"
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs font-medium text-slate-900 focus:outline-none"
          />
        </div>
      </div>

      {/* Rich Text Editor */}
      <div className="flex flex-1 flex-col overflow-hidden p-3">
        <RichTextEditor
          editorKey={draft.key}
          initialHtml={draft.html}
          minHeightClass={
            variant === "inline"
              ? "min-h-[160px] max-h-[340px]"
              : expanded
                ? "min-h-[380px] max-h-[60vh]"
                : "min-h-[220px] max-h-[360px]"
          }
          onChange={(nextHtml, nextText) => {
            setHtml(nextHtml);
            setText(nextText);
          }}
          onShortcutSend={() => void triggerSend()}
        />

        {/* Attached Files List */}
        {files.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {files.map((f, idx) => (
              <span
                key={`${f.name}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700"
              >
                <Paperclip className="h-3 w-3 text-indigo-600" aria-hidden="true" />
                <span className="max-w-[160px] truncate">{f.name}</span>
                <span className="text-slate-400">({formatBytes(f.size)})</span>
                <button
                  type="button"
                  onClick={() => removeFile(idx)}
                  aria-label={`Remove ${f.name}`}
                  className="ml-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={sending}
            onClick={() => void triggerSend()}
            title="Send (Ctrl+Enter)"
            className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-60"
          >
            {sending ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {sending ? "Sending..." : "Send"}
          </button>

          <button
            type="button"
            disabled={savingDraft}
            onClick={() => void triggerSaveDraft(false)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            {savingDraft ? "Saving..." : "Save Draft"}
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={handleAddFiles}
            className="hidden"
          />
          <button
            type="button"
            title="Attach files"
            aria-label="Attach files"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
          >
            <Paperclip className="h-4 w-4" aria-hidden="true" />
          </button>

          {draftSavedAt && (
            <span className="text-[11px] font-medium text-emerald-700">
              Draft saved {draftSavedAt}
            </span>
          )}
          {!canSendSmtp && (
            <span className="text-[11px] font-medium text-amber-700">
              SMTP relay/Postfix inactive
            </span>
          )}
        </div>

        <button
          type="button"
          title="Discard draft"
          aria-label="Discard draft"
          onClick={() => void onDiscard(currentDraftId)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition hover:bg-rose-50 hover:text-rose-600"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  if (variant === "inline") {
    return (
      <div className="mt-5 overflow-hidden rounded-2xl border border-indigo-200/90 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/90 px-4 py-2.5">
          <span className="text-xs font-semibold text-slate-800">
            {titleLabel}
          </span>
          <div className="flex items-center gap-1">
            {onPopOut && (
              <button
                type="button"
                title="Pop out to floating composer"
                aria-label="Pop out to floating composer"
                onClick={() =>
                  onPopOut({
                    ...draft,
                    to,
                    cc,
                    bcc,
                    subject,
                    html,
                    text,
                    draftId: currentDraftId,
                  })
                }
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              title="Close & save draft"
              aria-label="Close reply"
              onClick={() => void handleCloseWithAutoSave()}
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        {bodyContent}
      </div>
    );
  }

  // Gmail-style bottom-right floating compose window (or centered expanded modal)
  return (
    <div
      className={
        expanded
          ? "fixed inset-4 z-50 mx-auto my-auto flex max-h-[88vh] max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
          : "fixed bottom-0 right-4 z-50 flex w-[min(560px,calc(100vw-2rem))] flex-col overflow-hidden rounded-t-2xl border border-b-0 border-slate-200 bg-white shadow-2xl"
      }
    >
      <div className="flex items-center justify-between bg-slate-900 px-4 py-2.5 text-white">
        <button
          type="button"
          onClick={() => minimized && setMinimized(false)}
          className="truncate text-left text-xs font-semibold"
        >
          {subject.trim() ? `${titleLabel}: ${subject}` : titleLabel}
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title={minimized ? "Restore" : "Minimize"}
            aria-label={minimized ? "Restore composer" : "Minimize composer"}
            onClick={() => {
              setMinimized((prev) => !prev);
              setExpanded(false);
            }}
            className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={expanded ? "Exit full screen" : "Full screen"}
            aria-label={expanded ? "Exit full screen" : "Expand composer"}
            onClick={() => {
              setMinimized(false);
              setExpanded((prev) => !prev);
            }}
            className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            {expanded ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            title="Save draft & close"
            aria-label="Save draft and close"
            onClick={() => void handleCloseWithAutoSave()}
            className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {!minimized && bodyContent}
    </div>
  );
}

