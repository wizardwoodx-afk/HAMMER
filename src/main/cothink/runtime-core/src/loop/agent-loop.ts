import {
  clamp,
  engineError,
  err,
  ErrorCode,
  makeId,
  ok,
  type EpochMs,
  type Result,
  type Spoons,
} from '../../../kernel/src/foundation.js';

/** Input that wakes the loop. */
export type WakeReason =
  | { readonly kind: 'user_message'; readonly text: string }
  | { readonly kind: 'timer'; readonly label: string }
  | { readonly kind: 'trigger'; readonly source: string; readonly detail: string }
  | { readonly kind: 'approval'; readonly approved: boolean; readonly requestId: string };

/** A single step proposed by planning and executed by the loop. */
export interface LoopStep {
  readonly id: string;
  readonly description: string;
  /** Cost estimate in spoons. */
  readonly spoonCost: Spoons;
  /** Whether the step mutates state outside the loop's own memory. */
  readonly hasSideEffects: boolean;
  /** Payload describing the action; interpreted by the executor. */
  readonly action: Readonly<Record<string, unknown>>;
  readonly status: LoopStepStatusValue;
}

export const LoopStepStatus = {
  Pending: 'pending',
  Approved: 'approved',
  Denied: 'denied',
  Running: 'running',
  Done: 'done',
  Failed: 'failed',
  Skipped: 'skipped',
} as const;

export type LoopStepStatusValue = (typeof LoopStepStatus)[keyof typeof LoopStepStatus];

/** Result of one completed loop cycle. */
export interface CycleReport {
  readonly cycleId: string;
  readonly wake: WakeReason;
  readonly stepsPlanned: number;
  readonly stepsExecuted: number;
  readonly stepsDenied: number;
  readonly spoonsSpent: number;
  readonly durationMs: number;
  readonly outcome: 'completed' | 'partial' | 'blocked' | 'error' | 'idle';
  readonly notes: readonly string[];
}

/** Budgets that bound a cycle. */
export interface LoopBudget {
  /** Max steps per cycle. */
  readonly maxSteps: number;
  /** Max spoons per cycle. */
  readonly maxSpoons: Spoons;
  /** Wall-clock ceiling in milliseconds. */
  readonly timeMs: number;
}

export const DEFAULT_LOOP_BUDGET: LoopBudget = {
  maxSteps: 12,
  maxSpoons: 4,
  timeMs: 30_000,
};

/** Executor: performs an approved step. Implemented by the tool runtime. */
export type StepExecutor = (step: LoopStep) => Promise<Result<Record<string, unknown>>>;

/** Planner: turns a wake reason into ordered steps. */
export type CyclePlanner = (
  wake: WakeReason,
  budget: LoopBudget,
) => Promise<readonly LoopStep[]>;

/** Gate: decides whether a step may run. Implemented by autonomy. */
export type StepPermissionGate = (
  step: LoopStep,
) => Promise<{ readonly allowed: boolean; readonly reason: string }>;

/** Reflect hook invoked after each cycle. Used by the evolve engine. */
export type ReflectionHook = (report: CycleReport) => Promise<void> | void;

/** Loop state for observability. */
export interface LoopState {
  readonly cycles: number;
  readonly lastCycleAt: EpochMs | null;
  readonly idle: boolean;
  readonly queueDepth: number;
}

/**
 * The AgentLoop. Construct with collaborators, then wake it as events
 * arrive. Cycles are serialized: a running loop will queue wake-ups.
 */
export class AgentLoop {
  private queue: WakeReason[] = [];
  private running = false;
  private cycleCount = 0;
  private lastCycleAt: EpochMs | null = null;
  private readonly reflections: ReflectionHook[] = [];
  private readonly notes: string[] = [];

  constructor(
    private readonly planner: CyclePlanner,
    private readonly executor: StepExecutor,
    private readonly gate: StepPermissionGate,
    private readonly budget: LoopBudget = DEFAULT_LOOP_BUDGET,
    private readonly onError?: (message: string, error: unknown) => void,
  ) {}

  /** Queue a wake-up; returns position in the queue (1 = next). */
  wake(reason: WakeReason): number {
    this.queue.push(reason);
    return this.queue.length;
  }

  /** Register a post-cycle reflection hook. */
  reflect(hook: ReflectionHook): void {
    this.reflections.push(hook);
  }

  /** Run cycles until the queue is empty. Safe to call re-entrantly (queues). */
  async drain(): Promise<readonly CycleReport[]> {
    if (this.running) {
      // A cycle is already draining; the queued wake-ups will be picked up.
      return [];
    }
    this.running = true;
    const reports: CycleReport[] = [];
    try {
      while (this.queue.length > 0) {
        const wake = this.queue.shift();
        if (!wake) break;
        const report = await this.runCycle(wake);
        reports.push(report);
        for (const hook of this.reflections) {
          try {
            await hook(report);
          } catch (error) {
            this.onError?.('reflection hook failed', error);
          }
        }
      }
    } finally {
      this.running = false;
    }
    return reports;
  }

  /** Execute exactly one cycle for the given wake reason. */
  private async runCycle(wake: WakeReason): Promise<CycleReport> {
    const startedAt = Date.now();
    const cycleId = makeId('cycle');
    this.cycleCount++;
    this.lastCycleAt = startedAt;
    this.notes.length = 0;

    let steps: readonly LoopStep[] = [];
    try {
      steps = await this.planner(wake, this.budget);
    } catch (error) {
      this.onError?.('planner failed', error);
      return this.finish(cycleId, wake, [], {
        outcome: 'error',
        notes: [...this.notes, `planner error: ${describe(error)}`],
      }, startedAt);
    }

    const bounded = steps.slice(0, this.budget.maxSteps);
    if (bounded.length < steps.length) {
      this.notes.push(`planner proposed ${steps.length} steps; budget allows ${this.budget.maxSteps}`);
    }

    let executed = 0;
    let denied = 0;
    let spoons = 0;

    for (const step of bounded) {
      if (spoons + step.spoonCost > this.budget.maxSpoons) {
        this.notes.push(`stopped before "${step.description}": spoon budget reached`);
        break;
      }
      if (Date.now() - startedAt > this.budget.timeMs) {
        this.notes.push('cycle hit wall-clock ceiling; deferring remainder');
        break;
      }

      if (step.hasSideEffects) {
        const verdict = await this.gate(step);
        if (!verdict.allowed) {
          denied++;
          this.notes.push(`denied "${step.description}": ${verdict.reason}`);
          continue;
        }
      }

      let result: Result<Record<string, unknown>>;
      try {
        result = await this.executor(step);
      } catch (error) {
        result = err(engineError('loop', ErrorCode.Internal, describe(error)));
      }

      if (result.ok) {
        executed++;
        spoons += step.spoonCost;
      } else {
        this.notes.push(`step "${step.description}" failed: ${result.error.message}`);
      }
    }

    const outcome: CycleReport['outcome'] =
      denied === bounded.length && bounded.length > 0
        ? 'blocked'
        : executed === 0 && bounded.length > 0
          ? 'error'
          : executed < bounded.length
            ? 'partial'
            : 'completed';

    return this.finish(
      cycleId,
      wake,
      bounded,
      { outcome, notes: [...this.notes], executed, denied, spoons },
      startedAt,
    );
  }

  private finish(
    cycleId: string,
    wake: WakeReason,
    steps: readonly LoopStep[],
    tally: {
      outcome: CycleReport['outcome'];
      notes: readonly string[];
      executed?: number;
      denied?: number;
      spoons?: number;
    },
    startedAt: number,
  ): CycleReport {
    return {
      cycleId,
      wake,
      stepsPlanned: steps.length,
      stepsExecuted: tally.executed ?? 0,
      stepsDenied: tally.denied ?? 0,
      spoonsSpent: clamp(tally.spoons ?? 0, 0, Number.MAX_SAFE_INTEGER),
      durationMs: Math.max(0, Date.now() - startedAt),
      outcome: tally.outcome,
      notes: tally.notes,
    };
  }

  /** Current observability state. */
  state(): LoopState {
    return {
      cycles: this.cycleCount,
      lastCycleAt: this.lastCycleAt,
      idle: !this.running && this.queue.length === 0,
      queueDepth: this.queue.length,
    };
  }
}

/** Human-describe an unknown error. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Convenience: build a pending step. */
export function makeStep(
  description: string,
  action: Record<string, unknown>,
  spoonCost: Spoons,
  hasSideEffects = false,
): LoopStep {
  return {
    id: makeId('step'),
    description,
    spoonCost,
    hasSideEffects,
    action,
    status: LoopStepStatus.Pending,
  };
}
