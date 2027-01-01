// Phase budget coordinator: splits the engine token cap across L3 phases
// (search / team-rollouts / distillation) with configurable shares, rolling
// unused allocation back to the shared reserve. Complements BudgetGuard's
// global hard stop with per-phase hard stops.

import type { TokenSource, BudgetSnapshot } from './budget.js';

export type L3Phase = 'search' | 'rollouts' | 'distillation' | 'reserve';

export interface PhaseShare {
  readonly search: number; // fractions must sum to <= 1
  readonly rollouts: number;
  readonly distillation: number;
}

export const DEFAULT_PHASE_SHARES: PhaseShare = {
  search: 0.35,
  rollouts: 0.4,
  distillation: 0.2,
  // remainder → reserve
};

export interface PhaseBudgetState {
  readonly phase: L3Phase;
  readonly allocated: number;
  readonly used: number;
  readonly remaining: number;
}

export class PhaseBudgetCoordinator {
  private readonly allocations = new Map<L3Phase, number>();
  private readonly used = new Map<L3Phase, number>((
    ['search', 'rollouts', 'distillation'] as const
  ).map((p) => [p, 0] as const));

  constructor(
    private readonly parent: TokenSource,
    totalTokens: number,
    shares: PhaseShare = DEFAULT_PHASE_SHARES,
  ) {
    const sum = shares.search + shares.rollouts + shares.distillation;
    if (sum > 1) {
      throw new Error(`phase shares sum ${sum} exceeds 1`);
    }
    this.allocations.set('search', Math.floor(totalTokens * shares.search));
    this.allocations.set('rollouts', Math.floor(totalTokens * shares.rollouts));
    this.allocations.set('distillation', Math.floor(totalTokens * shares.distillation));
    this.allocations.set('reserve', totalTokens - sum2(this.allocations));
  }

  /** Charge a phase; overflow pulls from reserve before failing. */
  charge(phase: L3Phase, tokens: number, source: string): void {
    const remaining = this.remainingOf(phase);
    if (tokens <= remaining) {
      this.used.set(phase, (this.used.get(phase) ?? 0) + tokens);
      this.parent.charge(tokens, `${phase}:${source}`);
      return;
    }
    const overflow = tokens - remaining;
    const reserveRemaining = this.remainingOf('reserve');
    if (overflow > reserveRemaining) {
      throw new Error(`phase '${phase}' budget exhausted and reserve insufficient (need ${overflow}, reserve ${reserveRemaining})`);
    }
    this.used.set(phase, this.allocations.get(phase)!);
    this.used.set('reserve', (this.used.get('reserve') ?? 0) + overflow);
    this.parent.charge(tokens, `${phase}:${source}`);
  }

  /** Roll unused phase allocation back into the reserve. */
  rollBack(phase: L3Phase): number {
    const freed = this.remainingOf(phase);
    this.allocations.set(phase, this.used.get(phase) ?? 0);
    this.allocations.set('reserve', (this.allocations.get('reserve') ?? 0) + freed);
    return freed;
  }

  /** Move allocation between phases (e.g. search finished early). */
  transfer(from: L3Phase, to: L3Phase, tokens: number): void {
    if (this.remainingOf(from) < tokens) {
      throw new Error(`cannot transfer ${tokens} from '${from}': only ${this.remainingOf(from)} remaining`);
    }
    this.allocations.set(from, (this.allocations.get(from) ?? 0) - tokens);
    this.allocations.set(to, (this.allocations.get(to) ?? 0) + tokens);
  }

  remainingOf(phase: L3Phase): number {
    return Math.max(0, (this.allocations.get(phase) ?? 0) - (this.used.get(phase) ?? 0));
  }

  state(): readonly PhaseBudgetState[] {
    return (['search', 'rollouts', 'distillation', 'reserve'] as const).map((phase) => ({
      phase,
      allocated: this.allocations.get(phase) ?? 0,
      used: this.used.get(phase) ?? 0,
      remaining: this.remainingOf(phase),
    }));
  }

  /** Global view (delegates to parent guard). */
  globalSnapshot(): BudgetSnapshot {
    return this.parent.snapshot();
  }
}

function sum2(map: ReadonlyMap<L3Phase, number>): number {
  return (map.get('search') ?? 0) + (map.get('rollouts') ?? 0) + (map.get('distillation') ?? 0);
}
