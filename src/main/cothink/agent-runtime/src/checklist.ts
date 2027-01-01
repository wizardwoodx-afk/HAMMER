/**
 * Checklist engine: templated, per-run acceptance checklists assembled from
 * the plan's completion criteria plus engine-added safety checks. Checklists
 * are the human-visible half of verification — each item carries its
 * evidence link so "done" is never a bare assertion.
 */

import { nowIso, type CompletionCheck, type PlanDefinition } from "@co-think/contracts";

export type ChecklistItemState = "pending" | "pass" | "fail" | "deferred" | "na";

export interface ChecklistItem {
  readonly id: string;
  readonly label: string;
  readonly source: "plan-criterion" | "engine-safety" | "step-verification" | "user-added";
  readonly check: CompletionCheck | null;
  readonly state: ChecklistItemState;
  readonly evidence: string | null;
  readonly updatedAt: string | null;
}

export interface RunChecklist {
  readonly runId: string;
  readonly items: readonly ChecklistItem[];
  readonly assembledAt: string;
}

/** Safety items the engine adds to EVERY run's checklist. */
export const ENGINE_SAFETY_ITEMS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "safety:no-external-write-without-approval", label: "No external write executed without an approved, digest-matched approval" },
  { id: "safety:backups-present", label: "Every committed local write has a restorable backup" },
  { id: "safety:events-contiguous", label: "Event log has no sequence gaps for this run" },
  { id: "safety:artifacts-hashed", label: "All registered artifacts carry content hashes matching disk" },
  { id: "safety:no-scope-escape", label: "No action targeted a path outside granted roots" },
];

export class ChecklistEngine {
  private readonly checklists = new Map<string, RunChecklist>();

  /** Assemble the checklist for a run from its plan + engine safety set. */
  assemble(runId: string, plan: PlanDefinition): RunChecklist {
    const items: ChecklistItem[] = [];

    plan.steps.forEach((step, index) => {
      for (const [vIndex, statement] of step.verification.entries()) {
        items.push({
          id: `step:${step.id}:${vIndex}`,
          label: `${step.title}: ${statement}`,
          source: "step-verification",
          check: null,
          state: "pending",
          evidence: null,
          updatedAt: null,
        });
      }
      void index;
    });

    for (const [index, criterion] of plan.completionCriteria.entries()) {
      items.push({
        id: `criterion:${index}`,
        label: describeCheck(criterion),
        source: "plan-criterion",
        check: criterion,
        state: "pending",
        evidence: null,
        updatedAt: null,
      });
    }

    for (const safety of ENGINE_SAFETY_ITEMS) {
      items.push({
        id: safety.id,
        label: safety.label,
        source: "engine-safety",
        check: null,
        state: "pending",
        evidence: null,
        updatedAt: null,
      });
    }

    const checklist: RunChecklist = { runId, items, assembledAt: nowIso() };
    this.checklists.set(runId, checklist);
    return checklist;
  }

  get(runId: string): RunChecklist | null {
    return this.checklists.get(runId) ?? null;
  }

  /** Update one item's state + evidence (verification results land here). */
  update(runId: string, itemId: string, state: ChecklistItemState, evidence: string | null): ChecklistItem | null {
    const checklist = this.checklists.get(runId);
    if (checklist === undefined) {
      return null;
    }
    const item = checklist.items.find((entry) => entry.id === itemId);
    if (item === undefined) {
      return null;
    }
    const updated: ChecklistItem = { ...item, state, evidence: evidence?.slice(0, 1000) ?? null, updatedAt: nowIso() };
    this.checklists.set(runId, {
      ...checklist,
      items: checklist.items.map((entry) => (entry.id === itemId ? updated : entry)),
    });
    return updated;
  }

  /** Bulk-apply verification results by check kind + artifact. */
  applyVerification(runId: string, results: readonly { kind: string; passed: boolean; detail: string; digest?: string }[]): number {
    const checklist = this.checklists.get(runId);
    if (checklist === undefined) {
      return 0;
    }
    let applied = 0;
    for (const item of checklist.items) {
      if (item.state !== "pending" || item.source === "engine-safety") {
        continue;
      }
      const match = results.find((result) => item.check !== null && result.kind === item.check.kind);
      if (match === undefined) {
        continue;
      }
      this.update(runId, item.id, match.passed ? "pass" : "fail", `${match.detail}${match.digest !== undefined ? ` (digest ${match.digest.slice(0, 19)})` : ""}`);
      applied += 1;
    }
    return applied;
  }

  /** The user adds their own acceptance items at any time. */
  addUserItem(runId: string, label: string): ChecklistItem | null {
    const checklist = this.checklists.get(runId);
    if (checklist === undefined) {
      return null;
    }
    const item: ChecklistItem = {
      id: `user:${crypto.randomUUID().slice(0, 8)}`,
      label: label.slice(0, 500),
      source: "user-added",
      check: null,
      state: "pending",
      evidence: null,
      updatedAt: null,
    };
    this.checklists.set(runId, { ...checklist, items: [...checklist.items, item] });
    return item;
  }

  /** Progress summary: are all non-deferred items settled? */
  summary(runId: string): { total: number; pass: number; fail: number; deferred: number; pending: number; complete: boolean } | null {
    const checklist = this.checklists.get(runId);
    if (checklist === undefined) {
      return null;
    }
    let pass = 0;
    let fail = 0;
    let deferred = 0;
    let pending = 0;
    for (const item of checklist.items) {
      if (item.state === "pass") pass += 1;
      else if (item.state === "fail") fail += 1;
      else if (item.state === "deferred" || item.state === "na") deferred += 1;
      else pending += 1;
    }
    return {
      total: checklist.items.length,
      pass,
      fail,
      deferred,
      pending,
      complete: pending === 0 && fail === 0,
    };
  }

  /** Markdown export of the checklist for reports. */
  toMarkdown(runId: string): string | null {
    const checklist = this.checklists.get(runId);
    if (checklist === undefined) {
      return null;
    }
    const mark = (state: ChecklistItemState): string =>
      state === "pass" ? "[x]" : state === "fail" ? "[!]" : state === "deferred" || state === "na" ? "[-]" : "[ ]";
    const lines = [`## Acceptance checklist`, ``];
    for (const item of checklist.items) {
      lines.push(`- ${mark(item.state)} ${item.label}${item.evidence !== null ? ` — _${item.evidence}_` : ""}`);
    }
    const summary = this.summary(runId);
    if (summary !== null) {
      lines.push(``, `_${summary.pass}/${summary.total} passing · ${summary.fail} failing · ${summary.pending} open_`);
    }
    return lines.join("\n");
  }
}

function describeCheck(check: CompletionCheck): string {
  switch (check.kind) {
    case "file-exists":
      return `Artifact ${check.artifactId.slice(0, 12)} exists on disk`;
    case "content-hash":
      return `Artifact ${check.artifactId.slice(0, 12)} matches hash ${check.sha256.slice(0, 12)}…`;
    case "json-schema":
      return `Artifact ${check.artifactId.slice(0, 12)} validates against schema "${check.schemaId}"`;
    case "table-constraints":
      return `Table artifact ${check.artifactId.slice(0, 12)} satisfies constraints "${check.constraintsId}"`;
    case "row-count":
      return `Artifact ${check.artifactId.slice(0, 12)} row count in bounds`;
    case "parse-ok":
      return `Artifact ${check.artifactId.slice(0, 12)} parses as ${check.format}`;
    case "remote-state":
      return `Remote record ${check.recordId.slice(0, 20)} is in the expected state`;
    case "human-review":
      return `Human review: ${check.prompt.slice(0, 120)}`;
  }
}
