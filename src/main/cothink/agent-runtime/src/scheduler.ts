/**
 * Deterministic scheduler (blueprint §14.3): per-run queue with lease
 * generation, topological readiness, canonical resource locks. Mutating
 * actions serialize on the same canonical resource; one action runs at a
 * time in the MVP (ADR-008), with parallel READ-ONLY IO as a bounded option.
 */

import { CoWorkError, type PlanDefinition } from "@co-think/contracts";
import { readySteps, topologicalOrder } from "./plan-validator.js";

export type StepExecutionStatus = "planned" | "ready" | "running" | "waiting" | "verified" | "failed" | "skipped";

export class SchedulerError extends CoWorkError {
  constructor(message: string, userSafeMessage: string) {
    super({ code: "plan/no-ready-step", message, userSafeMessage });
    this.name = "SchedulerError";
  }
}

export interface ResourceLockTable {
  /** Try to acquire exclusive locks; returns release fn or null on conflict. */
  tryAcquire(ids: readonly string[]): (() => void) | null;
  heldCount(): number;
}

export class InMemoryResourceLocks implements ResourceLockTable {
  private readonly held = new Map<string, symbol>();

  tryAcquire(ids: readonly string[]): (() => void) | null {
    for (const id of ids) {
      if (this.held.has(id)) {
        return null;
      }
    }
    const token = Symbol("lock");
    for (const id of ids) {
      this.held.set(id, token);
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      for (const id of ids) {
        const current = this.held.get(id);
        if (current === token) {
          this.held.delete(id);
        }
      }
    };
  }

  heldCount(): number {
    return this.held.size;
  }
}

export interface SchedulerSnapshot {
  readonly order: readonly string[];
  readonly ready: readonly string[];
  readonly statuses: Readonly<Record<string, StepExecutionStatus>>;
}

export class RunScheduler {
  private statuses = new Map<string, StepExecutionStatus>();
  private currentPlan: PlanDefinition;
  private gen = 0;

  constructor(plan: PlanDefinition) {
    this.currentPlan = plan;
    this.statuses = new Map(plan.steps.map((step) => [step.id, "planned" as StepExecutionStatus]));
    this.gen += 1;
  }

  reset(plan: PlanDefinition): void {
    this.currentPlan = plan;
    this.statuses = new Map(plan.steps.map((step) => [step.id, "planned" as StepExecutionStatus]));
    this.gen += 1;
  }

  /** Restore durable execution evidence without replaying legal-transition checks. */
  restore(statuses: Readonly<Record<string, StepExecutionStatus>>): void {
    for (const step of this.currentPlan.steps) {
      const status = statuses[step.id];
      if (status !== undefined) this.statuses.set(step.id, status);
    }
    this.gen += 1;
  }

  generation(): number {
    return this.gen;
  }

  statusOf(stepId: string): StepExecutionStatus {
    return this.statuses.get(stepId) ?? "planned";
  }

  setStatus(stepId: string, status: StepExecutionStatus): void {
    const current = this.statusOf(stepId);
    this.validateStepTransition(current, status, stepId);
    this.statuses.set(stepId, status);
  }

  private validateStepTransition(from: StepExecutionStatus, to: StepExecutionStatus, stepId: string): void {
    const allowed: Record<StepExecutionStatus, readonly StepExecutionStatus[]> = {
      planned: ["ready", "running", "skipped", "failed", "waiting"],
      ready: ["running", "waiting", "skipped", "failed"],
      running: ["waiting", "verified", "failed", "ready"],
      waiting: ["ready", "running", "skipped", "failed"],
      verified: [],
      failed: ["ready", "skipped"],
      skipped: [],
    };
    if (!allowed[from].includes(to)) {
      throw new SchedulerError(`illegal step transition ${from} -> ${to} for ${stepId}`, "An internal step-state error occurred.");
    }
  }

  /** Ordered ids following topological order of the current plan. */
  orderedIds(): readonly string[] {
    return topologicalOrder(this.currentPlan.steps).order;
  }

  /** Steps currently eligible to execute (parents satisfied). */
  readyNow(): readonly string[] {
    return readySteps(this.currentPlan, (stepId) => this.statusOf(stepId));
  }

  /** Next step to execute, honoring optional-step skipping. */
  nextStep(): { readonly stepId: string; readonly generation: number } | null {
    const ready = this.readyNow();
    const ordered = this.orderedIds();
    for (const id of ordered) {
      if (ready.includes(id)) {
        return { stepId: id, generation: this.gen };
      }
    }
    return null;
  }

  /** Verified count for progress reporting. */
  progress(): { total: number; verified: number; failed: number; skipped: number } {
    let verified = 0;
    let failed = 0;
    let skipped = 0;
    for (const status of this.statuses.values()) {
      if (status === "verified") {
        verified += 1;
      } else if (status === "failed") {
        failed += 1;
      } else if (status === "skipped") {
        skipped += 1;
      }
    }
    return { total: this.currentPlan.steps.length, verified, failed, skipped };
  }

  allTerminal(): boolean {
    return [...this.statuses.values()].every((status) => status === "verified" || status === "failed" || status === "skipped");
  }

  anyVerified(): boolean {
    return [...this.statuses.values()].some((status) => status === "verified");
  }

  snapshot(): SchedulerSnapshot {
    return {
      order: [...this.orderedIds()],
      ready: [...this.readyNow()],
      statuses: Object.fromEntries(this.statuses) as Readonly<Record<string, StepExecutionStatus>>,
    };
  }
}
