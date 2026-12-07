"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Palette,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
} from "lucide-react";

interface RichTextEditorProps {
  /** Key that resets editor contents when switching drafts/replies */
  editorKey: string;
  initialHtml: string;
  placeholder?: string;
  minHeightClass?: string;
  onChange: (html: string, plainText: string) => void;
  onShortcutSend?: () => void;
}

const TEXT_COLORS = [
  "#0f172a",
  "#475569",
  "#dc2626",
  "#ea580c",
  "#16a34a",
  "#2563eb",
  "#4f46e5",
  "#9333ea",
];

const HIGHLIGHT_COLORS = [
  "transparent",
  "#fef08a",
  "#bbf7d0",
  "#bfdbfe",
  "#fbcfe8",
  "#fed7aa",
  "#e2e8f0",
];

export function RichTextEditor({
  editorKey,
  initialHtml,
  placeholder = "Write your message...",
  minHeightClass = "min-h-[210px]",
  onChange,
  onShortcutSend,
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const [isEmpty, setIsEmpty] = useState(!initialHtml);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [showTextColor, setShowTextColor] = useState(false);
  const [showHighlight, setShowHighlight] = useState(false);

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = initialHtml || "";
    const text = (el.innerText || "").trim();
    setIsEmpty(text.length === 0 && !/<(?:img|hr|table)/i.test(el.innerHTML));
  }, [editorKey, initialHtml]);

  function syncValue() {
    const el = editorRef.current;
    if (!el) return;
    const html = el.innerHTML;
    const text = el.innerText || "";
    setIsEmpty(text.trim().length === 0 && !/<(?:img|hr|table)/i.test(html));
    onChange(html, text);
  }

  function saveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (editorRef.current?.contains(range.commonAncestorContainer)) {
        savedRangeRef.current = range.cloneRange();
      }
    }
  }

  function restoreSelection() {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (sel && savedRangeRef.current) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
  }

  function exec(command: string, value?: string) {
    restoreSelection();
    try {
      document.execCommand(command, false, value);
    } catch {
      // ignore unsupported command
    }
    saveSelection();
    syncValue();
  }

  function handleInsertLink(e: React.FormEvent) {
    e.preventDefault();
    const clean = linkUrl.trim();
    if (!clean || /^javascript:/i.test(clean)) {
      setShowLinkInput(false);
      return;
    }
    const href = /^(?:https?:|mailto:|tel:)/i.test(clean)
      ? clean
      : `https://${clean}`;
    exec("createLink", href);
    setShowLinkInput(false);
    setLinkUrl("https://");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && onShortcutSend) {
      e.preventDefault();
      onShortcutSend();
    }
  }

  const btnClass =
    "inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40";

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10">
      {/* Formatting Toolbar */}
      <div
        role="toolbar"
        aria-label="Message formatting"
        className="flex flex-wrap items-center gap-0.5 border-b border-slate-100 bg-slate-50/90 px-2 py-1.5"
      >
        <button
          type="button"
          title="Undo"
          aria-label="Undo"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("undo");
          }}
          className={btnClass}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Redo"
          aria-label="Redo"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("redo");
          }}
          className={btnClass}
        >
          <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />

        <select
          aria-label="Text size"
          defaultValue="3"
          onChange={(e) => {
            exec("fontSize", e.target.value);
          }}
          className="h-7 rounded-md border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-700 focus:border-indigo-400 focus:outline-none"
        >
          <option value="2">Small</option>
          <option value="3">Normal</option>
          <option value="4">Large</option>
          <option value="5">Huge</option>
        </select>

        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />

        <button
          type="button"
          title="Bold (Ctrl+B)"
          aria-label="Bold"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("bold");
          }}
          className={btnClass}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Italic (Ctrl+I)"
          aria-label="Italic"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("italic");
          }}
          className={btnClass}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Underline (Ctrl+U)"
          aria-label="Underline"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("underline");
          }}
          className={btnClass}
        >
          <Underline className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Strikethrough"
          aria-label="Strikethrough"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("strikeThrough");
          }}
          className={btnClass}
        >
          <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {/* Text Color */}
        <div className="relative">
          <button
            type="button"
            title="Text color"
            aria-label="Text color"
            onMouseDown={(e) => {
              e.preventDefault();
              saveSelection();
              setShowTextColor((prev) => !prev);
              setShowHighlight(false);
              setShowLinkInput(false);
            }}
            className={btnClass}
          >
            <Palette className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {showTextColor && (
            <div className="absolute left-0 top-8 z-30 flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
              {TEXT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  title={color}
                  aria-label={`Set text color ${color}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec("foreColor", color);
                    setShowTextColor(false);
                  }}
                  style={{ backgroundColor: color }}
                  className="h-5 w-5 rounded-full border border-slate-200 transition hover:scale-110"
                />
              ))}
            </div>
          )}
        </div>

        {/* Highlight Color */}
        <div className="relative">
          <button
            type="button"
            title="Highlight color"
            aria-label="Highlight color"
            onMouseDown={(e) => {
              e.preventDefault();
              saveSelection();
              setShowHighlight((prev) => !prev);
              setShowTextColor(false);
              setShowLinkInput(false);
            }}
            className={btnClass}
          >
            <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {showHighlight && (
            <div className="absolute left-0 top-8 z-30 flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
              {HIGHLIGHT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  title={color === "transparent" ? "No highlight" : color}
                  aria-label={`Set highlight ${color}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec("hiliteColor", color);
                    setShowHighlight(false);
                  }}
                  style={{
                    backgroundColor: color === "transparent" ? "#ffffff" : color,
                  }}
                  className="h-5 w-5 rounded-full border border-slate-300 transition hover:scale-110"
                />
              ))}
            </div>
          )}
        </div>

        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />

        <button
          type="button"
          title="Bulleted list"
          aria-label="Bulleted list"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("insertUnorderedList");
          }}
          className={btnClass}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Numbered list"
          aria-label="Numbered list"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("insertOrderedList");
          }}
          className={btnClass}
        >
          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Quote"
          aria-label="Quote"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("formatBlock", "BLOCKQUOTE");
          }}
          className={btnClass}
        >
          <Quote className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />

        <button
          type="button"
          title="Align left"
          aria-label="Align left"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("justifyLeft");
          }}
          className={btnClass}
        >
          <AlignLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Align center"
          aria-label="Align center"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("justifyCenter");
          }}
          className={btnClass}
        >
          <AlignCenter className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Align right"
          aria-label="Align right"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("justifyRight");
          }}
          className={btnClass}
        >
          <AlignRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />

        <button
          type="button"
          title="Insert link"
          aria-label="Insert link"
          onMouseDown={(e) => {
            e.preventDefault();
            saveSelection();
            setShowLinkInput((prev) => !prev);
            setShowTextColor(false);
            setShowHighlight(false);
          }}
          className={btnClass}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Clear formatting"
          aria-label="Clear formatting"
          onMouseDown={(e) => {
            e.preventDefault();
            exec("removeFormat");
          }}
          className={btnClass}
        >
          <RemoveFormatting className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Inline Link Popover Bar */}
      {showLinkInput && (
        <form
          onSubmit={handleInsertLink}
          className="flex items-center gap-2 border-b border-slate-100 bg-indigo-50/50 px-3 py-1.5"
        >
          <input
            type="url"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://example.com"
            autoFocus
            className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-400 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
          >
            Apply Link
          </button>
          <button
            type="button"
            onClick={() => setShowLinkInput(false)}
            className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Editable Content Area */}
      <div className="relative flex-1 overflow-y-auto">
        {isEmpty && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-3.5 top-3 text-sm text-slate-400"
          >
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Email body"
          onInput={syncValue}
          onBlur={saveSelection}
          onKeyUp={saveSelection}
          onMouseUp={saveSelection}
          onKeyDown={handleKeyDown}
          className={`${minHeightClass} w-full px-3.5 py-3 text-sm leading-relaxed text-slate-900 focus:outline-none [&_a]:text-indigo-600 [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_blockquote]:text-slate-600 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5`}
        />
      </div>
    </div>
  );
}

