"use client";

/* ============================================================================
   INBOX · WATCHER FINDINGS AND ACTIVITY
   ----------------------------------------------------------------------------
   The proactive watcher's proposal inbox (`proactivePending`) and its activity
   log (`proactiveLog`) read as two independent slices: each settles on its own
   and reports its own failure, so one failed bridge call never blanks the
   other. Rows come from the real bridge only, never from sample data.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { RefreshCw } from "@/components/ui/icons";
import type { ProactiveInsight } from "@shared/types";
import { InfoChip, PanelCard, QuietButton } from "./ui";

const LOG_LIMIT = 25;

interface LogRow {
  id: string;
  at?: string;
  kind?: string;
  title?: string;
  detail?: string;
}

interface Slice<T> {
  data: T | null;
  error: string | null;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function shortTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso;
}

function toLogRow(raw: unknown, index: number): LogRow {
  if (typeof raw !== "object" || raw === null) {
    return { id: `entry-${index}` };
  }
  const record = raw as Record<string, unknown>;
  const asString = (value: unknown): string | undefined =>
    typeof value === "string" && value !== "" ? value : undefined;
  return {
    id: asString(record.id) ?? `entry-${index}`,
    at: asString(record.at),
    kind: asString(record.kind),
    title: asString(record.title),
    detail: asString(record.detail),
  };
}

export function ProactiveFindingsCard() {
  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const pendingAvailable = typeof api?.proactivePending === "function";
  const logAvailable = typeof api?.proactiveLog === "function";
  const available = pendingAvailable || logAvailable;

  const [pending, setPending] = useState<Slice<ProactiveInsight[]>>({
    data: null,
    error: null,
  });
  const [log, setLog] = useState<Slice<LogRow[]>>({ data: null, error: null });
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!api || !available) return;
    const [pendingRes, logRes] = await Promise.allSettled([
      pendingAvailable ? api.proactivePending() : Promise.resolve(null),
      logAvailable ? api.proactiveLog(LOG_LIMIT) : Promise.resolve(null),
    ]);

    if (pendingAvailable) {
      if (pendingRes.status === "fulfilled") {
        setPending({ data: (pendingRes.value as ProactiveInsight[] | null) ?? [], error: null });
      } else {
        setPending((prev) => ({
          ...prev,
          error: messageOf(pendingRes.reason, "the pending findings did not answer"),
        }));
      }
    }

    if (logAvailable) {
      if (logRes.status === "fulfilled") {
        const rows = Array.isArray(logRes.value) ? logRes.value : [];
        setLog({ data: rows.map(toLogRow), error: null });
      } else {
        setLog((prev) => ({
          ...prev,
          error: messageOf(logRes.reason, "the activity log did not answer"),
        }));
      }
    }

    setLoaded(true);
  }, [api, available, pendingAvailable, logAvailable]);

  useEffect(() => {
    void load();
  }, [load]);

  const sliceError = pending.error || log.error;

  return (
    <PanelCard
      title="Watcher findings and activity"
      description="What the proactive watcher has raised and still waits on a decision for, plus the newest lines from its activity log."
      actions={
        <QuietButton
          disabled={!available}
          onClick={() => void load()}
          aria-label="Refresh watcher findings and activity"
        >
          <RefreshCw className="size-3.5" aria-hidden />
          Refresh
        </QuietButton>
      }
    >
      {!available ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so watcher findings and activity cannot be read.
        </p>
      ) : !loaded ? (
        <OsLoader label="Reading watcher findings and activity" />
      ) : (
        <div className="space-y-5">
          {sliceError && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2"
            >
              <span className="min-w-0 flex-1 text-[length:var(--t-11)] text-destructive">
                Part of this read failed: {sliceError}
              </span>
              <QuietButton onClick={() => void load()}>Retry</QuietButton>
            </div>
          )}

          <section aria-label="Pending findings" className="space-y-2">
            <h4 className="text-[length:var(--t-12)] font-medium text-foreground/80">
              Pending findings
            </h4>
            {!pendingAvailable ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                Pending findings are unavailable on this bridge.
              </p>
            ) : pending.data === null ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                The pending findings could not be read.
              </p>
            ) : pending.data.length === 0 ? (
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                No findings are waiting for a decision.
              </p>
            ) : (
              <ul className="space-y-2">
                {pending.data.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h5 className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
                        {item.title}
                      </h5>
                      <span className="flex flex-wrap gap-1.5">
                        <InfoChip>{item.severity}</InfoChip>
                        {item.workspaceLabel && <InfoChip>{item.workspaceLabel}</InfoChip>}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                      {item.description}
                    </p>
                    {item.suggestedAction && (
                      <p className="mt-1 text-[length:var(--t-12)] text-foreground/80">
                        {item.suggestedAction}
                      </p>
                    )}
                    {item.lastSeenAt && (
                      <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                        Last seen {shortTime(item.lastSeenAt)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Recent activity" className="space-y-2">
            <h4 className="text-[length:var(--t-12)] font-medium text-foreground/80">
              Recent activity
            </h4>
            {!logAvailable ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                The activity log is unavailable on this bridge.
              </p>
            ) : log.data === null ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                The activity log could not be read.
              </p>
            ) : log.data.length === 0 ? (
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                The activity log is empty.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {log.data.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-border/50 bg-secondary/15 px-3 py-2"
                  >
                    {entry.kind && <InfoChip>{entry.kind.replace(/_/g, " ")}</InfoChip>}
                    <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-foreground">
                      {entry.title ?? "Activity entry"}
                    </span>
                    {entry.detail && (
                      <span className="w-full text-[length:var(--t-11)] text-muted-foreground">
                        {entry.detail}
                      </span>
                    )}
                    {entry.at && (
                      <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {shortTime(entry.at)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </PanelCard>
  );
}
