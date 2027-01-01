/**
 * Run budget tracking (blueprint §4.4): hard limits on tool calls, model
 * calls, wall time, output bytes, and optional spend. Thresholds emit
 * budget.threshold events at 80%; exceeding emits budget.exceeded. Budgets
 * never auto-extend — extension is a user decision (contract change).
 */

import { nowIso, type IsoTimestamp, type RunBudget } from "@co-think/contracts";

export type BudgetResource = "toolCalls" | "modelCalls" | "wallTime" | "outputBytes" | "costMicros";

export interface BudgetThresholdEvent {
  readonly resource: BudgetResource;
  readonly fraction: number;
  readonly current: number;
  readonly limit: number;
}

export interface BudgetExceededEvent {
  readonly resource: BudgetResource;
  readonly current: number;
  readonly limit: number;
}

export interface BudgetSnapshot {
  readonly toolCalls: { readonly used: number; readonly limit: number };
  readonly modelCalls: { readonly used: number; readonly limit: number };
  readonly wallTimeSeconds: { readonly used: number; readonly limit: number };
  readonly outputBytes: { readonly used: number; readonly limit: number };
  readonly costMicros: { readonly used: number; readonly limit: number | null };
}

export interface BudgetEvents {
  onThreshold(event: BudgetThresholdEvent): void;
  onExceeded(event: BudgetExceededEvent): void;
}

export class BudgetTracker {
  private readonly budget: RunBudget;
  private readonly events: BudgetEvents;
  private toolCalls = 0;
  private modelCalls = 0;
  private outputBytes = 0;
  private costMicros = 0;
  private readonly startedAt: number;
  private readonly firedThresholds = new Set<string>();
  private exceededResources = new Set<BudgetResource>();

  constructor(budget: RunBudget, events: BudgetEvents, startedAt: string) {
    this.budget = budget;
    this.events = events;
    this.startedAt = Date.parse(startedAt);
  }

  recordToolCall(): void {
    this.toolCalls += 1;
    this.check("toolCalls", this.toolCalls, this.budget.maxToolCalls);
  }

  recordModelCall(): void {
    this.modelCalls += 1;
    this.check("modelCalls", this.modelCalls, this.budget.maxModelCalls);
  }

  recordOutputBytes(bytes: number): void {
    this.outputBytes += Math.max(0, bytes);
    this.check("outputBytes", this.outputBytes, this.budget.maxOutputBytes);
  }

  recordCost(micros: number | null): void {
    if (micros === null || this.budget.maxCostMicros === null) {
      return;
    }
    this.costMicros += Math.max(0, micros);
    this.check("costMicros", this.costMicros, this.budget.maxCostMicros);
  }

  /** Would performing `amount` more of `resource` exceed its limit? */
  wouldExceed(resource: BudgetResource, amount: number): boolean {
    switch (resource) {
      case "toolCalls":
        return this.toolCalls + amount > this.budget.maxToolCalls;
      case "modelCalls":
        return this.modelCalls + amount > this.budget.maxModelCalls;
      case "outputBytes":
        return this.outputBytes + amount > this.budget.maxOutputBytes;
      case "wallTime":
        return this.elapsedSeconds() + amount > this.budget.maxWallTimeSeconds;
      case "costMicros":
        return this.budget.maxCostMicros !== null && this.costMicros + amount > this.budget.maxCostMicros;
    }
  }

  firstExceeded(): BudgetResource | null {
    for (const resource of ["toolCalls", "modelCalls", "wallTime", "outputBytes", "costMicros"] as const) {
      if (this.isExceeded(resource)) {
        return resource;
      }
    }
    return null;
  }

  isExceeded(resource: BudgetResource): boolean {
    switch (resource) {
      case "toolCalls":
        return this.toolCalls > this.budget.maxToolCalls;
      case "modelCalls":
        return this.modelCalls > this.budget.maxModelCalls;
      case "wallTime":
        return this.elapsedSeconds() > this.budget.maxWallTimeSeconds;
      case "outputBytes":
        return this.outputBytes > this.budget.maxOutputBytes;
      case "costMicros":
        return this.budget.maxCostMicros !== null && this.costMicros > this.budget.maxCostMicros;
    }
  }

  elapsedSeconds(): number {
    return Math.floor((Date.now() - this.startedAt) / 1000);
  }

  snapshot(): BudgetSnapshot {
    return {
      toolCalls: { used: this.toolCalls, limit: this.budget.maxToolCalls },
      modelCalls: { used: this.modelCalls, limit: this.budget.maxModelCalls },
      wallTimeSeconds: { used: this.elapsedSeconds(), limit: this.budget.maxWallTimeSeconds },
      outputBytes: { used: this.outputBytes, limit: this.budget.maxOutputBytes },
      costMicros: { used: this.costMicros, limit: this.budget.maxCostMicros },
    };
  }

  exceededList(): readonly BudgetResource[] {
    return [...this.exceededResources];
  }

  private check(resource: BudgetResource, current: number, limit: number): void {
    const fraction = limit === 0 ? 1 : current / limit;
    const thresholdKey = `${resource}:0.8`;
    if (fraction >= 0.8 && fraction < 1 && !this.firedThresholds.has(thresholdKey)) {
      this.firedThresholds.add(thresholdKey);
      this.events.onThreshold({ resource, fraction, current, limit });
    }
    if (current > limit && !this.exceededResources.has(resource)) {
      this.exceededResources.add(resource);
      this.events.onExceeded({ resource, current, limit });
    }
  }
}

/** Reserve budget for a final summarization before declaring blocked. */
export function reserveForSummary(tracker: BudgetTracker): boolean {
  return !tracker.wouldExceed("modelCalls", 1);
}

export function budgetStamp(at: IsoTimestamp = nowIso()): string {
  return `budget@${at}`;
}
