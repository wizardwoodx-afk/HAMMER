"use client";

/* ============================================================================
   ANALYTICS — Engine evals and reliability
   ----------------------------------------------------------------------------
   Read-only work engine analytics wired to the preload bridge: eval run
   history, queue and dead-letter health, the ops report verdict, and the
   workflow definitions and runs the engine stores. Each panel keeps its own
   loading, empty, unavailable, and retry state; no number is invented.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  EngineEvalRunView,
  EngineOpsReportView,
  EngineReliabilityHealthView,
  EngineResult,
  EngineWorkflowListView,
} from "@shared/types";
import { RefreshCw, ShieldCheck } from "@/components/ui/icons";
import { OsLoader } from "@/components/loaders";
import { MeterRow, StatusBadge, formatDuration, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { EngineLookups } from "./engine-lookups";
import { ChartCard } from "./shared";

const FETCH_LIMIT = 20;

type Loadable<T> =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: T };

interface EngineAnalyticsState {
  evals: Loadable<EngineEvalRunView[]>;
  reliability: Loadable<EngineReliabilityHealthView>;
  ops: Loadable<EngineOpsReportView>;
  workflows: Loadable<EngineWorkflowListView>;
}

const LOADING_STATE: EngineAnalyticsState = {
  evals: { kind: "loading" },
  reliability: { kind: "loading" },
  ops: { kind: "loading" },
  workflows: { kind: "loading" },
};

/* ————————————————————————————————————————————————————————
   Read helpers — one bounded call per endpoint, no fallbacks
   ———————————————————————————————————————————————————————— */

function reason(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

async function fromResult<T>(
  call: (() => Promise<EngineResult<T>>) | undefined,
  fallback: string,
): Promise<Loadable<T>> {
  if (!call) return { kind: "unavailable" };
  try {
    const result = await call();
    if (result.ok) return { kind: "ready", data: result.value };
    return { kind: "error", message: result.error?.message || fallback };
  } catch (error) {
    return { kind: "error", message: reason(error, fallback) };
  }
}

async function fromValue<T>(
  call: (() => Promise<T>) | undefined,
  fallback: string,
): Promise<Loadable<T>> {
  if (!call) return { kind: "unavailable" };
  try {
    const value = await call();
    if (value == null) return { kind: "error", message: fallback };
    return { kind: "ready", data: value };
  } catch (error) {
    return { kind: "error", message: reason(error, fallback) };
  }
}

/* ————————————————————————————————————————————————————————
   Section — loads all four surfaces together, refreshes together
   ———————————————————————————————————————————————————————— */

export function EngineReliabilitySection() {
  const [state, setState] = useState<EngineAnalyticsState>(LOADING_STATE);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const token = ++seq.current;
    setState(LOADING_STATE);
    const bridge = typeof window === "undefined" ? undefined : window.selfimpulse;
    const [evals, reliability, ops, workflows] = await Promise.all([
      fromResult(
        bridge?.engineEvaluationRuns
          ? () => bridge.engineEvaluationRuns({ limit: FETCH_LIMIT })
          : undefined,
        "Could not load eval runs.",
      ),
      fromValue(
        bridge?.engineReliabilityHealth
          ? () => bridge.engineReliabilityHealth({ limit: FETCH_LIMIT })
          : undefined,
        "Could not load reliability health.",
      ),
      fromValue(
        bridge?.engineOpsReport ? () => bridge.engineOpsReport({}) : undefined,
        "Could not load the ops report.",
      ),
      fromResult(
        bridge?.engineWorkflowList
          ? () => bridge.engineWorkflowList({ limit: FETCH_LIMIT })
          : undefined,
        "Could not load workflows.",
      ),
    ]);
    if (seq.current !== token) return;
    setState({ evals, reliability, ops, workflows });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const panels = [state.evals, state.reliability, state.ops, state.workflows];
  const loading = panels.some((p) => p.kind === "loading");
  const failed = panels.some((p) => p.kind === "error");
  const unavailable = panels.every((p) => p.kind === "unavailable");
  const bridge = typeof window === "undefined" ? undefined : window.selfimpulse;
  const hasLookups = Boolean(bridge?.engineKnowledgeSearch || bridge?.engineMissionProgress);

  if (unavailable && !hasLookups) {
    return (
      <div className="panel-surface p-5">
        <p className="flex items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
          <ShieldCheck className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          Engine evals and reliability aren't available in this build.
        </p>
        <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          These reads come from the desktop work engine bridge; this window has no bridge for them.
        </p>
      </div>
    );
  }

  return (
    <section aria-label="Engine evals and reliability" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">
            Engine evals and reliability
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
            Read from the work engine's eval, ops, workflow, and queue stores.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:cursor-default disabled:opacity-60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <RefreshCw
            className={cn("size-3.5", loading && "motion-safe:animate-spin")}
            strokeWidth={1.7}
            aria-hidden
          />
          {loading ? "Refreshing" : failed ? "Retry" : "Refresh"}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
        <EvalsCard state={state.evals} onRetry={() => void load()} />
        <ReliabilityCard state={state.reliability} onRetry={() => void load()} />
        <OpsCard state={state.ops} onRetry={() => void load()} />
        <WorkflowsCard state={state.workflows} onRetry={() => void load()} />
      </div>

      <EngineLookups />
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   Shared panel body
   ———————————————————————————————————————————————————————— */

function LoadableBody<T>({
  state,
  onRetry,
  loadingLabel,
  unavailableText,
  children,
}: {
  state: Loadable<T>;
  onRetry: () => void;
  loadingLabel: string;
  unavailableText: string;
  children: (data: T) => ReactNode;
}) {
  if (state.kind === "loading") {
    return (
      <div role="status" className="flex min-h-36 items-center justify-center">
        <OsLoader label={loadingLabel} />
      </div>
    );
  }
  if (state.kind === "unavailable") {
    return (
      <p className="py-10 text-center text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
        {unavailableText}
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="flex flex-col items-center gap-2.5 py-8 text-center">
        <p role="alert" className="max-w-[42ch] text-[length:var(--t-12)] leading-relaxed text-destructive">
          {state.message}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <RefreshCw className="size-3" strokeWidth={1.8} aria-hidden />
          Retry
        </button>
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="py-10 text-center text-[length:var(--t-12)] text-muted-foreground">{children}</p>
  );
}

/* ————————————————————————————————————————————————————————
   Eval run history
   ———————————————————————————————————————————————————————— */

function formatScore(score: number): string {
  if (!Number.isFinite(score)) return "—";
  const pct = score >= 0 && score <= 1 ? score * 100 : score;
  return `${Math.round(pct * 10) / 10}%`;
}

function EvalsCard({
  state,
  onRetry,
}: {
  state: Loadable<EngineEvalRunView[]>;
  onRetry: () => void;
}) {
  const badge = state.kind === "ready" ? `${state.data.length} runs` : undefined;
  return (
    <ChartCard
      title="Eval runs"
      badge={badge}
      footer="Recorded eval runs, newest first: average score, passed checks, and when the run was recorded."
    >
      <LoadableBody
        state={state}
        onRetry={onRetry}
        loadingLabel="Loading eval runs"
        unavailableText="Eval run history isn't available in this build."
      >
        {(runs) =>
          runs.length === 0 ? (
            <EmptyLine>No eval runs recorded yet.</EmptyLine>
          ) : (
            <ul className="divide-y divide-border/60">
              {runs.map((run) => (
                <li key={run.runId} className="flex items-baseline gap-3 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {run.name}
                    </p>
                    <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {run.runId}
                    </p>
                  </div>
                  <span className="shrink-0 text-[length:var(--t-12)] font-medium tabular-nums text-foreground">
                    {formatScore(run.avgScore)}
                  </span>
                  <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {run.passCount}/{run.total} passed
                  </span>
                  <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {timeAgo(run.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )
        }
      </LoadableBody>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Reliability health — queues, dead letters, watchdog
   ———————————————————————————————————————————————————————— */

function ReliabilityCard({
  state,
  onRetry,
}: {
  state: Loadable<EngineReliabilityHealthView>;
  onRetry: () => void;
}) {
  return (
    <ChartCard
      title="Reliability health"
      badge={state.kind === "ready" ? "live" : undefined}
      footer="Process-local queue depth, dead-letter counts, and recent watchdog events reported by the engine."
    >
      <LoadableBody
        state={state}
        onRetry={onRetry}
        loadingLabel="Loading reliability health"
        unavailableText="Reliability health isn't available in this build."
      >
        {(health) => (
          <ReliabilityBody health={health} />
        )}
      </LoadableBody>
    </ChartCard>
  );
}

function ReliabilityBody({ health }: { health: EngineReliabilityHealthView }) {
  const queues = Object.entries(health.queues).sort(
    (a, b) => b[1].utilization - a[1].utilization,
  );
  const hasAny =
    queues.length > 0 ||
    health.deadLetters !== null ||
    health.recentWatchdogCount !== null;

  if (!hasAny) return <EmptyLine>No reliability health reported yet.</EmptyLine>;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-[length:var(--t-11)] font-medium text-muted-foreground">Queues</h3>
        {queues.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">No queues reported.</p>
        ) : (
          <div className="space-y-2.5">
            {queues.map(([name, queue]) => (
              <MeterRow
                key={name}
                label={name}
                value={queue.depth}
                max={queue.maxDepth > 0 ? queue.maxDepth : Math.max(1, queue.depth)}
                right={`${queue.depth} / ${queue.maxDepth}`}
              />
            ))}
          </div>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 pt-3 text-[length:var(--t-12)]">
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Dead letters</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {health.deadLetters === null
              ? "unavailable"
              : `${health.deadLetters.pending} pending`}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Resolved</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {health.deadLetters === null ? "unavailable" : health.deadLetters.resolved}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Discarded</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {health.deadLetters === null ? "unavailable" : health.deadLetters.discarded}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Oldest pending</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {health.deadLetters === null
              ? "unavailable"
              : formatDuration(health.deadLetters.oldestPendingAgeMs)}
          </dd>
        </div>
        <div className="col-span-2 min-w-0">
          <dt className="text-[length:var(--t-11)] text-muted-foreground">Watchdog events</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {health.recentWatchdogCount === null
              ? "unavailable"
              : `${health.recentWatchdogCount} recent`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Ops report — verdict, summary, sections
   ———————————————————————————————————————————————————————— */

const VERDICTS: Record<EngineOpsReportView["overall"], { label: string; tone: string }> = {
  pass: { label: "Passing", tone: "border-success/25 bg-success/10 text-success" },
  warn: { label: "Warnings", tone: "border-warning/30 bg-warning/10 text-warning" },
  fail: { label: "Failing", tone: "border-destructive/30 bg-destructive/10 text-destructive" },
  unavailable: { label: "Unavailable", tone: "border-border bg-muted/60 text-muted-foreground" },
};

function OpsCard({
  state,
  onRetry,
}: {
  state: Loadable<EngineOpsReportView>;
  onRetry: () => void;
}) {
  return (
    <ChartCard
      title="Ops report"
      badge={state.kind === "ready" ? VERDICTS[state.data.overall]?.label : undefined}
      footer="Section status and health counts only; generated by the engine's system report."
    >
      <LoadableBody
        state={state}
        onRetry={onRetry}
        loadingLabel="Loading ops report"
        unavailableText="The ops report isn't available in this build."
      >
        {(report) => <OpsBody report={report} />}
      </LoadableBody>
    </ChartCard>
  );
}

function OpsBody({ report }: { report: EngineOpsReportView }) {
  const verdict = VERDICTS[report.overall] ?? VERDICTS.unavailable;
  const sections = report.sections;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={cn(
            "inline-flex items-center rounded-[var(--shape-control)] border px-2 py-0.5 text-[length:var(--t-11)] font-medium",
            verdict.tone,
          )}
        >
          {verdict.label}
        </span>
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {report.generatedAt ? `generated ${timeAgo(report.generatedAt)}` : "not generated"}
        </span>
      </div>

      <dl className="grid grid-cols-3 gap-2 rounded-[var(--shape-control)] border border-border/60 bg-secondary/30 px-3 py-2">
        {(
          [
            ["Pass", report.summary.pass],
            ["Warn", report.summary.warn],
            ["Fail", report.summary.fail],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[length:var(--t-11)] text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-[length:var(--t-16)] font-semibold tabular-nums text-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>

      <div>
        <h3 className="mb-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">Sections</h3>
        {sections.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">No sections reported.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {sections.map((section) => (
              <li key={section.name} className="flex items-center justify-between gap-3 py-1.5 text-[length:var(--t-12)]">
                <span className="min-w-0 truncate text-foreground">{section.name}</span>
                <span
                  className={cn(
                    "shrink-0 text-[length:var(--t-11)] font-medium",
                    section.status === "ok" ? "text-success" : "text-muted-foreground",
                  )}
                >
                  {section.status === "ok" ? "ok" : "unavailable"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Workflows — definitions and recent runs
   ———————————————————————————————————————————————————————— */

function formatEpoch(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function WorkflowsCard({
  state,
  onRetry,
}: {
  state: Loadable<EngineWorkflowListView>;
  onRetry: () => void;
}) {
  const badge =
    state.kind === "ready"
      ? `${state.data.definitions.length} defs · ${state.data.runs.length} runs`
      : undefined;
  return (
    <ChartCard
      title="Workflows"
      badge={badge}
      footer="Stored workflow definitions and the most recent workflow runs from the engine."
    >
      <LoadableBody
        state={state}
        onRetry={onRetry}
        loadingLabel="Loading workflows"
        unavailableText="Workflow definitions and runs aren't available in this build."
      >
        {(list) => <WorkflowsBody list={list} />}
      </LoadableBody>
    </ChartCard>
  );
}

function WorkflowsBody({ list }: { list: EngineWorkflowListView }) {
  const { definitions, runs } = list;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div>
        <h3 className="mb-2 text-[length:var(--t-11)] font-medium text-muted-foreground">Definitions</h3>
        {definitions.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">No workflows defined yet.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {definitions.map((def) => (
              <li key={def.id} className="flex items-baseline gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                    {def.name}
                  </p>
                  <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {def.slug} v{def.version} · {def.stepCount} {def.stepCount === 1 ? "step" : "steps"}
                  </p>
                </div>
                <span
                  className={cn(
                    "shrink-0 text-[length:var(--t-11)] font-medium",
                    def.isActive ? "text-success" : "text-muted-foreground",
                  )}
                >
                  {def.isActive ? "active" : "inactive"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className="mb-2 text-[length:var(--t-11)] font-medium text-muted-foreground">Runs</h3>
        {runs.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">No workflow runs recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {runs.map((run) => (
              <li key={run.id} className="flex items-baseline gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                    {run.defSlug} v{run.defVersion}
                  </p>
                  <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {run.currentStepId ? `step ${run.currentStepId}` : "no current step"} · started{" "}
                    {formatEpoch(run.startedAt)}
                  </p>
                </div>
                <StatusBadge status={run.status} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
