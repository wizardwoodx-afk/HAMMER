// Champion A/B test (MASS promotion guard): paired evaluation of incumbent
// vs challenger genome on the same task batch with a one-sided paired sign
// test; promotion only when the challenger wins statistically, guarding
// against noise-driven regressions in the deployed workflow.

import type { Task } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { ModelClient } from '../ports.js';
import type { ScoredGenome, TeamMessageBudget, WorkflowGenome } from '../types.js';
import { SubAgentTeam, defaultJudge } from '../teams/sub-agent-team.js';
import { mean } from '../base.js';

export interface AbTestOptions {
  readonly budget: TeamMessageBudget;
  readonly minWinRate: number; // paired wins required (0..1), default 0.6
  readonly minDelta: number; // minimum mean score delta, default 0.01
}

export interface AbTestResult {
  readonly incumbentScores: readonly number[];
  readonly challengerScores: readonly number[];
  readonly incumbentMean: number;
  readonly challengerMean: number;
  readonly delta: number;
  readonly winRate: number; // fraction of tasks challenger >= incumbent
  readonly promote: boolean;
  readonly reason: string;
}

/** One-sided paired sign test p-value (normal approximation, no deps). */
export function pairedSignTest(wins: number, ties: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  // count ties as half wins for the normal approximation
  const p = (wins + ties / 2) / n;
  const mu = 0.5;
  const sigma = Math.sqrt(0.25 / n);
  if (sigma === 0) return p >= 0.5 ? 1 : 0;
  const z = (p - mu) / sigma;
  // One-sided UPPER tail: p-value for "challenger is better" is P(Z ≥ z),
  // not Φ(z) (which is ≥ 0.5 whenever the challenger wins).
  return 0.5 * (1 - erf(z));
}

/** Abramowitz–Stegun erf approximation. */
export function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

export class ChampionAbTest {
  constructor(
    private readonly model: ModelClient,
    private readonly bus: EventBus,
    private readonly options: AbTestOptions,
  ) {}

  /** Paired evaluation: both genomes run on identical tasks in the same order. */
  async run(
    incumbent: ScoredGenome,
    challenger: { genome: WorkflowGenome; name?: string },
    tasks: readonly Task[],
    signal?: AbortSignal,
  ): Promise<AbTestResult> {
    const incScores = await runGenome(this.model, this.bus, incumbent.genome, tasks, this.options.budget, signal);
    const chalScores = await runGenome(this.model, this.bus, challenger.genome, tasks, this.options.budget, signal);

    let wins = 0;
    let ties = 0;
    let losses = 0;
    for (let i = 0; i < tasks.length; i++) {
      const d = (chalScores[i] ?? 0) - (incScores[i] ?? 0);
      if (d > 1e-9) wins++;
      else if (d < -1e-9) losses++;
      else ties++;
    }

    const incMean = mean(incScores);
    const chalMean = mean(chalScores);
    const delta = chalMean - incMean;
    const winRate = tasks.length > 0 ? (wins + ties * 0.5) / tasks.length : 0;
    const pValue = pairedSignTest(wins, ties, losses);
    const minWinRate = this.options.minWinRate ?? 0.6;
    const minDelta = this.options.minDelta ?? 0.01;

    const promote = delta >= minDelta && winRate >= minWinRate && pValue <= 0.05;
    const reason = promote
      ? `challenger wins: delta=${delta.toFixed(4)}, winRate=${winRate.toFixed(2)}, p=${pValue.toFixed(4)}`
      : `promotion rejected: delta=${delta.toFixed(4)} (min ${minDelta}), winRate=${winRate.toFixed(2)} (min ${minWinRate}), p=${pValue.toFixed(4)}`;

    this.bus.emit('l3/workflow.generation', {
      generation: -1,
      bestScore: chalMean,
      bestEfficiency: 0,
    });

    return {
      incumbentScores: incScores,
      challengerScores: chalScores,
      incumbentMean: incMean,
      challengerMean: chalMean,
      delta,
      winRate,
      promote,
      reason,
    };
  }
}

async function runGenome(
  model: ModelClient,
  bus: EventBus,
  genome: WorkflowGenome,
  tasks: readonly Task[],
  budget: TeamMessageBudget,
  signal?: AbortSignal,
): Promise<number[]> {
  const team = new SubAgentTeam(
    {
      kind: genome.topology,
      roles: genome.roles,
      edges: genome.edges,
      answerRoles: genome.answerRoles,
    },
    model,
    bus,
    { budget },
    defaultJudge,
  );
  const scores: number[] = [];
  for (const task of tasks) {
    const rollout = await team.run({ taskId: task.id, taskDescription: task.description, expected: task.expected }, signal);
    scores.push(rollout.outcome.score);
  }
  return scores;
}
