// todo.md — the living plan file (Spec §3.3 protocol, §5.1 U1, §4.2 plan review).
/**
 * todo.md is the human-facing mirror of the plan: the planner renders it,
 * the executor updates the checklist marks as steps run, the context engine
 * re-injects it at the prompt tail, and — the ultimate human-in-the-loop
 * channel — the USER can edit it mid-run; {@link TodoManager.readUserEdits}
 * detects external modification and parses the statuses back out so the
 * runtime can surface a plan review (Spec §4.2 plan-review gate).
 *
 * File layout (Spec §5.1 scratchpad): `<workspaceRoot>/.co-work/runs/<runId>/todo.md`.
 *
 * All writes are atomic-ish: content goes to `<path>.tmp` first, then
 * `fs.rename` swaps it into place — a reader (or a crash) never observes a
 * half-written checklist. Digest bookkeeping (`fnvDigest16`) powers both the
 * `todo.updated` event payload and external-edit detection: the manager
 * remembers the last digest IT wrote, and any on-disk divergence from that
 * baseline is, by definition, not the executor's doing.
 */

import { planToTodoMd, todoMdToStatuses, type Plan, type PlanStep, type StepStatus } from "../shared/plan";
import type { HostFs } from "../host/types";
import { countLines } from "../shared/text";
import { joinPath, parentDir } from "./checkpoints";
import { fnvDigest16, type ExecutorEvents } from "./types";

// ---------------------------------------------------------------------------
// IO bundle + results
// ---------------------------------------------------------------------------

/** Host/event capabilities each TodoManager call needs. */
export interface TodoIo {
  fs: HostFs;
  events: ExecutorEvents;
  /** ISO clock (kept in the bundle for signature parity with other IOs). */
  clock: () => string;
}

/** Which component caused a todo.md write — matches the event payload enum. */
export type TodoTrigger = "planner" | "executor" | "user" | "restore";

/** Outcome of a write (full render or in-place mark sync). */
export interface TodoWriteResult {
  path: string;
  contentDigest: string;
  lines: number;
  /** True when the on-disk content actually changed (digest differs). */
  changed: boolean;
  /** True when nothing was written (file missing, dir failure, no-op sync). */
  skipped: boolean;
}

/** Outcome of {@link TodoManager.readUserEdits}. */
export interface UserEditProbe {
  /** True when the file's digest differs from the last digest WE wrote. */
  changed: boolean;
  /** Parsed checklist statuses (populated only when `changed`). */
  statuses: Map<string, StepStatus>;
  /** Current on-disk digest. */
  contentDigest: string;
  /** Raw file content (for the plan-review diff view). */
  content: string;
}

/** Snapshot of the current checklist state parsed off disk. */
export interface TodoStatusSnapshot {
  ok: boolean;
  statuses: Map<string, StepStatus>;
  contentDigest: string;
  lines: number;
}

// ---------------------------------------------------------------------------
// Checklist mark vocabulary
// ---------------------------------------------------------------------------

/** Status → todo.md checkbox mark (mirror of `planToTodoMd`'s marks). */
const STATUS_TO_MARK: Readonly<Record<StepStatus, string>> = {
  pending: " ",
  ready: " ",
  running: ">",
  done: "x",
  failed: "!",
  skipped: "-",
  awaiting_approval: "?",
};

/** Every mark char that can legally sit inside a checklist box. */
const ANY_MARK_PATTERN = "[ x!->?\\-]";

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

/**
 * Owns todo.md for one run. Construct one per run (the runner does); the
 * manager remembers the last digest IT wrote so
 * {@link TodoManager.readUserEdits} can tell user edits from executor
 * rewrites — the plan-review loop depends on that distinction.
 *
 * Status truth lives in the PLAN; todo.md is a projection. Every method here
 * degrades to a no-op result instead of throwing when the file is missing or
 * unwritable — a broken todo.md must never fail a run (Spec §4: operational
 * failures are values; the trace console shows the skipped write).
 */
export class TodoManager {
  public readonly runId: string;
  private readonly workspaceRoot: string;
  /** Digest of the last content this manager wrote (null before first write). */
  private lastWrittenDigest: string | null = null;

  constructor(runId: string, workspaceRoot: string) {
    this.runId = runId;
    this.workspaceRoot = workspaceRoot;
  }

  /** Absolute path of this run's todo.md. */
  todoPath(): string {
    return joinPath(this.workspaceRoot, ".co-work", "runs", this.runId, "todo.md");
  }

  // -- full renders ----------------------------------------------------------

  /**
   * Render the full plan to todo.md and write it atomically.
   *
   * Emits `todo.updated` with the content digest (fnv-16), line count and
   * trigger. A rewrite with IDENTICAL content (digest match) still emits —
   * the event is the audit trail of renders, not a change detector.
   *
   * @param plan - the plan revision to render.
   * @param io - host/event bundle.
   * @param trigger - who caused the write (planner render, executor sweep,
   *   user-approved edit, checkpoint restore).
   * @returns write result with digest + changed flag.
   */
  async writeFromPlan(plan: Plan, io: TodoIo, trigger: TodoTrigger): Promise<TodoWriteResult> {
    return this.writeContent(planToTodoMd(plan), io, trigger);
  }

  /**
   * Render the plan ONLY when no todo.md exists yet (resume flows where the
   * file survived but the in-memory manager is fresh).
   *
   * @param plan - the plan revision to render when needed.
   * @param io - host/event bundle.
   * @returns write result; `skipped: true` when the file already exists.
   */
  async ensureRendered(plan: Plan, io: TodoIo): Promise<TodoWriteResult> {
    const exists = await io.fs.exists(this.todoPath());
    if (exists) {
      const read = await io.fs.readFile(this.todoPath());
      const digest = read.ok ? fnvDigest16(read.content) : "";
      this.lastWrittenDigest = digest || this.lastWrittenDigest;
      return { path: this.todoPath(), contentDigest: digest, lines: read.ok ? countLines(read.content) : 0, changed: false, skipped: true };
    }
    return this.writeFromPlan(plan, io, "executor");
  }

  // -- mark syncing ----------------------------------------------------------

  /**
   * Update ONE step's checklist mark in place.
   *
   * Convenience wrapper over {@link syncMany} for single-status changes
   * (checkpoints, awaiting-approval marks).
   *
   * @param stepId - the step whose mark changes.
   * @param status - the new status (mapped to its mark char).
   * @param io - host/event bundle.
   * @returns write result (`skipped`/`changed: false` for no-ops).
   */
  async syncStepStatus(stepId: string, status: StepStatus, io: TodoIo): Promise<TodoWriteResult> {
    return this.syncMany(new Map([[stepId, status]]), io);
  }

  /**
   * Apply a BATCH of status marks with a single read-modify-write cycle.
   *
   * The runner calls this once per dispatched batch — N sequential
   * `syncStepStatus` calls would do N reads and N renames for the same file.
   * Line rewrites are anchored on the step id (`- [x] s3 — …`), so titles can
   * change between renders without breaking syncs; steps whose lines are
   * absent (not yet rendered, or removed by a replan) are silently skipped —
   * the plan remains the source of truth.
   *
   * @param updates - step id → new status.
   * @param io - host/event bundle.
   * @returns write result for the whole batch.
   */
  async syncMany(updates: ReadonlyMap<string, StepStatus>, io: TodoIo): Promise<TodoWriteResult> {
    if (updates.size === 0) {
      return { path: this.todoPath(), contentDigest: this.lastWrittenDigest ?? "", lines: 0, changed: false, skipped: true };
    }
    const path = this.todoPath();
    const read = await io.fs.readFile(path);
    if (!read.ok) {
      return { path, contentDigest: "", lines: 0, changed: false, skipped: true };
    }

    let content = read.content;
    let applied = 0;
    for (const [stepId, status] of updates) {
      const mark = STATUS_TO_MARK[status];
      const pattern = new RegExp(`^(\\s*- \\[)${ANY_MARK_PATTERN}(\\] ${escapeRegExp(stepId)} —)`, "m");
      if (!pattern.test(content)) continue;
      content = content.replace(pattern, (_full, lead: string, tail: string) => `${lead}${mark}${tail}`);
      applied += 1;
    }
    if (applied === 0) {
      return { path, contentDigest: fnvDigest16(content), lines: countLines(content), changed: false, skipped: true };
    }
    return this.writeContent(content, io, "executor");
  }

  // -- reading ---------------------------------------------------------------

  /**
   * Parse the CURRENT checklist statuses off disk (no edit detection —
   * used by the runtime for review diffs and by resume to cross-check the
   * projected plan against the file).
   *
   * @param io - host/event bundle.
   * @returns snapshot; `ok: false` when the file is unreadable.
   */
  async currentStatuses(io: TodoIo): Promise<TodoStatusSnapshot> {
    const read = await io.fs.readFile(this.todoPath());
    if (!read.ok) return { ok: false, statuses: new Map(), contentDigest: "", lines: 0 };
    return {
      ok: true,
      statuses: todoMdToStatuses(read.content),
      contentDigest: fnvDigest16(read.content),
      lines: countLines(read.content),
    };
  }

  /**
   * Detect external (user) modification of todo.md.
   *
   * Compares the on-disk digest against the last digest this manager wrote:
   * a difference means a human (or another process) edited the checklist.
   * The statuses are parsed back out (only on change) so the runtime can
   * surface a plan review — reordering, unchecking, or failing steps by hand
   * is first-class input (Spec §5.1 user transparency).
   *
   * After a review the runtime calls {@link writeFromPlan} again, which
   * resets the baseline — the probe reports each external edit exactly once.
   *
   * @param io - host/event bundle.
   * @returns the probe result; `changed: false` when the file is unchanged,
   *   missing, or no executor write happened yet (nothing to compare to).
   */
  async readUserEdits(io: TodoIo): Promise<UserEditProbe> {
    const read = await io.fs.readFile(this.todoPath());
    if (!read.ok) {
      return { changed: false, statuses: new Map(), contentDigest: "", content: "" };
    }
    const digest = fnvDigest16(read.content);
    const changed = this.lastWrittenDigest !== null && digest !== this.lastWrittenDigest;
    return {
      changed,
      statuses: changed ? todoMdToStatuses(read.content) : new Map(),
      contentDigest: digest,
      content: read.content,
    };
  }

  /**
   * Baseline digest after a RESTORE: checkpoint restores may have rolled the
   * file back to an older render; adopting that digest prevents a false
   * "user edit" detection on the next probe. Emits `todo.updated` with the
   * `restore` trigger so the audit trail records the rollback.
   *
   * @param io - host/event bundle.
   */
  async adoptRestoredBaseline(io: TodoIo): Promise<void> {
    const read = await io.fs.readFile(this.todoPath());
    this.lastWrittenDigest = read.ok ? fnvDigest16(read.content) : null;
    await this.emitUpdated(read.ok ? read.content : "", "restore", io);
  }

  // -- internals -------------------------------------------------------------

  /**
   * Write content through the tmp+rename dance and emit `todo.updated`.
   *
   * WHY rename: `HostFs.writeFile` is not atomic across crash boundaries; a
   * reader mid-write would see a truncated checklist. The `.tmp` neighbor on
   * the same filesystem makes the swap atomic in practice (same trick the
   * config writers use).
   */
  private async writeContent(content: string, io: TodoIo, trigger: TodoTrigger): Promise<TodoWriteResult> {
    const path = this.todoPath();
    const tmp = `${path}.tmp`;
    const parent = parentDir(path);

    const made = await io.fs.mkdir(parent, { recursive: true });
    if (!made.ok) {
      // Without the directory we cannot write; report skipped rather than
      // throw — todo.md is a projection, its loss must not fail the run.
      return { path, contentDigest: "", lines: 0, changed: false, skipped: true };
    }

    const written = await io.fs.writeFile(tmp, content, { createDirs: true });
    if (!written.ok) {
      return { path, contentDigest: "", lines: 0, changed: false, skipped: true };
    }
    const renamed = await io.fs.rename(tmp, path);
    if (!renamed.ok) {
      return { path, contentDigest: "", lines: 0, changed: false, skipped: true };
    }

    const digest = fnvDigest16(content);
    const previous = this.lastWrittenDigest;
    this.lastWrittenDigest = digest;
    await this.emitUpdated(content, trigger, io);
    return { path, contentDigest: digest, lines: countLines(content), changed: previous !== digest, skipped: false };
  }

  /** Emit the `todo.updated` event for freshly written (or restored) content. */
  private async emitUpdated(content: string, trigger: TodoTrigger, io: TodoIo): Promise<void> {
    const digest = fnvDigest16(content);
    await io.events["todo.updated"]({
      path: this.todoPath(),
      contentDigest: digest,
      lines: countLines(content),
      trigger,
    });
  }
}

/** Escape a literal string for embedding in a RegExp (step ids are `s\d+`). */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// User-edit application (the plan-review write path)
// ---------------------------------------------------------------------------

/** Result of {@link applyUserStatuses}. */
export interface UserStatusApplyResult {
  /** The new plan revision (always +1 over the input). */
  plan: Plan;
  /** Statuses the user changed, with direction (e.g. done → pending). */
  changes: Array<{ stepId: string; from: StepStatus; to: StepStatus }>;
  /** User statuses for steps that no longer exist in the plan (replan
   * leftovers) — surfaced so the review UI can explain the drop. */
  unknownStepIds: string[];
  /** True when at least one DONE step was reverted — the runtime must
   * invalidate that step's cached result (its dependents rebind or replan). */
  revertedDoneSteps: boolean;
}

/**
 * Apply user-edited checklist statuses back into a plan — the write side of
 * the plan-review loop (Spec §4.2: "the user approves, edits, or rejects").
 *
 * Merge semantics (deliberately narrow — todo.md is a review surface, not a
 * programming interface):
 *
 * - `done` marks on non-done steps: accepted (the user asserts completion;
 *   the outer verifier will challenge unprovable steps).
 * - non-`done` marks on DONE steps: REVERTED to the marked status — a
 *   reverted done step returns to `pending` (unchecked), `failed`, or
 *   `skipped`, and `revertedDoneSteps` flags the runtime to drop the cached
 *   result so dependents' `$ref` bindings fail loudly rather than silently
 *   using stale values (Spec §6.5 never-guess rule).
 * - Steps unknown to the plan are collected in `unknownStepIds`, ignored.
 * - `running` / `awaiting_approval` marks from the file never override the
 *   plan (transient statuses belong to the executor, not the reviewer).
 *
 * @param plan - the plan the file was rendered from (any revision).
 * @param statuses - statuses parsed from the user-edited todo.md
 *   (e.g. via {@link TodoManager.readUserEdits}).
 * @returns the applied result with the new plan revision.
 */
export function applyUserStatuses(
  plan: Plan,
  statuses: ReadonlyMap<string, StepStatus>,
): UserStatusApplyResult {
  const changes: UserStatusApplyResult["changes"] = [];
  const unknownStepIds: string[] = [];
  let revertedDoneSteps = false;

  const steps = plan.steps.map((step): PlanStep => {
    const userStatus = statuses.get(step.id);
    if (userStatus === undefined) return step;
    if (userStatus === "running" || userStatus === "awaiting_approval") return step;
    if (userStatus === step.status) return step;

    if (step.status === "done" && userStatus !== "done") {
      revertedDoneSteps = true;
      changes.push({ stepId: step.id, from: step.status, to: userStatus });
      // Reverted steps lose their recorded result pointer — dependents must
      // not bind a result the reviewer just un-asserted.
      return { ...step, status: userStatus, resultRef: null };
    }
    changes.push({ stepId: step.id, from: step.status, to: userStatus });
    return { ...step, status: userStatus };
  });

  for (const id of statuses.keys()) {
    if (!plan.steps.some((s) => s.id === id)) unknownStepIds.push(id);
  }

  return {
    plan: { ...plan, steps, revision: plan.revision + 1 },
    changes,
    unknownStepIds,
    revertedDoneSteps,
  };
}

/**
 * Human summary of a user-edit probe for the plan-review prompt — the
 * reviewer needs to see WHAT changed in one glance:
 * `user edited todo.md: s2 → done, s4 → failed, s7 → pending (reverted done)`.
 *
 * @param probe - the probe result from {@link TodoManager.readUserEdits}.
 * @param plan - the plan the file was rendered from (to compute the delta
 *   against current plan statuses; optional — without it, statuses are
 *   listed without direction).
 * @returns single-line summary; "no user edits" when unchanged.
 */
export function todoEditSummary(probe: UserEditProbe, plan?: Plan): string {
  if (!probe.changed) return "no user edits";
  const entries = [...probe.statuses.entries()];
  if (entries.length === 0) return "user edited todo.md (no parseable checklist changes)";
  const parts = entries.map(([stepId, status]) => {
    const current = plan?.steps.find((s) => s.id === stepId)?.status;
    return current !== undefined && current !== status ? `${stepId}: ${current} → ${status}` : `${stepId}: ${status}`;
  });
  return `user edited todo.md: ${parts.join(", ")}`;
}
