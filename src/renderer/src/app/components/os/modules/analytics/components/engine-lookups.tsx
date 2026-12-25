"use client";

/* ============================================================================
   ANALYTICS — Engine lookups
   ----------------------------------------------------------------------------
   Two on-demand Work engine reads surfaced beside the reliability panels:
   bounded knowledge search over a workspace, and a mission progress lookup.
   Both call the preload bridge only when the operator submits a query, and
   keep their own idle, loading, empty, error, and unavailable states.
   ========================================================================= */

import { useCallback, useRef, useState, type FormEvent } from "react";
import type {
  EngineKnowledgeHitView,
  EngineMissionProgressView,
  EngineResult,
} from "@shared/types";
import { RefreshCw, Search, Target } from "@/components/ui/icons";
import { OsLoader } from "@/components/loaders";
import { MeterRow, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { ChartCard } from "./shared";

const SEARCH_LIMIT = 10;

type LookupState<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: T };

function reason(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

async function runResult<T>(
  call: (() => Promise<EngineResult<T>>) | undefined,
  fallback: string,
): Promise<LookupState<T>> {
  if (!call) return { kind: "unavailable" };
  try {
    const result = await call();
    if (result.ok) return { kind: "ready", data: result.value };
    return { kind: "error", message: result.error?.message || fallback };
  } catch (error) {
    return { kind: "error", message: reason(error, fallback) };
  }
}

const INPUT_CLASS =
  "h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
const SUBMIT_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:cursor-default disabled:opacity-60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

/* ————————————————————————————————————————————————————————
   Shell — renders both lookups side by side
   ———————————————————————————————————————————————————————— */

export function EngineLookups() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
      <KnowledgeSearchCard />
      <MissionProgressCard />
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Knowledge search
   ———————————————————————————————————————————————————————— */

function KnowledgeSearchCard() {
  const bridge = typeof window === "undefined" ? undefined : window.selfimpulse;
  const search = bridge?.engineKnowledgeSearch?.bind(bridge);
  const [workspaceId, setWorkspaceId] = useState("");
  const [query, setQuery] = useState("");
  const [state, setState] = useState<LookupState<EngineKnowledgeHitView[]>>({ kind: "idle" });
  const seq = useRef(0);

  const run = useCallback(
    async (workspace: string, text: string) => {
      const token = ++seq.current;
      const next = await runResult(
        search ? () => search({ workspaceId: workspace, query: text, limit: SEARCH_LIMIT }) : undefined,
        "Could not search the knowledge index.",
      );
      if (seq.current !== token) return;
      setState(next);
    },
    [search],
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const workspace = workspaceId.trim();
    const text = query.trim();
    if (!workspace || !text) {
      seq.current += 1;
      setState({ kind: "error", message: "Enter a workspace id and a query." });
      return;
    }
    setState({ kind: "loading" });
    void run(workspace, text);
  };

  const retry = () => {
    const workspace = workspaceId.trim();
    const text = query.trim();
    if (!workspace || !text) return;
    setState({ kind: "loading" });
    void run(workspace, text);
  };

  const loading = state.kind === "loading";
  const badge =
    state.kind === "ready"
      ? `${state.data.length} ${state.data.length === 1 ? "hit" : "hits"}`
      : undefined;

  return (
    <ChartCard
      title="Knowledge search"
      badge={badge}
      footer="Bounded search over the work engine's knowledge index. Hits carry document identity, scores, and matched terms only; chunk bodies stay in main."
    >
      {!search ? (
        <p className="py-10 text-center text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Knowledge search isn't available in this build.
        </p>
      ) : (
        <div className="space-y-3">
          <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2" noValidate>
            <label htmlFor="engine-knowledge-workspace" className="sr-only">
              Workspace id
            </label>
            <input
              id="engine-knowledge-workspace"
              value={workspaceId}
              onChange={(event) => setWorkspaceId(event.target.value)}
              placeholder="Workspace id"
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
              className={cn(INPUT_CLASS, "w-32 flex-none sm:w-36")}
            />
            <label htmlFor="engine-knowledge-query" className="sr-only">
              Search query
            </label>
            <input
              id="engine-knowledge-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search knowledge"
              autoComplete="off"
              maxLength={500}
              className={INPUT_CLASS}
            />
            <button type="submit" disabled={loading} className={SUBMIT_CLASS}>
              <Search
                className={cn("size-3.5", loading && "motion-safe:animate-pulse")}
                strokeWidth={1.7}
                aria-hidden
              />
              {loading ? "Searching" : "Search"}
            </button>
          </form>

          <KnowledgeBody state={state} onRetry={retry} />
        </div>
      )}
    </ChartCard>
  );
}

function KnowledgeBody({
  state,
  onRetry,
}: {
  state: LookupState<EngineKnowledgeHitView[]>;
  onRetry: () => void;
}) {
  if (state.kind === "idle") {
    return (
      <p className="py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
        Enter a workspace and query to search indexed knowledge.
      </p>
    );
  }
  if (state.kind === "loading") {
    return (
      <div role="status" className="flex min-h-32 items-center justify-center">
        <OsLoader label="Searching knowledge" />
      </div>
    );
  }
  if (state.kind === "unavailable") {
    return (
      <p className="py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
        Knowledge search isn't available in this build.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="flex flex-col items-center gap-2.5 py-6 text-center">
        <p role="alert" className="max-w-[42ch] text-[length:var(--t-12)] leading-relaxed text-destructive">
          {state.message}
        </p>
        <button type="button" onClick={onRetry} className={SUBMIT_CLASS}>
          <RefreshCw className="size-3" strokeWidth={1.8} aria-hidden />
          Retry
        </button>
      </div>
    );
  }
  if (state.data.length === 0) {
    return (
      <p className="py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
        No knowledge hits for this query.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border/60">
      {state.data.map((hit) => (
        <li key={hit.chunkId} className="space-y-1 py-2 first:pt-0 last:pb-0">
          <div className="flex items-baseline gap-3">
            <p className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
              {hit.documentTitle || hit.documentId}
            </p>
            <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              score {hit.score.toFixed(3)}
            </span>
          </div>
          <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
            {hit.documentId} · chunk {hit.seq}
          </p>
          {hit.matchedTerms.length > 0 && (
            <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
              matched: {hit.matchedTerms.join(", ")}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ————————————————————————————————————————————————————————
   Mission progress
   ———————————————————————————————————————————————————————— */

function MissionProgressCard() {
  const bridge = typeof window === "undefined" ? undefined : window.selfimpulse;
  const progress = bridge?.engineMissionProgress?.bind(bridge);
  const [missionId, setMissionId] = useState("");
  const [state, setState] = useState<LookupState<EngineMissionProgressView>>({ kind: "idle" });
  const seq = useRef(0);

  const run = useCallback(
    async (id: string) => {
      const token = ++seq.current;
      const next = await runResult(
        progress ? () => progress({ missionId: id }) : undefined,
        "Could not load mission progress.",
      );
      if (seq.current !== token) return;
      setState(next);
    },
    [progress],
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const id = missionId.trim();
    if (!id) {
      seq.current += 1;
      setState({ kind: "error", message: "Enter a mission id." });
      return;
    }
    setState({ kind: "loading" });
    void run(id);
  };

  const retry = () => {
    const id = missionId.trim();
    if (!id) return;
    setState({ kind: "loading" });
    void run(id);
  };

  const loading = state.kind === "loading";
  const badge = state.kind === "ready" ? state.data.status : undefined;

  return (
    <ChartCard
      title="Mission progress"
      badge={badge}
      footer="Derived mission counts from the work engine: percent complete, task statuses, blocked and overdue totals, risk flags, and ETA."
    >
      {!progress ? (
        <p className="py-10 text-center text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Mission progress isn't available in this build.
        </p>
      ) : (
        <div className="space-y-3">
          <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2" noValidate>
            <label htmlFor="engine-mission-id" className="sr-only">
              Mission id
            </label>
            <input
              id="engine-mission-id"
              value={missionId}
              onChange={(event) => setMissionId(event.target.value)}
              placeholder="Mission id"
              autoComplete="off"
              spellCheck={false}
              maxLength={100}
              className={INPUT_CLASS}
            />
            <button type="submit" disabled={loading} className={SUBMIT_CLASS}>
              <Target
                className={cn("size-3.5", loading && "motion-safe:animate-pulse")}
                strokeWidth={1.7}
                aria-hidden
              />
              {loading ? "Loading" : "Look up"}
            </button>
          </form>

          <MissionBody state={state} onRetry={retry} />
        </div>
      )}
    </ChartCard>
  );
}

function MissionBody({
  state,
  onRetry,
}: {
  state: LookupState<EngineMissionProgressView>;
  onRetry: () => void;
}) {
  if (state.kind === "idle") {
    return (
      <p className="py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
        Enter a mission id to view its progress.
      </p>
    );
  }
  if (state.kind === "loading") {
    return (
      <div role="status" className="flex min-h-32 items-center justify-center">
        <OsLoader label="Loading mission progress" />
      </div>
    );
  }
  if (state.kind === "unavailable") {
    return (
      <p className="py-8 text-center text-[length:var(--t-12)] text-muted-foreground">
        Mission progress isn't available in this build.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="flex flex-col items-center gap-2.5 py-6 text-center">
        <p role="alert" className="max-w-[42ch] text-[length:var(--t-12)] leading-relaxed text-destructive">
          {state.message}
        </p>
        <button type="button" onClick={onRetry} className={SUBMIT_CLASS}>
          <RefreshCw className="size-3" strokeWidth={1.8} aria-hidden />
          Retry
        </button>
      </div>
    );
  }

  const report = state.data;
  const taskCounts = Object.entries(report.taskCounts).sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-3">
      <MeterRow
        label="Complete"
        value={report.progress}
        max={100}
        right={`${report.progress}%`}
      />

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 pt-3 text-[length:var(--t-12)]">
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Mission</dt>
          <dd className="mt-0.5 truncate font-mono text-foreground">{report.missionId}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Status</dt>
          <dd className="mt-0.5 truncate text-foreground">{report.status}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Blocked</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">{report.blockedCount}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Overdue</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">{report.overdueCount}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">ETA</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {report.etaDays === null
              ? "not enough history"
              : `${report.etaDays} ${report.etaDays === 1 ? "day" : "days"}`}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Generated</dt>
          <dd className="mt-0.5 truncate text-foreground">{timeAgo(report.generatedAt)}</dd>
        </div>
      </dl>

      {taskCounts.length > 0 && (
        <div>
          <h4 className="mb-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            Tasks by status
          </h4>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--t-11)] text-muted-foreground">
            {taskCounts.map(([status, count]) => (
              <li key={status} className="tabular-nums">
                <span className="text-foreground">{count}</span> {status}
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.riskFlags.length > 0 && (
        <div>
          <h4 className="mb-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            Risk flags
          </h4>
          <ul className="flex flex-wrap gap-1.5">
            {report.riskFlags.map((flag) => (
              <li
                key={flag}
                className="inline-flex items-center rounded-[var(--shape-control)] border border-warning/30 bg-warning/10 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-warning"
              >
                {flag}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
