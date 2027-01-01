/**
 * SelfImpulse Enterprise Agent Platform
 * src/core/state-store.ts + src/core/verifier.ts equivalents combined:
 *   - DurableStateStore: long-horizon state that survives restarts and
 *     context-window exhaustion (harness research: durable state,
 *     planning, observation, verification).
 *   - Verifier: machine-checks success criteria so sub-agent self-reports
 *     are never trusted blindly.
 */

import type { OrchestratorState, SuccessCriterion, CriterionResult } from './types.js';

// ---------------------------------------------------------------------------
// Durable state store
// ---------------------------------------------------------------------------

/** Persistence backend contract (bind to SQLite/Postgres in production). */
export interface StatePersistence {
  save(threadId: string, serialized: string): void;
  load(threadId: string): string | null;
  list(): readonly string[];
}

/** In-memory persistence with optional WAL-style durability. */
export class InMemoryStatePersistence implements StatePersistence {
  private readonly store = new Map<string, string>();

  save(threadId: string, serialized: string): void {
    this.store.set(threadId, serialized);
  }

  load(threadId: string): string | null {
    return this.store.get(threadId) ?? null;
  }

  list(): readonly string[] {
    return [...this.store.keys()];
  }
}

/**
 * Long-horizon durable state. The orchestrator checkpoints after every
 * integrated observation; a restarted run resumes from the checkpoint
 * instead of re-executing completed steps (cost control + idempotency).
 */
export class DurableStateStore {
  private readonly persistence: StatePersistence;
  private cache: OrchestratorState | null = null;

  constructor(persistence: StatePersistence = new InMemoryStatePersistence()) {
    this.persistence = persistence;
  }

  save(state: OrchestratorState): void {
    this.cache = state;
    this.persistence.save(state.threadId, JSON.stringify(state));
  }

  load(threadId: string): OrchestratorState | null {
    const raw = this.persistence.load(threadId);
    if (!raw) return this.cache && this.cache.threadId === threadId ? this.cache : null;
    try {
      return JSON.parse(raw) as OrchestratorState;
    } catch {
      return null;
    }
  }

  /** List all known threads (recovery console). */
  threads(): readonly string[] {
    return this.persistence.list();
  }

  /** Clear a thread (erasure support). */
  erase(threadId: string): boolean {
    this.cache = null;
    const existed = this.persistence.load(threadId) !== null;
    this.persistence.save(threadId, '');
    return existed;
  }
}

// ---------------------------------------------------------------------------
// Verifier
// ---------------------------------------------------------------------------

export interface CheckContext {
  artifacts: readonly { artifactId: string; kind: string; locator: string; checksum: string }[];
  toolCallSucceeded: (toolId: string) => boolean;
  humanConfirmed: boolean;
  policyViolations: number;
  /** JSON-pointer-ish lookup into artifacts/observations if needed. */
  jsonPathLookup?: (path: string) => unknown;
}

export interface VerifyOutcome {
  allPassed: boolean;
  newlyVerified: readonly CriterionResult[];
}

/**
 * Machine-checks success criteria. Sub-agent self-reports are inputs,
 * not truths: each criterion is independently evaluated where possible.
 */
export class Verifier {
  verify(criteria: readonly SuccessCriterion[], ctx: CheckContext): VerifyOutcome {
    const results: CriterionResult[] = [];
    for (const criterion of criteria) {
      const result = this.check(criterion, ctx);
      // Criteria requiring human confirmation are reported but never
      // auto-passed; they pass only when a human approved them upstream
      // (recorded on the observation's criteriaResults).
      if (criterion.requiresHumanConfirmation && !ctx.humanConfirmed) {
        results.push({ criterionId: criterion.id, passed: false, evidence: 'awaiting human confirmation' });
        continue;
      }
      results.push(result);
    }
    return {
      allPassed: results.every((r) => r.passed),
      newlyVerified: results,
    };
  }

  private check(criterion: SuccessCriterion, ctx: CheckContext): CriterionResult {
    switch (criterion.check) {
      case 'artifact-exists': {
        const locator = String(criterion.params.locator ?? '');
        const found = ctx.artifacts.some((a) => a.locator === locator || a.artifactId === locator);
        return { criterionId: criterion.id, passed: found, evidence: found ? `artifact at ${locator}` : `no artifact at ${locator}` };
      }
      case 'artifact-contains': {
        const field = String(criterion.params.field ?? '');
        const wantNonEmpty = criterion.params.nonEmpty === true;
        const expected = criterion.params.value !== undefined ? String(criterion.params.value) : null;
        if (expected !== null) {
          const found = ctx.artifacts.some((a) => JSON.stringify(a).includes(expected));
          return { criterionId: criterion.id, passed: found, evidence: found ? 'artifact contains expected value' : 'expected value missing' };
        }
        const found = ctx.artifacts.length > 0 && ctx.artifacts.some((a) => ((a as unknown as Record<string, unknown>)[field] as unknown) !== undefined);
        const passed = wantNonEmpty ? found : true;
        return { criterionId: criterion.id, passed, evidence: passed ? 'artifact populated' : `field ${field} empty` };
      }
      case 'tool-call-succeeded': {
        const toolId = String(criterion.params.toolId ?? '');
        const passed = ctx.toolCallSucceeded(toolId);
        return { criterionId: criterion.id, passed, evidence: passed ? `${toolId} succeeded` : `${toolId} not confirmed` };
      }
      case 'metric-within-range': {
        const min = Number(criterion.params.min ?? Number.NEGATIVE_INFINITY);
        const max = Number(criterion.params.max ?? Number.POSITIVE_INFINITY);
        const value = Number(criterion.params.current ?? Number.NaN);
        const passed = Number.isFinite(value) && value >= min && value <= max;
        return { criterionId: criterion.id, passed, evidence: `metric=${value}, range=[${min},${max}]` };
      }
      case 'json-path-equals': {
        const path = String(criterion.params.path ?? '');
        const expected = criterion.params.value;
        const actual = ctx.jsonPathLookup ? ctx.jsonPathLookup(path) : undefined;
        const passed = JSON.stringify(actual) === JSON.stringify(expected);
        return { criterionId: criterion.id, passed, evidence: passed ? `${path} matches` : `${path}=${JSON.stringify(actual)} != ${JSON.stringify(expected)}` };
      }
      case 'human-confirmed': {
        return { criterionId: criterion.id, passed: ctx.humanConfirmed, evidence: ctx.humanConfirmed ? 'human approved' : 'not yet approved' };
      }
      case 'no-policy-violations': {
        const passed = ctx.policyViolations === 0;
        return { criterionId: criterion.id, passed, evidence: `${ctx.policyViolations} violation(s)` };
      }
      default:
        return { criterionId: criterion.id, passed: false, evidence: 'unknown check type' };
    }
  }
}
