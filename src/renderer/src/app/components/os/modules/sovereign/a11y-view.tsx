"use client";

/* ============================================================================
   SOVEREIGN · ACCESSIBILITY
   ----------------------------------------------------------------------------
   Zero-screenshot OS control: the OS driven through the unified
   accessibility tree. Bridge status (the platform adapters registered on
   this machine), the tree inspector (a real capture or a raw tree read,
   sliced to an honest window, rows selectable), the step planner (intent →
   resolved step → gated execute; irreversible steps demand an explicit
   confirm), the batch ledger (verdicts + mid-batch pause points) and the
   vision fallback for UIs the tree cannot see.

   Every response arrives as `unknown` and is narrowed here. No fixture
   trees, no sample steps.
   ========================================================================= */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/orbit-toast";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clipboard,
  Eye,
  ListTree,
  MousePointerClick,
  Play,
  Route,
  ScanEye,
  TriangleAlert,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  SOVEREIGN_CHANNELS,
  invokeSovereignOrThrow,
  isRecord,
  relTime,
  str,
} from "@/lib/sovereign-bridge";
import {
  Chip,
  EmptyLine,
  ErrorLine,
  Mono,
  Panel,
  PanelLoading,
  SELECT_CLASS,
  ShareBar,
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
   View models
   ------------------------------------------------------------------------- */

interface A11yElement {
  ref: string;
  parent: string | null;
  role: string;
  name: string;
  value: string | null;
  states: string[];
  bounds: { x: number; y: number; w: number; h: number } | null;
  actions: string[];
  application: string;
  depth: number;
}

interface A11yStep {
  elementRef: string;
  action: string;
  text: string | null;
  background: boolean;
  consequence: "read_only" | "reversible" | "irreversible";
}

interface A11yBatch {
  id: string;
  runId: string | null;
  steps: A11yStep[];
  inspection: { verdict: "allow" | "ask" | "block"; pauseBefore: number[]; detail: string };
  createdAt: string;
}

interface TreeRead {
  source: "snapshot" | "tree";
  elements: A11yElement[];
  bridge: string;
  target: string;
  captureMs: number | null;
  visionAssisted: boolean;
  count: number;
}

interface CandidateRow {
  label: string;
  confidence: number;
  bounds: { x: number; y: number; w: number; h: number };
}

interface VisionRead {
  candidates: CandidateRow[];
  dedupedCount: number;
  zoomPasses: number;
}

/* ---------------------------------------------------------------------------
   Narrowing
   ------------------------------------------------------------------------- */

const A11Y_STATES: readonly string[] = [
  "focusable",
  "focused",
  "editable",
  "checked",
  "selected",
  "disabled",
  "expanded",
];

const A11Y_ACTIONS: readonly string[] = [
  "click",
  "focus",
  "set_value",
  "select",
  "toggle",
  "scroll",
  "activate",
];

function isBridgeName(value: unknown): boolean {
  return value === "atspi" || value === "uia" || value === "axapi" || value === "dom";
}

function toBridges(raw: unknown): string[] {
  if (!isRecord(raw) || !Array.isArray(raw.bridges)) return [];
  const out: string[] = [];
  for (const b of raw.bridges) {
    if (isBridgeName(b) && typeof b === "string" && !out.includes(b)) out.push(b);
  }
  return out;
}

function toElement(row: unknown): A11yElement | null {
  if (!isRecord(row) || typeof row.ref !== "string" || typeof row.role !== "string") return null;
  return {
    ref: row.ref,
    parent: typeof row.parent === "string" ? row.parent : null,
    role: row.role,
    name: str(row.name),
    value: typeof row.value === "string" ? row.value : null,
    states: Array.isArray(row.states)
      ? row.states.filter((s): s is string => typeof s === "string" && A11Y_STATES.includes(s))
      : [],
    bounds: isRecord(row.bounds)
      ? {
          x: typeof row.bounds.x === "number" ? row.bounds.x : 0,
          y: typeof row.bounds.y === "number" ? row.bounds.y : 0,
          w: typeof row.bounds.w === "number" ? row.bounds.w : 0,
          h: typeof row.bounds.h === "number" ? row.bounds.h : 0,
        }
      : null,
    actions: Array.isArray(row.actions)
      ? row.actions.filter((a): a is string => typeof a === "string" && A11Y_ACTIONS.includes(a))
      : [],
    application: str(row.application, "(unknown app)"),
    depth: typeof row.depth === "number" && Number.isFinite(row.depth) ? row.depth : 0,
  };
}

function toTreeReadFromSnapshot(raw: unknown, target: string): TreeRead | null {
  if (!isRecord(raw) || !Array.isArray(raw.elements)) return null;
  const elements = raw.elements.map(toElement).filter((e): e is A11yElement => e !== null);
  return {
    source: "snapshot",
    elements,
    bridge: str(raw.bridge, "(unknown bridge)"),
    target: str(raw.target, target),
    captureMs:
      typeof raw.captureMs === "number" && Number.isFinite(raw.captureMs) ? raw.captureMs : null,
    visionAssisted: raw.visionAssisted === true,
    count: elements.length,
  };
}

function toTreeReadFromTree(raw: unknown, target: string): TreeRead | null {
  if (!isRecord(raw) || !Array.isArray(raw.elements)) return null;
  const elements = raw.elements.map(toElement).filter((e): e is A11yElement => e !== null);
  const count =
    typeof raw.count === "number" && Number.isFinite(raw.count) ? raw.count : elements.length;
  return {
    source: "tree",
    elements,
    bridge: "—",
    target,
    captureMs: null,
    visionAssisted: false,
    count,
  };
}

function isStepAction(value: unknown): value is string {
  return typeof value === "string" && A11Y_ACTIONS.includes(value);
}

function isConsequence(value: unknown): value is A11yStep["consequence"] {
  return value === "read_only" || value === "reversible" || value === "irreversible";
}

function toStep(raw: unknown): A11yStep | null {
  if (!isRecord(raw) || typeof raw.elementRef !== "string" || !isStepAction(raw.action)) return null;
  return {
    elementRef: raw.elementRef,
    action: raw.action,
    text: typeof raw.text === "string" ? raw.text : null,
    background: raw.background === true,
    consequence: isConsequence(raw.consequence) ? raw.consequence : "reversible",
  };
}

function toBatches(raw: unknown): A11yBatch[] {
  if (!isRecord(raw) || !Array.isArray(raw.batches)) return [];
  const out: A11yBatch[] = [];
  for (const row of raw.batches) {
    if (!isRecord(row) || typeof row.id !== "string" || !Array.isArray(row.steps)) continue;
    const inspection = isRecord(row.inspection) ? row.inspection : {};
    const verdict =
      inspection.verdict === "allow" || inspection.verdict === "ask" || inspection.verdict === "block"
        ? inspection.verdict
        : "allow";
    out.push({
      id: row.id,
      runId: typeof row.runId === "string" ? row.runId : null,
      steps: row.steps.map(toStep).filter((s): s is A11yStep => s !== null),
      inspection: {
        verdict,
        pauseBefore: Array.isArray(inspection.pauseBefore)
          ? inspection.pauseBefore.filter(
              (n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0,
            )
          : [],
        detail: str(inspection.detail, "—"),
      },
      createdAt: str(row.createdAt),
    });
  }
  return out;
}

function toVision(raw: unknown): VisionRead | null {
  if (!isRecord(raw) || !Array.isArray(raw.candidates)) return null;
  const candidates: CandidateRow[] = [];
  for (const c of raw.candidates) {
    if (!isRecord(c) || typeof c.label !== "string") continue;
    const b = isRecord(c.bounds) ? c.bounds : {};
    candidates.push({
      label: c.label,
      confidence:
        typeof c.confidence === "number" ? Math.min(1, Math.max(0, c.confidence)) : 0,
      bounds: {
        x: typeof b.x === "number" ? b.x : 0,
        y: typeof b.y === "number" ? b.y : 0,
        w: typeof b.w === "number" ? b.w : 0,
        h: typeof b.h === "number" ? b.h : 0,
      },
    });
  }
  return {
    candidates,
    dedupedCount:
      typeof raw.dedupedCount === "number" && Number.isFinite(raw.dedupedCount)
        ? raw.dedupedCount
        : 0,
    zoomPasses:
      typeof raw.zoomPasses === "number" && Number.isFinite(raw.zoomPasses) ? raw.zoomPasses : 0,
  };
}

/** How many element rows the inspector renders (the honest window). */
const MAX_ROWS = 200;

/* ---------------------------------------------------------------------------
   Queries
   ------------------------------------------------------------------------- */

const QK_BRIDGES = ["a11y", "bridges"] as const;
const QK_BATCHES = ["a11y", "batches"] as const;

function useA11yBridges() {
  return useQuery<string[]>({
    queryKey: QK_BRIDGES,
    queryFn: async () => toBridges(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yBridges, {})),
    retryOnMount: false,
  });
}

function useA11yBatches() {
  return useQuery<A11yBatch[]>({
    queryKey: QK_BATCHES,
    queryFn: async () =>
      toBatches(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yBatches, { limit: 25 })),
    retryOnMount: false,
  });
}

/* ---------------------------------------------------------------------------
   Bridges header
   ------------------------------------------------------------------------- */

function BridgesHeader(): React.JSX.Element {
  const bridges = useA11yBridges();
  const list = bridges.data ?? [];

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="a11y-bridges">
      <ScanEye className="size-3.5 text-muted-foreground" />
      {bridges.isLoading ? (
        <span className="text-[length:var(--t-11)] text-muted-foreground">
          reading registered bridges…
        </span>
      ) : bridges.isError ? (
        <span className="text-[length:var(--t-11)] text-destructive" role="alert">
          bridge registry unreadable — {bridges.error.message}
        </span>
      ) : list.length === 0 ? (
        <span className="text-[length:var(--t-11)] text-muted-foreground">
          no platform bridges registered on this machine — the a11y engine has no adapter to talk to
        </span>
      ) : (
        list.map((b) => (
          <Chip key={b} tone="ring">
            {b}
          </Chip>
        ))
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Tree inspector
   ------------------------------------------------------------------------- */

function TreeInspector({
  target,
  onTargetChange,
}: {
  target: string;
  onTargetChange: (next: string) => void;
}): React.JSX.Element {
  const [read, setRead] = useState<TreeRead | null>(null);
  const [selectedRef, setSelectedRef] = useState<string | null>(null);

  const capture = useMutation({
    mutationFn: async (payload: { target: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11ySnapshot, payload),
    onSuccess: (raw, payload) => {
      const next = toTreeReadFromSnapshot(raw, payload.target);
      if (next === null) {
        toast.error("The bridge returned no tree for that target");
        return;
      }
      setRead(next);
      setSelectedRef(null);
      toast.success(`Snapshot: ${next.elements.length} elements via ${next.bridge}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const readTree = useMutation({
    mutationFn: async (payload: { target: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yTree, payload),
    onSuccess: (raw, payload) => {
      const next = toTreeReadFromTree(raw, payload.target);
      if (next === null) {
        toast.error("The tree read returned no elements");
        return;
      }
      setRead(next);
      setSelectedRef(null);
      toast.success(`Tree read: ${next.count} elements`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const busy = capture.isPending || readTree.isPending;
  const ready = target.trim().length > 0 && !busy;
  const elements = read?.elements ?? [];
  const visible = elements.slice(0, MAX_ROWS);
  const selected = elements.find((e) => e.ref === selectedRef) ?? null;

  return (
    <Panel
      icon={ListTree}
      title="Tree inspector"
      sub="the accessibility tree of one window or page — never a screenshot"
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) capture.mutate({ target: target.trim() });
        }}
      >
        <Input
          value={target}
          onChange={(e) => onTargetChange(e.target.value)}
          placeholder="target window or page title (e.g. System Settings)"
          aria-label="A11y target"
          spellCheck={false}
          className="h-8 min-w-48 flex-1 text-[length:var(--t-12)]"
        />
        <Button type="submit" size="sm" disabled={!ready}>
          <ScanEye /> {capture.isPending ? "Capturing…" : "Capture snapshot"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!ready}
          onClick={() => readTree.mutate({ target: target.trim() })}
        >
          <ListTree /> {readTree.isPending ? "Reading…" : "Read tree"}
        </Button>
      </form>

      {read === null ? (
        <EmptyLine>
          No capture yet. Name the window or page above and capture — the tree arrives with every
          element the platform bridge can see, ref ids first.
        </EmptyLine>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2" data-testid="a11y-read-meta">
            <Chip tone="ring">{read.bridge}</Chip>
            <Mono>{read.target}</Mono>
            {read.captureMs !== null && (
              <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {read.captureMs.toFixed(1)}ms capture
              </span>
            )}
            {read.visionAssisted && (
              <span className="flex items-center gap-1 text-[length:var(--t-11)] text-warning">
                <Eye className="size-3" /> vision-assisted fallback contributed
              </span>
            )}
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              {read.source === "snapshot" ? "snapshot read" : "tree read"}
            </span>
          </div>

          {elements.length === 0 ? (
            <EmptyLine>
              The bridge answered but sees no elements for this target — check the window title,
              or the page may not expose its accessibility tree yet.
            </EmptyLine>
          ) : (
            <>
              {elements.length > MAX_ROWS && (
                <p className="text-[length:var(--t-11)] text-muted-foreground" data-testid="a11y-slice-note">
                  showing {MAX_ROWS} of {elements.length} elements — the full tree stays in the
                  snapshot; narrow the target to inspect deeper.
                </p>
              )}
              <TableFrame className="max-h-80">
                <THead>
                  <tr>
                    <TH>Ref</TH>
                    <TH>Role</TH>
                    <TH>Name</TH>
                    <TH>States</TH>
                    <TH>Actions</TH>
                  </tr>
                </THead>
                <tbody>
                  {visible.map((el) => {
                    const toggle = () => setSelectedRef(el.ref === selectedRef ? null : el.ref);
                    const onCellKeyDown = (e: React.KeyboardEvent<HTMLTableCellElement>) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggle();
                      }
                    };
                    const cellInteractiveProps = {
                      role: "button" as const,
                      tabIndex: 0,
                      onClick: toggle,
                      onKeyDown: onCellKeyDown,
                    };
                    return (
                    <TRow
                      key={el.ref}
                      className={
                        el.ref === selectedRef
                          ? "cursor-pointer bg-ring/10 hover:bg-ring/15"
                          : "cursor-pointer"
                      }
                    >
                      <TD
                        {...cellInteractiveProps}
                        className="font-mono text-[length:var(--t-11)] text-ring"
                      >
                        {el.ref}
                      </TD>
                      <TD {...cellInteractiveProps}>
                        <Chip>{el.role}</Chip>
                      </TD>
                      <TD
                        {...cellInteractiveProps}
                        className="max-w-56"
                      >
                        <span className="block truncate" title={el.name}>
                          {el.name.length > 0 ? el.name : "—"}
                        </span>
                      </TD>
                      <TD {...cellInteractiveProps}>
                        <span className="flex flex-wrap gap-1">
                          {el.states.length === 0 ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            el.states.map((s) => (
                              <Chip key={s} tone="ring">
                                {s}
                              </Chip>
                            ))
                          )}
                        </span>
                      </TD>
                      <TD {...cellInteractiveProps}>
                        <span className="flex flex-wrap gap-1">
                          {el.actions.length === 0 ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            el.actions.map((a) => <Chip key={a}>{a}</Chip>)
                          )}
                        </span>
                      </TD>
                    </TRow>
                    );
                  })}
                </tbody>
              </TableFrame>

              {selected !== null && (
                <div
                  className="flex flex-col gap-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-2"
                  data-testid="a11y-element-detail"
                >
                  <span className="flex items-center gap-1.5 text-[length:var(--t-12)] font-semibold text-foreground">
                    <MousePointerClick className="size-3" /> {selected.ref} · {selected.role}
                  </span>
                  <DetailGrid
                    rows={[
                      ["name", selected.name.length > 0 ? selected.name : "—"],
                      ["value", selected.value ?? "—"],
                      ["application", selected.application],
                      ["parent", selected.parent ?? "(root)"],
                      [
                        "bounds",
                        selected.bounds !== null
                          ? `${selected.bounds.x},${selected.bounds.y} · ${selected.bounds.w}×${selected.bounds.h}`
                          : "not reported",
                      ],
                      ["depth", String(selected.depth)],
                    ]}
                  />
                </div>
              )}
            </>
          )}
        </>
      )}
    </Panel>
  );
}

function DetailGrid({ rows }: { rows: [string, string][] }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
            {k}
          </dt>
          <dd className="min-w-0 truncate text-[length:var(--t-12)] text-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------------------------------------------------------------------------
   Step planner
   ------------------------------------------------------------------------- */

const DEFAULT_ROLES: readonly string[] = [
  "button",
  "text_field",
  "checkbox",
  "link",
  "window",
  "text",
  "toggle",
  "menu",
  "tab",
];

function StepPlanner({ target }: { target: string }): React.JSX.Element {
  const [role, setRole] = useState("button");
  const [name, setName] = useState("");
  const [action, setAction] = useState("click");
  const [text, setText] = useState("");
  const [step, setStep] = useState<A11yStep | null>(null);
  const [confirmIrreversible, setConfirmIrreversible] = useState(false);

  const plan = useMutation({
    mutationFn: async (payload: {
      target: string;
      role: string;
      name: string;
      action: string;
      text?: string;
    }) => invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yPlan, payload),
    onSuccess: (raw) => {
      const next = toStep(raw);
      if (next === null) {
        toast.error("The planner could not resolve that intent into a step");
        return;
      }
      setStep(next);
      setConfirmIrreversible(false);
      toast.success(`Planned: ${next.action} on ${next.elementRef} (${next.consequence})`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const execute = useMutation({
    mutationFn: async (payload: { step: A11yStep }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yExecute, payload),
    onSuccess: (_raw, payload) => {
      toast.success(`Executed ${payload.step.action} on ${payload.step.elementRef}`);
      setStep(null);
      setConfirmIrreversible(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const planReady = !plan.isPending && target.trim().length > 0 && name.trim().length > 0;

  const fireExecute = (): void => {
    if (step === null) return;
    if (step.consequence === "irreversible" && !confirmIrreversible) {
      setConfirmIrreversible(true);
      return;
    }
    execute.mutate({ step });
  };

  return (
    <Panel
      icon={Route}
      title="Step planner"
      sub="intent in, resolved step out — planned against the live tree, not pixels"
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (planReady) {
            const payload: {
              target: string;
              role: string;
              name: string;
              action: string;
              text?: string;
            } = { target: target.trim(), role, name: name.trim(), action };
            if (action === "set_value" && text.length > 0) payload.text = text;
            plan.mutate(payload);
          }
        }}
      >
        <select
          className={SELECT_CLASS}
          value={role}
          onChange={(e) => setRole(e.target.value)}
          aria-label="Element role"
        >
          {DEFAULT_ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="element accessible name (e.g. Save button)"
          aria-label="Element name"
          className="h-8 min-w-40 flex-1 text-[length:var(--t-12)]"
        />
        <select
          className={SELECT_CLASS}
          value={action}
          onChange={(e) => setAction(e.target.value)}
          aria-label="Action"
        >
          {A11Y_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        {action === "set_value" && (
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="text to type"
            aria-label="Text to set"
            className="h-8 min-w-40 flex-1 text-[length:var(--t-12)]"
          />
        )}
        <Button type="submit" size="sm" disabled={!planReady}>
          <Play /> {plan.isPending ? "Planning…" : "Plan step"}
        </Button>
      </form>

      {target.trim().length === 0 && (
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          Set the target window in the tree inspector above first.
        </p>
      )}

      {step !== null && (
        <div
          className="flex flex-col gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-2"
          data-testid="a11y-step-card"
        >
          <header className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1 text-[length:var(--t-12)] font-semibold text-foreground">
              <MousePointerClick className="size-3" /> {step.action}
            </span>
            <Mono>{step.elementRef}</Mono>
            <Chip tone={toneFor(step.consequence)}>{step.consequence}</Chip>
          </header>
          <DetailGrid
            rows={[
              ["text", step.text ?? "—"],
              ["background", step.background ? "runs without stealing focus" : "takes focus to run"],
            ]}
          />
          {step.consequence === "irreversible" && confirmIrreversible ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/8 px-2.5 py-2"
              data-testid="a11y-irreversible-confirm"
            >
              <span className="flex min-w-48 flex-1 items-center gap-1.5 text-[length:var(--t-12)] text-destructive">
                <TriangleAlert className="size-3.5 shrink-0" />
                This step is irreversible. The kernel gates it — executing acts on the OS now and
                cannot be undone.
              </span>
              <Button
                variant="destructive"
                size="sm"
                disabled={execute.isPending}
                onClick={() => execute.mutate({ step })}
              >
                <AlertTriangle /> {execute.isPending ? "Executing…" : "Execute anyway"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={execute.isPending}
                onClick={() => setConfirmIrreversible(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={execute.isPending} onClick={fireExecute}>
                <CheckCircle2 />{" "}
                {execute.isPending
                  ? "Executing…"
                  : step.consequence === "irreversible"
                    ? "Execute (irreversible…)"
                    : "Execute step"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStep(null);
                  setConfirmIrreversible(false);
                }}
              >
                Discard step
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Batch ledger
   ------------------------------------------------------------------------- */

function BatchLedger(): React.JSX.Element {
  const qc = useQueryClient();
  const batches = useA11yBatches();
  const rows = batches.data ?? [];

  return (
    <Panel
      icon={Clipboard}
      title="Batch ledger"
      sub="gated step batches — verdicts and mid-batch pause points"
    >
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={batches.isFetching}
          onClick={() => void qc.invalidateQueries({ queryKey: QK_BATCHES })}
        >
          <Clipboard /> {batches.isFetching ? "Reading…" : "Refresh ledger"}
        </Button>
      </div>

      {batches.isError ? (
        <ErrorLine>The batch ledger could not be read — {batches.error.message}.</ErrorLine>
      ) : rows.length === 0 ? (
        <EmptyLine>
          No batches recorded yet. When a run drives the OS through several a11y steps, the
          inspector gates the whole batch upfront and journals it here.
        </EmptyLine>
      ) : (
        <ul className="surface-list divide-y divide-border/50 px-3" data-testid="a11y-batches">
          {rows.map((b) => (
            <li key={b.id} className="flex flex-col gap-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Mono>{b.id}</Mono>
                <Chip tone={toneFor(b.inspection.verdict)}>{b.inspection.verdict}</Chip>
                <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {b.steps.length} step(s)
                </span>
                {b.runId !== null && (
                  <span className="text-[length:var(--t-11)] text-muted-foreground" title={b.runId}>
                    run {b.runId.slice(0, 14)}…
                  </span>
                )}
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  {relTime(b.createdAt)}
                </span>
              </div>
              <p
                className="truncate text-[length:var(--t-12)] text-muted-foreground"
                title={b.inspection.detail}
              >
                {b.inspection.detail}
              </p>
              {b.inspection.pauseBefore.length > 0 && (
                <p className="text-[length:var(--t-11)] text-warning">
                  pauses before step {b.inspection.pauseBefore.join(", ")}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Vision fallback
   ------------------------------------------------------------------------- */

function VisionPanel(): React.JSX.Element {
  const [encoded, setEncoded] = useState("");
  const [grounding, setGrounding] = useState<VisionRead | null>(null);

  const ground = useMutation({
    mutationFn: async (payload: { encodedImage: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.a11yVision, payload),
    onSuccess: (raw) => {
      const next = toVision(raw);
      if (next === null) {
        toast.error("The vision grounding returned no candidates");
        return;
      }
      setGrounding(next);
      toast.success(
        `${next.candidates.length} candidate(s) · ${next.dedupedCount} already in the tree`,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const ready = !ground.isPending && encoded.trim().length > 0;

  return (
    <Panel
      icon={Camera}
      title="Vision fallback"
      sub="the explicitly secondary path — only for UIs the tree cannot see"
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) ground.mutate({ encodedImage: encoded.trim() });
        }}
      >
        <Textarea
          value={encoded}
          onChange={(e) => setEncoded(e.target.value)}
          placeholder="base64-encoded image of the canvas / legacy surface…"
          aria-label="Base64-encoded image"
          rows={3}
          spellCheck={false}
          className="font-mono text-[length:var(--t-12)]"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            candidates the tree already covers are deduped; dense regions get zoom passes
          </span>
          <Button type="submit" size="sm" disabled={!ready}>
            <Camera /> {ground.isPending ? "Grounding…" : "Ground elements"}
          </Button>
        </div>
      </form>

      {grounding === null ? (
        <EmptyLine>
          No grounding run in this view yet. The tree is the primary path — this panel exists for
          canvas UIs and legacy apps that genuinely expose no accessibility nodes.
        </EmptyLine>
      ) : grounding.candidates.length === 0 ? (
        <EmptyLine>The model proposed no regions for that image.</EmptyLine>
      ) : (
        <div className="flex flex-col gap-1.5">
          {grounding.candidates.map((c, i) => (
            <div key={`${c.label}-${i}`} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground">
                {c.label}
              </span>
              <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                {c.bounds.x},{c.bounds.y} · {c.bounds.w}×{c.bounds.h}
              </span>
              <ShareBar value={c.confidence} className="w-24 shrink-0" label={`${c.label} confidence`} />
              <span className="w-10 shrink-0 text-right text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {(c.confidence * 100).toFixed(0)}%
              </span>
            </div>
          ))}
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            {grounding.dedupedCount} deduped against the tree · {grounding.zoomPasses} zoom pass(es)
          </p>
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Root
   ------------------------------------------------------------------------- */

/** The accessibility console (inner, provider already mounted). */
export function AccessibilityView(): React.JSX.Element {
  const bridges = useA11yBridges();
  const batches = useA11yBatches();
  const [target, setTarget] = useState("");

  const loading = bridges.isLoading || batches.isLoading;

  return (
    <SovereignPage
      title="Accessibility"
      subtitle="How agents read and use the apps on this computer."
      meta={<BridgesHeader />}
    >
      {loading ? (
        <PanelLoading lines={4} label="Reading a11y state" />
      ) : (
        <>
          <TreeInspector target={target} onTargetChange={setTarget} />
          <StepPlanner target={target} />
          <BatchLedger />
          <VisionPanel />
        </>
      )}
    </SovereignPage>
  );
}

/** Module entry. */
export default function A11yModule(): React.JSX.Element {
  return (
    <SovereignQueryProvider>
      <AccessibilityView />
    </SovereignQueryProvider>
  );
}
