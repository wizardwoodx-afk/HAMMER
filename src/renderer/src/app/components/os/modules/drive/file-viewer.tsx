"use client";

/* ============================================================================
   DRIVE module — the file viewer
   ----------------------------------------------------------------------------
   One viewer for both sources. It renders only what the app actually has:
   UTF-8 text through the content renderers, base64 bytes as an honest
   no-preview state, and a clear reason when a source provides metadata only.
   Copy path prefers the real disk path; Download revokes its object URL
   after the click has been dispatched, not before.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, Copy, Download } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { formatBytes, formatDate, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { FileContent } from "./viewers";
import { NoPreview } from "./file-previews";
import { AgentFace } from "@/components/os/modules/session/agent-face";

export interface ViewerFile {
  id: string;
  name: string;
  /** human path shown under the title (real disk path for local files) */
  path: string;
  /** absolute path on this computer, when the file is local */
  diskPath?: string;
  language?: string;
  sizeBytes?: number;
  updatedAt?: string;
  /** UTF-8 text, when the app has it */
  content?: string;
  /** base64 bytes, when a binary file was actually read */
  base64?: string;
  /** why there is no preview, when there is none */
  unavailableReason?: string;
  agent?: OsAgent;
}

function mimeFor(language?: string): string {
  switch (language) {
    case "markdown":
    case "md":
      return "text/markdown;charset=utf-8";
    case "csv":
      return "text/csv;charset=utf-8";
    case "tsv":
      return "text/tab-separated-values;charset=utf-8";
    case "json":
      return "application/json;charset=utf-8";
    case "yaml":
    case "yml":
      return "text/yaml;charset=utf-8";
    default:
      return "text/plain;charset=utf-8";
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function FileViewer({
  file,
  onClose,
}: {
  file: ViewerFile;
  onClose?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );
  const language = file.language ?? "text";
  const hasContent = file.content != null;
  const hasBytes = hasContent || file.base64 != null;
  const path = file.diskPath ?? file.path;

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      toast("Path copied", { description: path });
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Copy failed", { description: "Clipboard access was blocked." });
    }
  };

  const download = () => {
    if (!hasBytes) {
      toast("Nothing to download", {
        description: `${file.name} has no readable content in the app.`,
      });
      return;
    }
    try {
      const blob = hasContent
        ? new Blob([file.content ?? ""], { type: mimeFor(language) })
        : (() => {
            const bytes = base64ToBytes(file.base64 ?? "");
            const buffer = bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            ) as ArrayBuffer;
            return new Blob([buffer], { type: "application/octet-stream" });
          })();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      /* the click only queues the download — revoking in the same tick can
         cancel it, so the URL is released on the next turn */
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("Download started", { description: `${file.name} · ${formatBytes(blob.size)}` });
    } catch {
      toast.error("Download failed", { description: "The file could not be staged." });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ——— header ——— */}
      <div className="shrink-0 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to files"
              className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border bg-card text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          )}
          <h2 className="min-w-0 truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            {file.name}
          </h2>
          <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
            {language}
          </span>

          <span className="hidden items-center gap-2.5 text-[length:var(--t-12)] tabular-nums text-muted-foreground sm:flex">
            {file.sizeBytes != null && <span>{formatBytes(file.sizeBytes)}</span>}
            {file.updatedAt && (
              <>
                <span aria-hidden>·</span>
                <span title={formatDate(file.updatedAt)}>{timeAgo(file.updatedAt)}</span>
              </>
            )}
          </span>

          {file.agent && (
            <span className="flex items-center gap-1.5">
              <AgentFace agent={file.agent} size={18} />
              <span className="max-w-28 truncate text-[length:var(--t-12)] text-muted-foreground">
                {file.agent.name}
              </span>
            </span>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            <ViewerAction onClick={copyPath} label="Copy path">
              <Copy className={cn("size-3.5", copied && "text-success")} strokeWidth={1.7} aria-hidden />
              {copied ? "Copied" : "Copy path"}
            </ViewerAction>
            <ViewerAction
              onClick={download}
              label="Download"
              disabled={!hasBytes}
              title={hasBytes ? undefined : "No readable content to download"}
            >
              <Download className="size-3.5" strokeWidth={1.7} aria-hidden />
              Download
            </ViewerAction>
          </div>
        </div>
        <p className="mt-1.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
          {path}
        </p>
      </div>

      {/* ——— content: real bytes or an honest no-preview state ——— */}
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        {hasContent ? (
          <FileContent content={file.content ?? ""} language={language} name={file.name} />
        ) : (
          <NoPreview
            name={file.name}
            sizeBytes={file.sizeBytes}
            updatedAt={file.updatedAt}
            language={language}
            agentName={file.agent?.name}
            reason={
              file.unavailableReason ??
              (file.base64 != null
                ? "the bytes are binary, so the app cannot render them as text."
                : "the content was not provided by this source.")
            }
          />
        )}
      </div>
    </div>
  );
}

function ViewerAction({
  onClick,
  label,
  title,
  disabled,
  children,
}: {
  onClick: () => void;
  label: string;
  title?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title}
      aria-disabled={disabled || undefined}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out active:scale-[0.97]",
        "hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        disabled && "cursor-not-allowed opacity-50 hover:bg-card hover:text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}
