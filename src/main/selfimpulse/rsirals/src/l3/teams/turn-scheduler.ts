// Turn scheduler for team rounds: deterministic per-round scheduling of
// subagent turns with a concurrency semaphore and per-turn budget guard —
// keeps team rollouts within message/token ceilings even when roles run
// concurrently.

import { checkAbort } from '../base.js';
import type { TeamTopology, TeamMessage } from '../types.js';
import { buildRoleGraph, downstreamOf, entryRoles } from './role-graph.js';

export interface TurnSlot {
  readonly role: string;
  readonly round: number;
  readonly dependsOn: readonly string[]; // roles whose round-N output is needed
  readonly priority: number; // lower runs first
}

export interface SchedulerOptions {
  readonly maxRounds: number;
  readonly maxConcurrentTurns: number;
  readonly answerRolesLast: boolean;
}

export const DEFAULT_SCHEDULER_OPTIONS: SchedulerOptions = {
  maxRounds: 4,
  maxConcurrentTurns: 4,
  answerRolesLast: true,
};

/**
 * Compute the turn slots for one round: every role speaks at most once per
 * round; roles with upstream dependencies within the same round get higher
 * priority ordering (their dependsOn list is informational for the runner).
 */
export function planTurnSlots(
  topology: TeamTopology,
  round: number,
  options: Partial<SchedulerOptions> = {},
): readonly TurnSlot[] {
  const opts = { ...DEFAULT_SCHEDULER_OPTIONS, ...options };
  const graph = buildRoleGraph(topology);
  const answerSet = new Set(topology.answerRoles);
  const inRound = new Set(
    topology.roles
      .filter((r) => opts.answerRolesLast ? !answerSet.has(r.name) : true)
      .map((r) => r.name),
  );
  const slots: TurnSlot[] = [];
  for (const role of topology.roles) {
    if (round > opts.maxRounds) break;
    const deps = downstreamOf(graph, role.name).length === 0
      ? upstreamInRound(graph, role.name, inRound)
      : [];
    const priority = computePriority(topology, role.name, opts);
    slots.push({ role: role.name, round, dependsOn: deps, priority });
  }
  return slots.sort((a, b) => a.priority - b.priority || a.role.localeCompare(b.role));
}

/** Roles this role must wait for in the same round (its round-0 producers). */
function upstreamInRound(graph: ReturnType<typeof buildRoleGraph>, role: string, inRound: ReadonlySet<string>): string[] {
  return [...new Set(
    graph.edges.filter((e) => e.to === role && inRound.has(e.from)).map((e) => e.from),
  )];
}

function computePriority(topology: TeamTopology, role: string, opts: SchedulerOptions): number {
  const answerSet = new Set(topology.answerRoles);
  if (opts.answerRolesLast && answerSet.has(role)) return 100;
  // entry roles first
  const graph = buildRoleGraph(topology);
  if (entryRoles(graph).includes(role)) return 0;
  return 10;
}

/** Tiny async semaphore for bounded concurrency. */
export class TurnSemaphore {
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(signal?: AbortSignal): Promise<() => void> {
    checkAbort(signal);
    if (this.running < this.limit) {
      this.running++;
      return () => this.release();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.running++;
        resolve(() => this.release());
      });
    });
  }

  private release(): void {
    this.running--;
    const next = this.queue.shift();
    if (next) next();
  }

  inFlight(): number {
    return this.running;
  }

  pending(): number {
    return this.queue.length;
  }
}

/**
 * Execute turn slots with bounded concurrency. The runner callback receives
 * a slot and returns the produced message (or undefined when the role
 * declined to speak). Results preserve slot order.
 */
export async function executeTurns(
  slots: readonly TurnSlot[],
  runner: (slot: TurnSlot) => Promise<TeamMessage | undefined>,
  options: Partial<SchedulerOptions> = {},
  signal?: AbortSignal,
): Promise<readonly (TeamMessage | undefined)[]> {
  const opts = { ...DEFAULT_SCHEDULER_OPTIONS, ...options };
  const semaphore = new TurnSemaphore(opts.maxConcurrentTurns);
  const results: Array<Promise<TeamMessage | undefined>> = [];
  for (const slot of slots) {
    results.push((async () => {
      const release = await semaphore.acquire(signal);
      try {
        return await runner(slot);
      } finally {
        release();
      }
    })());
  }
  return Promise.all(results);
}

/** Budget-aware turn truncation: stop scheduling when the token budget for
 * the round is exhausted. */
export function truncateSlotsToBudget(
  slots: readonly TurnSlot[],
  tokenBudgetRemaining: number,
  estimatedTokensPerTurn: number,
): readonly TurnSlot[] {
  if (estimatedTokensPerTurn <= 0) return slots;
  const affordable = Math.floor(tokenBudgetRemaining / estimatedTokensPerTurn);
  if (affordable >= slots.length) return slots;
  return slots.slice(0, Math.max(0, affordable));
}
