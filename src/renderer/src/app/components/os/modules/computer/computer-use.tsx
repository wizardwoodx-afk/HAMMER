"use client";

/* ============================================================================
   COMPUTER module — computer use
   ----------------------------------------------------------------------------
   The real desktop surface this build can honestly show: whether computer use
   is enabled for the workspace, an actual screenshot of the screen taken
   through the existing screen-capture bridge, and the captures the agent's
   computer_screenshot tool already left in the active task's workspace.
   No fake windows, no invented clicks: when the backend has computer use off,
   this says so; when a capture is denied, the permission hint from main is
   shown as-is.
   ========================================================================= */

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { Monitor, RefreshCw, ShieldAlert } from '@/components/ui/icons';
import type { AttachmentRef, ExplorerEntry } from "@shared/types";
import { cn } from "@/lib/utils";

type Status = "loading" | "enabled" | "disabled" | "unknown";

interface Preview {
  label: string;
  src: string | null;
  at: string;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function imageMime(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return IMAGE_MIME[ext] ?? "application/octet-stream";
}

/** Read a capture back as a data URL when the chip thumbnail is absent. */
async function previewSource(ref: AttachmentRef, taskId?: string | null): Promise<string | null> {
  if (ref.previewDataUrl) return ref.previewDataUrl;
  if (!taskId || !ref.mimeType?.startsWith("image/")) return null;
  const relPath = ref.relPath ?? (ref.path.includes("attachments") ? `attachments/${ref.name}` : null);
  if (!relPath) return null;
  try {
    const file = await window.selfimpulse.readWorkspaceFile(taskId, relPath);
    return file.encoding === "base64" ? `data:${ref.mimeType};base64,${file.content}` : null;
  } catch {
    return null;
  }
}

export function ComputerUsePanel({
  taskId,
  className,
}: {
  /** task whose workspace holds the captures; absent → temporary staging */
  taskId?: string | null;
  className?: string;
}): JSX.Element {
  const [status, setStatus] = useState<Status>("loading");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [recent, setRecent] = useState<ExplorerEntry[]>([]);
  const [reading, setReading] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* a slow read must never land in a newer session's panel */
  const sessionRef = useRef(taskId);
  sessionRef.current = taskId;

  useEffect(() => {
    let cancelled = false;
    const bridge = window.selfimpulse;
    if (!bridge) {
      setStatus("unknown");
      return;
    }
    void bridge
      .getSettings()
      .then((settings) => {
        if (cancelled) return;
        const backend = settings?.backend;
        setStatus(backend ? (backend.computerUse ? "enabled" : "disabled") : "unknown");
      })
      .catch(() => {
        if (!cancelled) setStatus("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* the captures the agent already made in this task: computer/screen-*.png */
  useEffect(() => {
    setPreview(null);
    setRecent([]);
    const bridge = window.selfimpulse;
    if (!taskId || !bridge) return;
    let cancelled = false;
    void bridge
      .listDirectory(taskId, "computer")
      .then((listing) => {
        if (cancelled) return;
        setRecent(
          listing.entries
            .filter((entry) => entry.kind === "file" && entry.fileKind === "image")
            .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
            .slice(0, 6),
        );
      })
      .catch(() => {
        if (!cancelled) setRecent([]);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const openCaptureShot = useCallback(
    async (entry: ExplorerEntry) => {
      const bridge = window.selfimpulse;
      if (!bridge || !taskId) return;
      setReading(entry.name);
      setError(null);
      try {
        const file = await bridge.readWorkspaceFile(taskId, entry.relPath);
        if (sessionRef.current !== taskId) return;
        setPreview({
          label: entry.name,
          src:
            file.encoding === "base64"
              ? `data:${imageMime(entry.name)};base64,${file.content}`
              : null,
          at: entry.modifiedAt,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "The capture could not be read.");
      } finally {
        setReading(null);
      }
    },
    [taskId],
  );

  /* the newest agent capture opens by itself, once */
  const newest = useMemo(() => recent[0], [recent]);
  useEffect(() => {
    if (!newest || preview) return;
    void openCaptureShot(newest);
  }, [newest, openCaptureShot, preview]);

  const capture = useCallback(async () => {
    setCapturing(true);
    setError(null);
    try {
      const api = window.selfimpulse;
      if (!api?.captureScreen) {
        throw new Error("Screen capture is unavailable in this surface.");
      }
      const ref = await api.captureScreen(taskId ?? undefined);
      const src = await previewSource(ref, taskId);
      if (sessionRef.current !== taskId) return;
      setPreview({ label: ref.name, src, at: new Date().toISOString() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Screen capture failed.");
    } finally {
      setCapturing(false);
    }
  }, [taskId]);

  return (
    <section className={cn("panel-surface rounded-xl p-4", className)} aria-label="Computer use">
      <div className="flex flex-wrap items-center gap-2">
        <Monitor className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
        <h2 className="text-[length:var(--t-13)] font-medium text-foreground">Computer use</h2>
        <span
          aria-live="polite"
          className={cn(
            "rounded-[var(--shape-control)] border px-2 py-0.5 font-mono text-[length:var(--t-11)]",
            status === "enabled"
              ? "border-success/30 bg-success/10 text-success"
              : "border-border bg-secondary/60 text-muted-foreground",
          )}
        >
          {status === "loading"
            ? "checking…"
            : status === "enabled"
              ? "enabled"
              : status === "disabled"
                ? "off"
                : "unknown"}
        </span>
      </div>

      {status === "loading" ? (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
          Reading the workspace's computer-use setting…
        </p>
      ) : status !== "enabled" ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-dashed border-border px-3 py-3">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          <div className="min-w-0">
            <p className="text-[length:var(--t-12)] font-medium text-foreground/80">
              {status === "disabled"
                ? "Computer use is off for this workspace."
                : "Computer use could not be checked."}
            </p>
            <p className="mt-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              While it is off, agents cannot see the screen, click or type. You can turn it on in Settings.
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void capture()}
              disabled={capturing}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform",
                capturing ? "cursor-wait opacity-60" : "active:scale-[0.97]",
              )}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
              {capturing ? (
                <LiveWord text="Capturing…" />
              ) : preview ? (
                "Capture again"
              ) : (
                "Capture this screen"
              )}
            </button>
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              A real screenshot of the desktop, taken through the app's screen-capture bridge.
            </p>
          </div>
          <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Window control (computer_windows, computer_click, computer_type…) runs through the
            agent's tools inside a task; this panel only shows what it can capture.
          </p>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-destructive"
            >
              {error}
            </p>
          )}

          {recent.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[length:var(--t-11)] font-medium text-foreground/70">
                Captures the agent left in this task
              </p>
              <div className="flex flex-wrap gap-1.5">
                {recent.map((entry) => (
                  <button
                    key={entry.relPath}
                    type="button"
                    onClick={() => void openCaptureShot(entry)}
                    disabled={reading !== null}
                    className={cn(
                      "rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2 py-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground transition-colors",
                      "hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      reading === entry.name && "opacity-60",
                    )}
                  >
                    {reading === entry.name
                      ? "reading…"
                      : new Date(entry.modifiedAt).toLocaleTimeString()}
                  </button>
                ))}
              </div>
            </div>
          )}

          {preview ? (
            <figure className="overflow-hidden rounded-lg border border-border bg-background">
              {preview.src ? (
                <img
                  src={preview.src}
                  alt={`Desktop capture ${preview.label}`}
                  className="max-h-[420px] w-full object-contain"
                />
              ) : (
                <div className="flex items-center justify-center px-4 py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
                  No inline preview for this capture.
                </div>
              )}
              <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-2 font-mono text-[length:var(--t-11)] text-muted-foreground">
                <span className="truncate">{preview.label}</span>
                <span className="ml-auto tabular-nums">
                  {new Date(preview.at).toLocaleTimeString()}
                </span>
              </figcaption>
            </figure>
          ) : null}
        </div>
      )}
    </section>
  );
}
