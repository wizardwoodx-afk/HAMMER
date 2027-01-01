"use client";

/* ============================================================================
   SOVEREIGN · DURABLE OPS
   ----------------------------------------------------------------------------
   The operator surface for the durable-execution plane, ported onto the
   app design system: the run inspector (saga step timeline, the rollback
   preview over the exact reverse chain, loop-guard alerts, parked
   suspensions with live resume), the journal browser (frames by seq / kind /
   digest), the grammar playground (validate a candidate tool call) and the
   idempotency checker (would this repeat be suppressed?).

   Every panel answers from the sovereign bridge over real IPC channels —
   each button either invokes a channel or invalidates the query that does.
   ========================================================================= */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/orbit-toast";
import {
  Ban,
  FlaskConical,
  History,
  Hourglass,
  ListChecks,
  Play,
  Repeat2,
  RotateCcw,
  ScrollText,
  Undo2,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  SOVEREIGN_CHANNELS,
  asArray,
  bool,
  fmtDate,
  invokeSovereignOrThrow,
  isRecord,
  num,
  optNum,
  optStr,
  str,
} from "@/lib/sovereign-bridge";
import {
  Chip,
  EmptyLine,
  ErrorLine,
  HintLine,
  Mono,
  Panel,
  PanelLoading,
  SELECT_CLASS,
  SovereignPage,
  SovereignQueryProvider,
  TableFrame,
  TD,
  TH,
  THead,
  TRow,
  toneFor,
} from "./shared";

/* ---------------------------------------------------------------------------
   View models (defined locally; the wire is narrowed, never trusted)
   ------------------------------------------------------------------------- */

interface SagaStep {
  stepId: string;
  runId: string;
  ord: number;
  tool: string;
  args: unknown;
  compensation: { tool: string; args: unknown; reentrant: boolean } | null;
  status: string;
  executedAt: string | null;
  compensatedAt: string | null;
}

interface SagaView {
  runId: string;
  steps: SagaStep[];
  reversible: boolean;
  blockers: { stepId: string; reason: string }[];
}

interface Suspension {
  id: string;
  runId: string;
  graphId: string | null;
  nodeId: string | null;
  reason: string;
  wakeAt: string | null;
  afterSeq: number;
  suspendedAt: string;
  resumedAt: string | null;
}

interface LoopAlert {
  id: string;
  runId: string;
  at: string;
  pattern: string[];
  repetitions: number;
  similarity: number;
  action: string;
  detail: string;
}

interface JournalFrame {
  seq: number;
  runId: string;
  coworkerId: string | null;
  kind: string;
  at: string;
  bodyDigest: string;
  crc32: number;
}

interface GrammarVerdict {
  id: string;
  at: string;
  tool: string;
  passed: boolean;
  issues: { path: string; message: string; rule: string }[];
  coercions: { from: string; to: string }[];
}

interface RunView {
  runId: string;
  saga: SagaView;
  suspensions: Suspension[];
  loops: LoopAlert[];
}

interface JournalView {
  runId: string;
  frames: JournalFrame[];
  count: number;
}

interface SuspensionsView {
  suspensions: Suspension[];
  open: Suspension[];
}

interface LoopsView {
  alerts: LoopAlert[];
}

interface IdempotencyView {
  suppressed: boolean;
  record: {
    key: string;
    tool: string;
    firstSeenAt: string;
    windowMs: number;
    suppressed: number;
    receiptId: string | null;
  };
}

/* ---------------------------------------------------------------------------
   Narrowing
   ------------------------------------------------------------------------- */

function asSagaStep(value: unknown): SagaStep | null {
  if (!isRecord(value)) return null;
  const stepId = optStr(value.stepId);
  const runId = optStr(value.runId);
  const ord = optNum(value.ord);
  const tool = optStr(value.tool);
  const status = optStr(value.status);
  if (stepId === null || runId === null || ord === null || tool === null || status === null) {
    return null;
  }
  let compensation: SagaStep["compensation"] = null;
  if (isRecord(value.compensation)) {
    const compTool = optStr(value.compensation.tool);
    if (compTool !== null) {
      compensation = {
        tool: compTool,
        args: value.compensation.args ?? null,
        reentrant: bool(value.compensation.reentrant),
      };
    }
  }
  return {
    stepId,
    runId,
    ord,
    tool,
    args: value.args ?? null,
    compensation,
    status,
    executedAt: optStr(value.executedAt),
    compensatedAt: optStr(value.compensatedAt),
  };
}

function asSagaView(value: unknown): SagaView | null {
  if (!isRecord(value)) return null;
  const runId = optStr(value.runId);
  if (runId === null || !Array.isArray(value.steps)) return null;
  const steps = asArray(value.steps)
    .map(asSagaStep)
    .filter((s): s is SagaStep => s !== null);
  const blockers = asArray(value.blockers)
    .filter(isRecord)
    .flatMap((b) => {
      const stepId = optStr(b.stepId);
      const reason = optStr(b.reason);
      return stepId !== null && reason !== null ? [{ stepId, reason }] : [];
    });
  return {
    runId,
    steps,
    reversible: bool(value.reversible) || steps.length === 0,
    blockers,
  };
}

function asSuspension(value: unknown): Suspension | null {
  if (!isRecord(value)) return null;
  const id = optStr(value.id);
  const runId = optStr(value.runId);
  const reason = optStr(value.reason);
  const afterSeq = optNum(value.afterSeq);
  const suspendedAt = optStr(value.suspendedAt);
  if (id === null || runId === null || reason === null || afterSeq === null || suspendedAt === null) {
    return null;
  }
  return {
    id,
    runId,
    graphId: optStr(value.graphId),
    nodeId: optStr(value.nodeId),
    reason,
    wakeAt: optStr(value.wakeAt),
    afterSeq,
    suspendedAt,
    resumedAt: optStr(value.resumedAt),
  };
}

function asLoopAlert(value: unknown): LoopAlert | null {
  if (!isRecord(value)) return null;
  const id = optStr(value.id);
  const runId = optStr(value.runId);
  const at = optStr(value.at);
  const repetitions = optNum(value.repetitions);
  const similarity = optNum(value.similarity);
  const action = optStr(value.action);
  const detail = optStr(value.detail);
  const pattern = asArray(value.pattern).filter((p): p is string => typeof p === "string");
  if (
    id === null ||
    runId === null ||
    at === null ||
    repetitions === null ||
    similarity === null ||
    action === null ||
    detail === null ||
    pattern.length < 2
  ) {
    return null;
  }
  return { id, runId, at, pattern, repetitions, similarity, action, detail };
}

function asRunView(value: unknown): RunView | null {
  if (!isRecord(value)) return null;
  const saga = asSagaView(value.saga);
  const runId = optStr(value.runId);
  if (saga === null || runId === null) return null;
  return {
    runId,
    saga,
    suspensions: asArray(value.suspensions)
      .map(asSuspension)
      .filter((s): s is Suspension => s !== null),
    loops: asArray(value.loops)
      .map(asLoopAlert)
      .filter((l): l is LoopAlert => l !== null),
  };
}

function asJournalView(value: unknown): JournalView | null {
  if (!isRecord(value)) return null;
  const runId = optStr(value.runId);
  if (runId === null) return null;
  const frames = asArray(value.frames)
    .filter(isRecord)
    .flatMap((f): JournalFrame[] => {
      const seq = optNum(f.seq);
      const kind = optStr(f.kind);
      const at = optStr(f.at);
      const bodyDigest = optStr(f.bodyDigest);
      if (seq === null || kind === null || at === null || bodyDigest === null) return [];
      return [
        {
          seq,
          runId,
          coworkerId: optStr(f.coworkerId),
          kind,
          at,
          bodyDigest,
          crc32: num(f.crc32),
        },
      ];
    });
  return { runId, frames, count: optNum(value.count) ?? frames.length };
}

function asSuspensionsView(value: unknown): SuspensionsView | null {
  if (!isRecord(value)) return null;
  const suspensions = asArray(value.suspensions)
    .map(asSuspension)
    .filter((s): s is Suspension => s !== null);
  const open = asArray(value.open)
    .map(asSuspension)
    .filter((s): s is Suspension => s !== null);
  return {
    suspensions,
    open: open.length > 0 ? open : suspensions.filter((s) => s.resumedAt === null),
  };
}

function asLoopsView(value: unknown): LoopsView | null {
  if (!isRecord(value)) return null;
  return {
    alerts: asArray(value.alerts)
      .map(asLoopAlert)
      .filter((l): l is LoopAlert => l !== null),
  };
}

function asVerdict(value: unknown): GrammarVerdict | null {
  if (!isRecord(value)) return null;
  const tool = optStr(value.tool);
  const passed = typeof value.passed === "boolean" ? value.passed : null;
  if (tool === null || passed === null) return null;
  const issues = asArray(value.issues)
    .filter(isRecord)
    .flatMap((i) => {
      const path = optStr(i.path);
      const message = optStr(i.message);
      return path !== null && message !== null
        ? [{ path, message, rule: str(i.rule, "unknown") }]
        : [];
    });
  const coercions = asArray(value.coercions)
    .filter(isRecord)
    .flatMap((c) => {
      const from = optStr(c.from);
      const to = optStr(c.to);
      return from !== null && to !== null ? [{ from, to }] : [];
    });
  return {
    id: optStr(value.id) ?? "grm_unavailable",
    at: optStr(value.at) ?? new Date(0).toISOString(),
    tool,
    passed,
    issues,
    coercions,
  };
}

function asIdempotencyView(value: unknown): IdempotencyView | null {
  if (!isRecord(value)) return null;
  const record = isRecord(value.record) ? value.record : null;
  if (record === null) return null;
  const key = optStr(record.key);
  const tool = optStr(record.tool);
  const firstSeenAt = optStr(record.firstSeenAt);
  if (key === null || tool === null || firstSeenAt === null) return null;
  return {
    suppressed: bool(value.suppressed),
    record: {
      key,
      tool,
      firstSeenAt,
      windowMs: num(record.windowMs),
      suppressed: num(record.suppressed),
      receiptId: optStr(record.receiptId),
    },
  };
}

/* ---------------------------------------------------------------------------
   Formatting
   ------------------------------------------------------------------------- */

/** Sovereign run ids look like `srun_…` (prefix + ≥12 base31 chars). */
function isValidSrun(value: string): boolean {
  return value.startsWith("srun_") && value.length >= 15;
}

/** Short window duration in human units. */
function fmtWindow(ms: number): string {
  if (ms >= 86_400_000) return `${(ms / 86_400_000).toFixed(1)}d`;
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 1000)}s`;
}

/** `abcdef1234…cdef` for long digests. */
function shortDigest(digest: string): string {
  return digest.length > 18 ? `${digest.slice(0, 10)}…${digest.slice(-4)}` : digest;
}

/* ---------------------------------------------------------------------------
   Run inspector
   ------------------------------------------------------------------------- */

function RunInspector(): React.JSX.Element {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [undoArmed, setUndoArmed] = useState(false);

  const view = useQuery<RunView | null>({
    queryKey: [SOVEREIGN_CHANNELS.durableRunView, runId],
    queryFn: async () =>
      asRunView(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableRunView, { runId: runId ?? "" })),
    enabled: runId !== null,
  });

  const saga = useQuery<SagaView | null>({
    queryKey: [SOVEREIGN_CHANNELS.durableSaga, runId],
    queryFn: async () =>
      asSagaView(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableSaga, { runId: runId ?? "" })),
    enabled: runId !== null,
  });

  const undo = useMutation({
    mutationFn: () => invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableUndo, { runId: runId ?? "" }),
    onSuccess: () => {
      toast.success(`Compensation chain executed for ${runId ?? "the run"}`);
      setUndoArmed(false);
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableRunView, runId] });
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableSaga, runId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resume = useMutation({
    mutationFn: (suspensionId: string) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableResume, { suspensionId }),
    onSuccess: (resumed) => {
      const id = asSuspension(resumed)?.id ?? "the suspension";
      toast.success(`Suspension ${id} resumed — the run continues from its journal seq`);
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableSuspensions] });
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableRunView, runId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const load = (): void => {
    const id = draft.trim();
    if (!isValidSrun(id)) return;
    setRunId(id);
    setUndoArmed(false);
    void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableRunView, id] });
    void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableSaga, id] });
  };

  const data = view.data ?? null;
  const sagaSteps = data?.saga.steps ?? [];
  const runSuspensions = data?.suspensions ?? [];
  const sagaData = saga.data ?? null;
  const reverseChain = (sagaData?.steps ?? [])
    .filter((s) => s.compensation !== null)
    .slice()
    .reverse();

  return (
    <Panel
      icon={History}
      title="Run inspector"
      sub="saga timeline · rollback preview · loop guard · suspensions"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") load();
          }}
          placeholder="srun_… sovereign run id"
          aria-label="Sovereign run id"
          spellCheck={false}
          className="h-8 min-w-48 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Button size="sm" disabled={!isValidSrun(draft.trim())} onClick={load}>
          Load run
        </Button>
      </div>
      {draft.trim().length > 0 && !isValidSrun(draft.trim()) && (
        <HintLine>
          A sovereign run id starts with <Mono>srun_</Mono> — paste one from a run or a receipt.
        </HintLine>
      )}

      {runId === null && (
        <EmptyLine>
          Paste a sovereign run id to pull its saga timeline, the loop-guard alerts and every
          suspension it parked at.
        </EmptyLine>
      )}

      {view.isLoading && <PanelLoading lines={4} label="Reading the run view" />}

      {view.isError && <ErrorLine>Run view unavailable — {view.error.message}</ErrorLine>}

      {runId !== null && !view.isLoading && !view.isError && data === null && (
        <ErrorLine>The journal returned no readable run view for {runId}.</ErrorLine>
      )}

      {data !== null && (
        <>
          <div
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 py-2"
            data-testid="dur-reversible"
          >
            <span
              className={
                data.saga.reversible
                  ? "text-[length:var(--t-12)] font-medium text-success"
                  : "text-[length:var(--t-12)] font-medium text-destructive"
              }
            >
              {data.saga.reversible
                ? "Reversible — the full reverse chain is executable"
                : `Not reversible — ${data.saga.blockers.length} blocker${data.saga.blockers.length === 1 ? "" : "s"}`}
            </span>
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              {sagaSteps.length} step{sagaSteps.length === 1 ? "" : "s"} · {runSuspensions.length}{" "}
              suspension{runSuspensions.length === 1 ? "" : "s"}
            </span>
          </div>

          {data.saga.blockers.length > 0 && (
            <ul className="flex flex-col gap-1">
              {data.saga.blockers.map((b) => (
                <li
                  key={b.stepId}
                  className="flex items-baseline gap-2 text-[length:var(--t-12)] text-destructive"
                >
                  <Mono>{b.stepId}</Mono> {b.reason}
                </li>
              ))}
            </ul>
          )}

          <ol className="surface-list divide-y divide-border/50 px-3">
            {sagaSteps.map((step) => (
              <li key={step.stepId} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="w-9 shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                  #{step.ord}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)] text-foreground">
                  {step.tool}
                </span>
                <Chip tone={toneFor(step.status)}>{step.status}</Chip>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  {step.compensation === null
                    ? "pure read"
                    : `↩ ${step.compensation.tool}${step.compensation.reentrant ? " · reentrant" : ""}`}
                </span>
                <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {fmtDate(step.executedAt ?? step.compensatedAt)}
                </span>
              </li>
            ))}
            {sagaSteps.length === 0 && (
              <li className="py-1.5">
                <EmptyLine>No saga steps registered — this run performed no mutations.</EmptyLine>
              </li>
            )}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            {!undoArmed ? (
              <Button
                variant="outline"
                size="sm"
                disabled={undo.isPending || sagaSteps.length === 0}
                onClick={() => setUndoArmed(true)}
              >
                <Undo2 /> Undo run
              </Button>
            ) : (
              <>
                <span className="text-[length:var(--t-12)] text-muted-foreground">
                  Compensate every executed step in reverse order — this edits the real world back.
                </span>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={undo.isPending}
                  onClick={() => undo.mutate()}
                >
                  <Undo2 /> {undo.isPending ? "Compensating…" : "Confirm undo"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={undo.isPending}
                  onClick={() => setUndoArmed(false)}
                >
                  Cancel
                </Button>
              </>
            )}
          </div>

          {saga.isLoading && <PanelLoading lines={2} label="Reading the rollback preview" />}
          {sagaData !== null && reverseChain.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">
                Rollback preview — the reverse chain, newest first
              </h3>
              <ol className="surface-list flex flex-col gap-1 px-3 py-2">
                {reverseChain.map((step) => (
                  <li key={step.stepId} className="flex flex-wrap items-center gap-2">
                    <span className="w-9 shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                      #{step.ord}
                    </span>
                    <span className="font-mono text-[length:var(--t-12)] text-foreground">
                      {step.compensation?.tool}
                    </span>
                    <Mono title={JSON.stringify(step.compensation?.args ?? {})}>
                      {JSON.stringify(step.compensation?.args ?? {})}
                    </Mono>
                    <Chip tone={toneFor(step.status)}>{step.status}</Chip>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {sagaData !== null && reverseChain.length === 0 && (
            <EmptyLine>
              No compensations registered for this run — every step was a pure read.
            </EmptyLine>
          )}

          <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">
            Suspensions of this run
          </h3>
          <ul className="surface-list divide-y divide-border/50 px-3">
            {runSuspensions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <Chip tone="warning">{s.reason.replace(/_/g, " ")}</Chip>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  {s.wakeAt === null ? "no timer" : `wakes ${fmtDate(s.wakeAt)}`}
                </span>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  after seq #{s.afterSeq}
                </span>
                {s.resumedAt === null ? (
                  <Button size="sm" disabled={resume.isPending} onClick={() => resume.mutate(s.id)}>
                    <Play /> Resume
                  </Button>
                ) : (
                  <span className="text-[length:var(--t-11)] text-success">
                    resumed {fmtDate(s.resumedAt)}
                  </span>
                )}
              </li>
            ))}
            {runSuspensions.length === 0 && (
              <li className="py-1.5">
                <EmptyLine>This run never parked — it ran straight through.</EmptyLine>
              </li>
            )}
          </ul>

          <LoopGuardSection runId={data.runId} />
        </>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Loop-guard alerts (durable.loops, explicit limit + rescan)
   ------------------------------------------------------------------------- */

function LoopGuardSection({ runId }: { runId: string }): React.JSX.Element {
  const qc = useQueryClient();
  const [limit, setLimit] = useState(10);

  const loops = useQuery<LoopsView | null>({
    queryKey: [SOVEREIGN_CHANNELS.durableLoops, runId, limit],
    queryFn: async () =>
      asLoopsView(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableLoops, { runId, limit })),
    enabled: runId.length > 0,
  });

  const alerts = loops.data?.alerts ?? [];

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-[length:var(--t-12)] font-semibold text-foreground">
          <Repeat2 className="size-3 text-muted-foreground" /> Loop-guard alerts
        </h3>
        <select
          className={SELECT_CLASS}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          aria-label="Alert limit"
        >
          <option value={5}>last 5</option>
          <option value={10}>last 10</option>
          <option value={25}>last 25</option>
        </select>
        <Button
          variant="ghost"
          size="sm"
          disabled={loops.isFetching}
          onClick={() =>
            void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableLoops, runId] })
          }
        >
          <RotateCcw /> Rescan
        </Button>
      </div>

      {loops.isLoading && <PanelLoading lines={2} label="Reading loop-guard alerts" />}
      {loops.isError && <ErrorLine>Loop guard unavailable — {loops.error.message}</ErrorLine>}

      {!loops.isLoading && !loops.isError && (
        <ul className="surface-list divide-y divide-border/50 px-3">
          {alerts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-foreground">
                {a.pattern.join(" → ")}
              </span>
              <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                ×{a.repetitions}
              </span>
              <span
                className="block h-1.5 w-16 overflow-hidden rounded-full bg-secondary"
                aria-label={`Similarity ${(a.similarity * 100).toFixed(0)}%`}
              >
                <span
                  className="block h-full rounded-full bg-warning"
                  style={{ width: `${Math.round(Math.min(1, a.similarity) * 100)}%` }}
                />
              </span>
              <Chip tone={toneFor(a.action)}>{a.action}</Chip>
              <span className="min-w-0 flex-[1_1_100%] text-[length:var(--t-11)] text-muted-foreground">
                {a.detail}
              </span>
            </li>
          ))}
          {alerts.length === 0 && (
            <li className="py-1.5">
              <EmptyLine>
                No loop-guard alerts for this run — the action stream stayed varied.
              </EmptyLine>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Open suspensions across all runs (durable.suspensions)
   ------------------------------------------------------------------------- */

function OpenSuspensions(): React.JSX.Element {
  const qc = useQueryClient();

  const suspensions = useQuery<SuspensionsView | null>({
    queryKey: [SOVEREIGN_CHANNELS.durableSuspensions],
    queryFn: async () =>
      asSuspensionsView(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableSuspensions, {})),
  });

  const resume = useMutation({
    mutationFn: (suspensionId: string) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableResume, { suspensionId }),
    onSuccess: (resumed) => {
      toast.success(`Suspension ${asSuspension(resumed)?.id ?? ""} resumed`);
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableSuspensions] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const open = suspensions.data?.open ?? [];

  return (
    <Panel
      icon={Hourglass}
      title="Parked runs"
      sub="every open suspension, fleet-wide — zero compute while parked"
    >
      {suspensions.isLoading && <PanelLoading lines={2} label="Reading suspensions" />}
      {suspensions.isError && (
        <ErrorLine>Suspensions unavailable — {suspensions.error.message}</ErrorLine>
      )}

      {!suspensions.isLoading && !suspensions.isError && (
        <ul className="surface-list divide-y divide-border/50 px-3">
          {open.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5">
              <Mono title={s.runId}>{s.runId}</Mono>
              <Chip tone="warning">{s.reason.replace(/_/g, " ")}</Chip>
              <span className="text-[length:var(--t-11)] text-muted-foreground">
                {s.wakeAt === null ? "no timer" : `wakes ${fmtDate(s.wakeAt)}`}
              </span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">
                after seq #{s.afterSeq}
              </span>
              <Button size="sm" disabled={resume.isPending} onClick={() => resume.mutate(s.id)}>
                <Play /> Resume
              </Button>
            </li>
          ))}
          {open.length === 0 && (
            <li className="py-1.5">
              <EmptyLine>
                No open suspensions — nothing is waiting on a human, timer or resource.
              </EmptyLine>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Journal browser (durable.journal)
   ------------------------------------------------------------------------- */

function JournalBrowser(): React.JSX.Element {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [runId, setRunId] = useState<string | null>(null);

  const journal = useQuery<JournalView | null>({
    queryKey: [SOVEREIGN_CHANNELS.durableJournal, runId],
    queryFn: async () =>
      asJournalView(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableJournal, { runId: runId ?? "" })),
    enabled: runId !== null,
  });

  const read = (): void => {
    const id = draft.trim();
    if (!isValidSrun(id)) return;
    setRunId(id);
    void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.durableJournal, id] });
  };

  const journalData = journal.data ?? null;
  const frames = journalData?.frames ?? [];

  return (
    <Panel
      icon={ScrollText}
      title="Journal browser"
      sub="the CRC-guarded, append-only WAL — every frame, in order"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") read();
          }}
          placeholder="srun_… run id to read"
          aria-label="Journal run id"
          spellCheck={false}
          className="h-8 min-w-48 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Button size="sm" disabled={!isValidSrun(draft.trim())} onClick={read}>
          Read journal
        </Button>
      </div>

      {runId === null && (
        <EmptyLine>
          Enter a run id above to stream its journal frames — seq, kind and digest per frame.
        </EmptyLine>
      )}

      {journal.isLoading && <PanelLoading lines={4} label="Reading the journal" />}
      {journal.isError && <ErrorLine>Journal unreadable — {journal.error.message}</ErrorLine>}

      {runId !== null && !journal.isLoading && !journal.isError && journalData === null && (
        <ErrorLine>No journal found for {runId} — the run may predate this store.</ErrorLine>
      )}

      {journalData !== null && (
        <>
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            {journalData.count} frame{journalData.count === 1 ? "" : "s"} for{" "}
            <Mono>{journalData.runId}</Mono>
          </p>
          <TableFrame className="max-h-72">
            <THead>
              <tr>
                <TH>seq</TH>
                <TH>kind</TH>
                <TH>digest</TH>
                <TH>coworker</TH>
                <TH>at</TH>
              </tr>
            </THead>
            <tbody>
              {frames.map((f) => (
                <TRow key={f.seq}>
                  <TD className="font-mono tabular-nums text-muted-foreground">#{f.seq}</TD>
                  <TD>
                    <Chip>{f.kind.replace(/_/g, " ")}</Chip>
                  </TD>
                  <TD>
                    <span className="font-mono text-[length:var(--t-11)]" title={f.bodyDigest}>
                      {shortDigest(f.bodyDigest)}
                    </span>
                  </TD>
                  <TD className="text-muted-foreground">{f.coworkerId ?? "system"}</TD>
                  <TD className="tabular-nums text-muted-foreground">{fmtDate(f.at)}</TD>
                </TRow>
              ))}
            </tbody>
          </TableFrame>
          {frames.length === 0 && (
            <EmptyLine>The journal for this run is empty — no frames were recorded.</EmptyLine>
          )}
        </>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Grammar playground (durable.grammarCheck)
   ------------------------------------------------------------------------- */

function GrammarPlayground(): React.JSX.Element {
  const [tool, setTool] = useState("fs.write_file");
  const [argsText, setArgsText] = useState('{\n  "path": "notes.md",\n  "content": "hello"\n}');

  const check = useMutation({
    mutationFn: async (payload: { tool: string; args: Record<string, unknown> }) => {
      const verdict = asVerdict(
        await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableGrammarCheck, {
          tool: payload.tool,
          args: payload.args,
        }),
      );
      if (verdict === null) {
        throw new Error("the grammar engine returned an unreadable verdict");
      }
      return verdict;
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const submit = (): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(argsText);
    } catch {
      toast.error("Arguments must parse as JSON before the grammar can see them");
      return;
    }
    if (!isRecord(parsed)) {
      toast.error("Arguments must be a JSON object — the grammar validates objects");
      return;
    }
    const name = tool.trim();
    if (name.length === 0) {
      toast.error("Name the tool the call targets");
      return;
    }
    check.mutate({ tool: name, args: parsed });
  };

  const verdict = check.data ?? null;

  return (
    <Panel
      icon={FlaskConical}
      title="Grammar playground"
      sub="would this candidate tool call parse against its grammar?"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={tool}
          onChange={(e) => setTool(e.target.value)}
          placeholder="tool name, e.g. fs.write_file"
          aria-label="Tool name"
          spellCheck={false}
          className="h-8 min-w-40 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Button
          size="sm"
          disabled={check.isPending || tool.trim().length === 0}
          onClick={submit}
        >
          {check.isPending ? "Checking…" : "Check call"}
        </Button>
      </div>
      <Textarea
        value={argsText}
        onChange={(e) => setArgsText(e.target.value)}
        rows={5}
        aria-label="Tool arguments as JSON"
        spellCheck={false}
        className="min-h-20 font-mono text-[length:var(--t-12)]"
      />

      {verdict === null && (
        <EmptyLine>
          No verdict yet — check a candidate call to see its structural issues and any coercions
          the engine would apply.
        </EmptyLine>
      )}

      {verdict !== null && (
        <>
          <div
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 py-2"
            data-testid="dur-verdict"
          >
            <span
              className={
                verdict.passed
                  ? "text-[length:var(--t-12)] font-medium text-success"
                  : "text-[length:var(--t-12)] font-medium text-destructive"
              }
            >
              {verdict.passed
                ? `${verdict.tool} parsed clean`
                : `${verdict.tool} failed the grammar — ${verdict.issues.length} issue${verdict.issues.length === 1 ? "" : "s"}`}
            </span>
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              {fmtDate(verdict.at)}
            </span>
          </div>

          {verdict.issues.length > 0 && (
            <TableFrame>
              <THead>
                <tr>
                  <TH>path</TH>
                  <TH>rule</TH>
                  <TH>message</TH>
                </tr>
              </THead>
              <tbody>
                {verdict.issues.map((issue) => (
                  <TRow key={`${issue.path}-${issue.rule}-${issue.message}`}>
                    <TD>
                      <Mono>{issue.path}</Mono>
                    </TD>
                    <TD>
                      <Chip tone="warning">{issue.rule}</Chip>
                    </TD>
                    <TD className="whitespace-normal text-muted-foreground">{issue.message}</TD>
                  </TRow>
                ))}
              </tbody>
            </TableFrame>
          )}

          {verdict.coercions.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">
                Coercions applied
              </h3>
              <ul className="flex flex-wrap gap-2">
                {verdict.coercions.map((c) => (
                  <li key={`${c.from}-${c.to}`} className="flex items-center gap-1">
                    <Mono>{c.from}</Mono> <span className="text-muted-foreground">→</span>{" "}
                    <Mono>{c.to}</Mono>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Idempotency checker (durable.idempotency)
   ------------------------------------------------------------------------- */

function IdempotencyChecker(): React.JSX.Element {
  const [tool, setTool] = useState("mail.send");
  const [argsText, setArgsText] = useState(
    '{\n  "to": "ops@selfimpulse.dev",\n  "subject": "daily digest"\n}',
  );
  const [scope, setScope] = useState("global");

  const check = useMutation({
    mutationFn: async (payload: { tool: string; args: Record<string, unknown>; scope: string }) => {
      const result = asIdempotencyView(
        await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.durableIdempotency, {
          tool: payload.tool,
          args: payload.args,
          scope: payload.scope,
        }),
      );
      if (result === null) {
        throw new Error("the idempotency registry returned an unreadable record");
      }
      return result;
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const submit = (): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(argsText);
    } catch {
      toast.error("Arguments must parse as JSON to compute the idempotency key");
      return;
    }
    if (!isRecord(parsed)) {
      toast.error("Arguments must be a JSON object — keys are computed over (tool, args, scope)");
      return;
    }
    check.mutate({ tool: tool.trim(), args: parsed, scope: scope.trim() || "global" });
  };

  const result = check.data ?? null;

  return (
    <Panel
      icon={Ban}
      title="Idempotency checker"
      sub="would a repeat of this effect be suppressed inside its window?"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={tool}
          onChange={(e) => setTool(e.target.value)}
          placeholder="tool name, e.g. mail.send"
          aria-label="Tool name for the idempotency key"
          spellCheck={false}
          className="h-8 min-w-40 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Input
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          placeholder="scope"
          aria-label="Run scope for the idempotency key"
          spellCheck={false}
          className="h-8 w-32 font-mono text-[length:var(--t-12)]"
        />
        <Button size="sm" disabled={check.isPending || tool.trim().length === 0} onClick={submit}>
          {check.isPending ? "Computing…" : "Check repeat"}
        </Button>
      </div>
      <Textarea
        value={argsText}
        onChange={(e) => setArgsText(e.target.value)}
        rows={4}
        aria-label="Tool arguments for the idempotency key"
        spellCheck={false}
        className="min-h-16 font-mono text-[length:var(--t-12)]"
      />

      {result === null && (
        <EmptyLine>
          No key computed yet — check a tool call to see its deterministic key and dedupe window.
        </EmptyLine>
      )}

      {result !== null && (
        <article
          className="flex flex-col gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-2"
          data-testid="dur-idem"
        >
          <header className="flex flex-wrap items-center gap-2">
            <Chip tone={result.suppressed ? "warning" : "success"}>
              {result.suppressed ? "suppressed — repeat inside the window" : "first claim — the effect may run"}
            </Chip>
            <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              {result.record.tool}
            </span>
          </header>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {(
              [
                ["key", <Mono key="k">{result.record.key}</Mono>],
                ["first seen", fmtDate(result.record.firstSeenAt)],
                ["window", fmtWindow(result.record.windowMs)],
                ["repeats suppressed", String(result.record.suppressed)],
                ["receipt", <Mono key="r">{result.record.receiptId ?? "not yet executed"}</Mono>],
              ] as [string, React.ReactNode][]
            ).map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between gap-3">
                <dt className="text-[length:var(--t-11)] text-muted-foreground">
                  {k}
                </dt>
                <dd className="min-w-0 truncate text-[length:var(--t-12)] text-foreground">{v}</dd>
              </div>
            ))}
          </dl>
        </article>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Root
   ------------------------------------------------------------------------- */

/** The durable-execution console. */
export function DurableOpsView(): React.JSX.Element {
  return (
    <SovereignPage
      title="Durable ops"
      subtitle="Long jobs that survive a restart, and can be undone step by step."
      meta={
        <span className="flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
          <ListChecks className="size-3.5" /> durable plane
        </span>
      }
    >
      <RunInspector />
      <OpenSuspensions />
      <JournalBrowser />
      <GrammarPlayground />
      <IdempotencyChecker />
    </SovereignPage>
  );
}

/** Module entry: the sovereign subtree mounts its own query provider. */
export default function DurableView(): React.JSX.Element {
  return (
    <SovereignQueryProvider>
      <DurableOpsView />
    </SovereignQueryProvider>
  );
}
