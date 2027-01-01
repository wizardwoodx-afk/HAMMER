/**
 * Budget enforcement for a run: pre-flight ceiling checks, single-writer cost
 * metering with threshold warnings, and a per-run loop detector.
 *
 * All state is held by the created enforcer and the clock is injected, so two
 * instances never share counters and the same inputs produce the same result.
 */

import { BUDGET_WARNING_RATIOS, LOOP_SIGNATURE_THRESHOLD } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

/** Run figures needed for a pre-flight decision. */
export interface PreFlightRun {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly costUsdMicros: number;
  readonly budgetUsdMicros: number;
}

/** Verdict returned by a pre-flight check. */
export interface PreFlightVerdict {
  readonly verdict: 'allow' | 'warn' | 'halt';
  readonly ratio?: number;
  readonly message: string;
}

/** Result of metering one step's cost. */
export interface MeterStepResult {
  readonly runCostMicros: number;
  readonly dailySpentMicros: number;
  readonly warningsEmitted: number;
}

/** Result of recording one tool signature. */
export interface LoopSignatureResult {
  readonly loopDetected: boolean;
  readonly count: number;
  readonly threshold: number;
}

/** Mutable workspace spend window owned by an enforcer. */
export interface WorkspaceBudget {
  readonly workspaceId: string;
  dailySpentMicros: number;
  dailyUsdMicrosCap: number;
  dailyWindowStartMs: number;
  pausedUntilMs: number | null;
  lastWarningRatio: number;
  loopSignatureThreshold: number;
}

/** Observable warning emitted when a spend threshold is crossed. */
export interface BudgetWarningEvent {
  readonly runId: string;
  readonly scope: 'run' | 'workspace';
  readonly spentMicros: number;
  readonly capMicros: number;
  readonly ratio: number;
}

/** Observable event emitted when a repeated tool signature trips the detector. */
export interface LoopEvent {
  readonly runId: string;
  readonly toolName: string;
  readonly argsHash: string;
  readonly count: number;
  readonly threshold: number;
}

/** Observable event emitted after a successful cost write. */
export interface CostEvent {
  readonly runId: string;
  readonly costUsdMicros: number;
}

/** Dependencies supplied by the caller. */
export interface BudgetEnforcerDeps {
  /** Monotonic-ish wall clock in epoch milliseconds. */
  readonly now: () => number;
  /** Daily cap used when a workspace has not been seeded explicitly. */
  readonly defaultDailyCapMicros?: number;
  /** Loop threshold used when a workspace has not been seeded explicitly. */
  readonly defaultLoopThreshold?: number;
  readonly onWarning?: (event: BudgetWarningEvent) => void;
  readonly onLoop?: (event: LoopEvent) => void;
  readonly onCost?: (event: CostEvent) => void;
}

interface RunCostState {
  costUsdMicros: number;
  budgetUsdMicros: number;
  workspaceId: string | null;
  warnRatio: number;
}

/** The enforcer's public surface. */
export interface BudgetEnforcer {
  registerRun(run: PreFlightRun): void;
  preFlightCheck(run: PreFlightRun): Promise<Result<PreFlightVerdict>>;
  meterStep(runId: string, costMicros: number): Promise<Result<MeterStepResult>>;
  recordToolSignature(runId: string, toolName: string, argsHash: string): Promise<Result<LoopSignatureResult>>;
  clearRunBudgetState(runId: string): void;
  setWorkspaceBudget(budget: WorkspaceBudget): void;
  workspaceBudget(workspaceId: string): WorkspaceBudget | null;
  runCost(runId: string): number | null;
  signatureCount(runId: string, toolName: string, argsHash: string): number;
}

const DEFAULT_DAILY_CAP_MICROS = 100_000_000;

/** True when two epoch-millisecond timestamps fall on the same UTC day. */
export function isSameUtcDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/** Highest newly crossed warning threshold, or zero when none was crossed. */
export function warningCrossing(ratio: number, lastRatio: number): number {
  let crossed = 0;
  for (const threshold of BUDGET_WARNING_RATIOS) {
    if (ratio >= threshold && lastRatio < threshold) crossed = threshold;
  }
  return crossed;
}

/** Create an isolated enforcer with its own counters and injected clock. */
export function createBudgetEnforcer(deps: BudgetEnforcerDeps): BudgetEnforcer {
  const runs = new Map<string, RunCostState>();
  const workspaces = new Map<string, WorkspaceBudget>();
  const signatures = new Map<string, Map<string, number>>();
  const dailyCap = deps.defaultDailyCapMicros ?? DEFAULT_DAILY_CAP_MICROS;
  const loopThreshold = Math.max(2, deps.defaultLoopThreshold ?? LOOP_SIGNATURE_THRESHOLD);

  function registerRun(run: PreFlightRun): void {
    const existing = runs.get(run.id);
    if (existing) {
      existing.costUsdMicros = run.costUsdMicros;
      existing.budgetUsdMicros = run.budgetUsdMicros;
      existing.workspaceId = run.workspaceId;
      return;
    }
    runs.set(run.id, {
      costUsdMicros: run.costUsdMicros,
      budgetUsdMicros: run.budgetUsdMicros,
      workspaceId: run.workspaceId,
      warnRatio: 0,
    });
  }

  function ensureWorkspaceBudget(workspaceId: string): WorkspaceBudget {
    const now = deps.now();
    const existing = workspaces.get(workspaceId);
    if (!existing) {
      const created: WorkspaceBudget = {
        workspaceId,
        dailySpentMicros: 0,
        dailyUsdMicrosCap: dailyCap,
        dailyWindowStartMs: now,
        pausedUntilMs: null,
        lastWarningRatio: 0,
        loopSignatureThreshold: loopThreshold,
      };
      workspaces.set(workspaceId, created);
      return created;
    }
    if (!isSameUtcDay(existing.dailyWindowStartMs, now)) {
      existing.dailySpentMicros = 0;
      existing.dailyWindowStartMs = now;
      existing.lastWarningRatio = 0;
    }
    return existing;
  }

  function emitWarning(
    runId: string,
    scope: 'run' | 'workspace',
    spentMicros: number,
    capMicros: number,
    ratio: number,
  ): number {
    if (!deps.onWarning) return 0;
    deps.onWarning({ runId, scope, spentMicros, capMicros, ratio });
    return 1;
  }

  async function preFlightCheck(run: PreFlightRun): Promise<Result<PreFlightVerdict>> {
    try {
      registerRun(run);
      const runRatio = run.costUsdMicros / Math.max(1, run.budgetUsdMicros);
      if (runRatio >= 1) {
        return ok({
          verdict: 'halt',
          ratio: runRatio,
          message: `Run budget ceiling reached: ${run.costUsdMicros} of ${run.budgetUsdMicros} micro-USD spent.`,
        });
      }
      if (run.workspaceId) {
        const budget = ensureWorkspaceBudget(run.workspaceId);
        const pausedUntil = budget.pausedUntilMs;
        if (pausedUntil !== null && pausedUntil > deps.now()) {
          return ok({
            verdict: 'halt',
            ratio: 1,
            message: `Workspace spending paused until ${new Date(pausedUntil).toISOString()}.`,
          });
        }
        const dailyRatio = budget.dailySpentMicros / Math.max(1, budget.dailyUsdMicrosCap);
        if (dailyRatio >= 1) {
          return ok({
            verdict: 'halt',
            ratio: dailyRatio,
            message: `Workspace daily budget cap reached: ${budget.dailySpentMicros} of ${budget.dailyUsdMicrosCap} micro-USD spent today.`,
          });
        }
        const high = BUDGET_WARNING_RATIOS[1] ?? 0.8;
        if (dailyRatio >= high || runRatio >= high) {
          const ratio = Math.max(dailyRatio, runRatio);
          return ok({
            verdict: 'warn',
            ratio,
            message: `Budget usage at ${Math.round(ratio * 100)}% (run ${Math.round(runRatio * 100)}%, workspace daily ${Math.round(dailyRatio * 100)}%).`,
          });
        }
      }
      return ok({ verdict: 'allow', ratio: runRatio, message: 'Budget healthy.' });
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return err(domainError('INTERNAL', `budget pre-flight check failed: ${message}`, { retryable: true }));
    }
  }

  async function meterStep(runId: string, costMicros: number): Promise<Result<MeterStepResult>> {
    try {
      const run = runs.get(runId);
      if (!run) {
        return err(domainError('NOT_FOUND', `Run '${runId}' was not found.`, { details: { runId } }));
      }
      const safeCost = Math.max(0, Math.trunc(costMicros));
      run.costUsdMicros += safeCost;

      let dailySpent = 0;
      let warnings = 0;
      if (run.workspaceId) {
        const budget = ensureWorkspaceBudget(run.workspaceId);
        budget.dailySpentMicros += safeCost;
        dailySpent = budget.dailySpentMicros;
        const dailyRatio = dailySpent / Math.max(1, budget.dailyUsdMicrosCap);
        const crossed = warningCrossing(dailyRatio, budget.lastWarningRatio);
        if (crossed > 0) {
          warnings += emitWarning(runId, 'workspace', dailySpent, budget.dailyUsdMicrosCap, dailyRatio);
          budget.lastWarningRatio = crossed;
        }
      }

      const runRatio = run.costUsdMicros / Math.max(1, run.budgetUsdMicros);
      const crossed = warningCrossing(runRatio, run.warnRatio);
      if (crossed > 0) {
        warnings += emitWarning(runId, 'run', run.costUsdMicros, run.budgetUsdMicros, runRatio);
        run.warnRatio = crossed;
      }

      deps.onCost?.({ runId, costUsdMicros: run.costUsdMicros });
      return ok({ runCostMicros: run.costUsdMicros, dailySpentMicros: dailySpent, warningsEmitted: warnings });
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return err(domainError('INTERNAL', `cost metering failed: ${message}`, { retryable: true }));
    }
  }

  async function recordToolSignature(
    runId: string,
    toolName: string,
    argsHash: string,
  ): Promise<Result<LoopSignatureResult>> {
    try {
      const workspaceId = runs.get(runId)?.workspaceId ?? null;
      const threshold = workspaceId
        ? Math.max(2, ensureWorkspaceBudget(workspaceId).loopSignatureThreshold)
        : loopThreshold;
      const perRun = signatures.get(runId) ?? new Map<string, number>();
      const signature = `${toolName}:${argsHash}`;
      const count = (perRun.get(signature) ?? 0) + 1;
      perRun.set(signature, count);
      signatures.set(runId, perRun);

      if (count >= threshold) {
        deps.onLoop?.({ runId, toolName, argsHash, count, threshold });
        perRun.delete(signature);
        return ok({ loopDetected: true, count, threshold });
      }
      return ok({ loopDetected: false, count, threshold });
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return err(domainError('INTERNAL', `loop detection failed: ${message}`, { retryable: true }));
    }
  }

  function clearRunBudgetState(runId: string): void {
    const run = runs.get(runId);
    if (run) run.warnRatio = 0;
    signatures.delete(runId);
  }

  function setWorkspaceBudget(budget: WorkspaceBudget): void {
    workspaces.set(budget.workspaceId, { ...budget });
  }

  function workspaceBudget(workspaceId: string): WorkspaceBudget | null {
    return workspaces.get(workspaceId) ?? null;
  }

  function runCost(runId: string): number | null {
    return runs.get(runId)?.costUsdMicros ?? null;
  }

  function signatureCount(runId: string, toolName: string, argsHash: string): number {
    return signatures.get(runId)?.get(`${toolName}:${argsHash}`) ?? 0;
  }

  return {
    registerRun,
    preFlightCheck,
    meterStep,
    recordToolSignature,
    clearRunBudgetState,
    setWorkspaceBudget,
    workspaceBudget,
    runCost,
    signatureCount,
  };
}
