"use client";

/* ============================================================================
   REVIEW - Rook digital worker
   ----------------------------------------------------------------------------
   The worker behind change requests has its own status, a permission regime
   and a shelf of finished deliverables. This panel reads all three from the
   real Rook bridge. Permission changes apply immediately and the bridge's
   answer is the only thing the panel trusts; a missing bridge or a failed
   read says so instead of guessing.
   ========================================================================= */

import { useCallback, useEffect, useState, type JSX } from "react";
import { Button } from "@/components/ui/button";
import { FileText, RefreshCw, ShieldCheck } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

type RookMode = "plan" | "build" | "yolo";

interface RookStatus {
  ready: boolean;
  permissionMode: RookMode;
  executionTurns: number;
  deliverablesCount: number;
  changeRequestsCount: number;
}

interface RookDeliverable {
  id: string;
  title: string;
  type: string;
  content?: string;
  changeRequestId?: string;
  timestamp?: number;
}

interface RookBridge {
  rookStatus?: () => Promise<RookStatus>;
  rookSetPermission?: (mode: RookMode) => Promise<{ activeRegime: RookMode }>;
  rookListDeliverables?: () => Promise<unknown[]>;
}

const MODES: { id: RookMode; label: string; description: string }[] = [
  {
    id: "plan",
    label: "Plan",
    description: "Read-only checks only. Changes and shell commands are refused.",
  },
  {
    id: "build",
    label: "Build",
    description: "Changes and commands are allowed, and each one still asks for your confirmation.",
  },
  {
    id: "yolo",
    label: "Yolo",
    description: "Autonomous execution with no confirmation step. Use only when you mean it.",
  },
];

const TYPE_LABEL: Record<string, string> = {
  code_patch: "Code patch",
  research_report: "Research report",
  workflow_automation: "Workflow",
  document: "Document",
};

function bridge(): RookBridge | undefined {
  return (window as unknown as { selfimpulse?: RookBridge }).selfimpulse;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "The desktop bridge did not answer.";
}

function deliverableOf(raw: unknown): RookDeliverable | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<RookDeliverable>;
  if (typeof item.id !== "string" || typeof item.title !== "string") return null;
  return {
    id: item.id,
    title: item.title,
    type: typeof item.type === "string" ? item.type : "document",
    content: typeof item.content === "string" ? item.content : undefined,
    changeRequestId:
      typeof item.changeRequestId === "string" ? item.changeRequestId : undefined,
    timestamp: typeof item.timestamp === "number" ? item.timestamp : undefined,
  };
}

function formatDate(timestamp: number | undefined): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "Undated";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Undated";
  return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

export function RookPanel(): JSX.Element {
  const [status, setStatus] = useState<RookStatus | null>(null);
  const [deliverables, setDeliverables] = useState<RookDeliverable[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [deliverablesError, setDeliverablesError] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<RookMode | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async (quiet = false): Promise<void> => {
    const b = bridge();
    if (!b?.rookStatus && !b?.rookListDeliverables) {
      setUnavailable("This build does not expose the Rook bridge.");
      setLoading(false);
      return;
    }
    if (!quiet) setLoading(true);
    setUnavailable(null);

    if (!b.rookStatus) {
      setStatus(null);
      setStatusError("Rook's status is not exposed in this build.");
    } else {
      try {
        const next = await b.rookStatus();
        if (next && typeof next === "object") {
          setStatus(next);
          setStatusError(null);
        } else {
          setStatusError("Rook returned an empty status.");
        }
      } catch (err) {
        setStatus(null);
        setStatusError(errorText(err));
      }
    }

    if (!b.rookListDeliverables) {
      setDeliverables([]);
      setDeliverablesError("Deliverables are not exposed in this build.");
    } else {
      try {
        const raw = await b.rookListDeliverables();
        const list = Array.isArray(raw)
          ? raw.map(deliverableOf).filter((item): item is RookDeliverable => item !== null)
          : [];
        setDeliverables(list);
        setDeliverablesError(null);
      } catch (err) {
        setDeliverables([]);
        setDeliverablesError(errorText(err));
      }
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setMode = async (mode: RookMode): Promise<void> => {
    const b = bridge();
    if (!b?.rookSetPermission) {
      setActionError("This build does not expose Rook's permission control.");
      return;
    }
    setPendingMode(mode);
    setActionError(null);
    try {
      const result = await b.rookSetPermission(mode);
      setStatus((current) =>
        current ? { ...current, permissionMode: result.activeRegime } : current,
      );
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setPendingMode(null);
    }
  };

  return (
    <section
      aria-label="Rook digital worker"
      className="mt-4 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ring" strokeWidth={1.8} aria-hidden />
          <div className="min-w-0">
            <h2 className="text-[length:var(--t-13)] font-medium text-foreground">Digital worker</h2>
            <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
              Rook's status, permission mode and finished deliverables.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh Rook status and deliverables"
          className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
        >
          <RefreshCw
            className={cn("size-3.5", loading && "animate-spin motion-reduce:animate-none")}
            strokeWidth={1.7}
            aria-hidden
          />
          Refresh
        </Button>
      </div>

      {unavailable ? (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">{unavailable}</p>
      ) : loading && !status ? (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
          Reading Rook's status…
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {statusError ? (
            <p role="alert" className="text-[length:var(--t-12)] text-destructive">
              {statusError}
            </p>
          ) : status ? (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--t-12)] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 rounded-full",
                      status.ready ? "bg-success" : "bg-warning",
                    )}
                  />
                  <span className="font-medium text-foreground">
                    {status.ready ? "Ready" : "Not ready"}
                  </span>
                </span>
                <span>
                  <span className="tabular-nums text-foreground">{status.executionTurns}</span>{" "}
                  {status.executionTurns === 1 ? "turn" : "turns"}
                </span>
                <span>
                  <span className="tabular-nums text-foreground">{status.deliverablesCount}</span>{" "}
                  {status.deliverablesCount === 1 ? "deliverable" : "deliverables"}
                </span>
                <span>
                  <span className="tabular-nums text-foreground">{status.changeRequestsCount}</span>{" "}
                  {status.changeRequestsCount === 1 ? "change request" : "change requests"}
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <div
                  role="group"
                  aria-label="Rook permission mode"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {MODES.map((mode) => {
                    const active = status.permissionMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        aria-pressed={active}
                        disabled={pendingMode !== null}
                        onClick={() => void setMode(mode.id)}
                        className={cn(
                          "h-7 rounded-full border px-3 text-[length:var(--t-12)] font-medium transition-colors duration-150",
                          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                          "disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? mode.id === "yolo"
                              ? "border-destructive/50 bg-destructive/[0.07] text-destructive"
                              : "border-ring/50 bg-accent text-foreground"
                            : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        {pendingMode === mode.id ? `${mode.label}…` : mode.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[length:var(--t-11)] text-muted-foreground">
                  {MODES.find((mode) => mode.id === status.permissionMode)?.description ??
                    "Permission mode reported by Rook."}
                </p>
                {actionError && (
                  <p role="alert" className="text-[length:var(--t-12)] text-destructive">
                    {actionError}
                  </p>
                )}
              </div>
            </>
          ) : null}

          <div className="flex flex-col gap-1.5 border-t border-border/60 pt-3">
            <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Deliverables</h3>
            {deliverablesError ? (
              <p role="alert" className="text-[length:var(--t-12)] text-destructive">
                {deliverablesError}
              </p>
            ) : deliverables.length === 0 ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                No deliverables yet. When Rook finishes research, a patch or a document, it lands here.
              </p>
            ) : (
              <ul className="divide-y divide-border/60 overflow-hidden rounded-[var(--shape-control)] border border-border/70">
                {deliverables.map((item) => {
                  const open = expanded === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setExpanded(open ? null : item.id)}
                        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
                      >
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">
                            {item.title}
                          </span>
                          <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                            {TYPE_LABEL[item.type] ?? item.type} · {formatDate(item.timestamp)}
                            {item.changeRequestId ? ` · ${item.changeRequestId}` : ""}
                          </span>
                        </span>
                        <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                          {open ? "Hide" : "View"}
                        </span>
                      </button>
                      {open && (
                        <div className="border-t border-border/60 px-2.5 py-2">
                          {item.content?.trim() ? (
                            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-secondary/40 p-2.5 font-mono text-[length:var(--t-11)] leading-relaxed text-foreground">
                              {item.content}
                            </pre>
                          ) : (
                            <p className="text-[length:var(--t-12)] text-muted-foreground">
                              This deliverable carries no text content.
                            </p>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
