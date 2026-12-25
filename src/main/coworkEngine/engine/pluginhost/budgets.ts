// Resource budgets. A manifest may request softer values; the host clamps
// every dimension to fixed caps. Budgets are a host safety property, never a
// negotiated setting, and no plugin input can raise a cap.

import { PLUGIN_ERROR_CODES } from './errors';

export interface ResourceBudget {
  readonly maxSteps: number;
  readonly wallClockMs: number;
  readonly maxOutputBytes: number;
  readonly maxInputBytes: number;
  readonly maxGraphNodes: number;
  readonly maxInnerDepth: number;
  readonly maxCollectionSize: number;
}

export const BUDGET_HARD_CAPS: Readonly<ResourceBudget> = Object.freeze({
  maxSteps: 8192,
  wallClockMs: 30_000,
  maxOutputBytes: 262_144,
  maxInputBytes: 1_048_576,
  maxGraphNodes: 512,
  maxInnerDepth: 8,
  maxCollectionSize: 10_000
});

export const DEFAULT_BUDGET: Readonly<ResourceBudget> = Object.freeze({
  maxSteps: 1024,
  wallClockMs: 5_000,
  maxOutputBytes: 65_536,
  maxInputBytes: 262_144,
  maxGraphNodes: 192,
  maxInnerDepth: 4,
  maxCollectionSize: 5_000
});

export type BudgetRequest = Partial<ResourceBudget>

function clampOne(requested: number | undefined, fallback: number, cap: number): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) return fallback;
  return Math.min(Math.floor(requested), cap);
}

export function resolveBudget(request: BudgetRequest | null | undefined): ResourceBudget {
  return {
    maxSteps: clampOne(request?.maxSteps, DEFAULT_BUDGET.maxSteps, BUDGET_HARD_CAPS.maxSteps),
    wallClockMs: clampOne(request?.wallClockMs, DEFAULT_BUDGET.wallClockMs, BUDGET_HARD_CAPS.wallClockMs),
    maxOutputBytes: clampOne(request?.maxOutputBytes, DEFAULT_BUDGET.maxOutputBytes, BUDGET_HARD_CAPS.maxOutputBytes),
    maxInputBytes: clampOne(request?.maxInputBytes, DEFAULT_BUDGET.maxInputBytes, BUDGET_HARD_CAPS.maxInputBytes),
    maxGraphNodes: clampOne(request?.maxGraphNodes, DEFAULT_BUDGET.maxGraphNodes, BUDGET_HARD_CAPS.maxGraphNodes),
    maxInnerDepth: clampOne(request?.maxInnerDepth, DEFAULT_BUDGET.maxInnerDepth, BUDGET_HARD_CAPS.maxInnerDepth),
    maxCollectionSize: clampOne(request?.maxCollectionSize, DEFAULT_BUDGET.maxCollectionSize, BUDGET_HARD_CAPS.maxCollectionSize)
  };
}

export interface BudgetOverride {
  readonly maxSteps?: number;
  readonly wallClockMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxInputBytes?: number;
}

export function applyOverride(base: ResourceBudget, override: BudgetOverride | null | undefined): ResourceBudget {
  if (override === null || override === undefined) return base;
  return {
    maxSteps: clampOne(override.maxSteps, base.maxSteps, BUDGET_HARD_CAPS.maxSteps),
    wallClockMs: clampOne(override.wallClockMs, base.wallClockMs, BUDGET_HARD_CAPS.wallClockMs),
    maxOutputBytes: clampOne(override.maxOutputBytes, base.maxOutputBytes, BUDGET_HARD_CAPS.maxOutputBytes),
    maxInputBytes: clampOne(override.maxInputBytes, base.maxInputBytes, BUDGET_HARD_CAPS.maxInputBytes),
    maxGraphNodes: base.maxGraphNodes,
    maxInnerDepth: base.maxInnerDepth,
    maxCollectionSize: base.maxCollectionSize
  };
}

export function budgetRequestIssues(request: BudgetRequest | null | undefined): string[] {
  if (request === null || request === undefined) return [];
  const issues: string[] = [];
  const checks: readonly (readonly [keyof BudgetRequest, number])[] = [
    ['maxSteps', BUDGET_HARD_CAPS.maxSteps],
    ['wallClockMs', BUDGET_HARD_CAPS.wallClockMs],
    ['maxOutputBytes', BUDGET_HARD_CAPS.maxOutputBytes],
    ['maxInputBytes', BUDGET_HARD_CAPS.maxInputBytes],
    ['maxGraphNodes', BUDGET_HARD_CAPS.maxGraphNodes],
    ['maxInnerDepth', BUDGET_HARD_CAPS.maxInnerDepth],
    ['maxCollectionSize', BUDGET_HARD_CAPS.maxCollectionSize]
  ];
  for (const [key, cap] of checks) {
    const value = request[key];
    if (value !== undefined && Number.isFinite(value) && value > cap) {
      issues.push(`budget ${key}=${String(value)} exceeds the hard cap ${String(cap)} (host will clamp)`);
    }
  }
  return issues;
}

export type BudgetDimension = 'steps' | 'wall_clock' | 'output' | 'input' | 'nodes' | 'depth' | 'collection';

export function budgetError(dimension: BudgetDimension, used: number, cap: number): { code: string; message: string } {
  const codes: Readonly<Record<BudgetDimension, string>> = Object.freeze({
    steps: PLUGIN_ERROR_CODES.stepBudgetExceeded,
    wall_clock: PLUGIN_ERROR_CODES.wallClockExceeded,
    output: PLUGIN_ERROR_CODES.outputTooLarge,
    input: PLUGIN_ERROR_CODES.inputTooLarge,
    nodes: PLUGIN_ERROR_CODES.graphTooLarge,
    depth: PLUGIN_ERROR_CODES.graphTooDeep,
    collection: PLUGIN_ERROR_CODES.requestQuotaExceeded
  });
  return { code: codes[dimension], message: `plugin budget exceeded: ${dimension} used ${used} > cap ${cap}` };
}
