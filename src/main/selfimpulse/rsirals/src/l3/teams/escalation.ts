// Escalation policy for team rollouts (MASS resilience): when a rollout
// fails or truncates, decide the cheapest recovery — retry the same role,
// escalate to a stronger structure (add critic / switch topology), or give
// up and record the failure for curation.

import type { TeamTopologyKind, TeamRolloutResult, TeamMessageBudget } from '../types.js';
import type { Task } from '../base.js';
import { recommendTeam, recommendTopology } from './team-scaling.js';

export type EscalationAction = 'retry' | 'add-critic' | 'switch-topology' | 'expand-budget' | 'give-up';

export interface EscalationContext {
  readonly task: Task;
  readonly rollout: TeamRolloutResult;
  readonly attempt: number; // 1-based
  readonly currentTopology: TeamTopologyKind;
  readonly currentTeamSize: number;
  readonly currentBudget: TeamMessageBudget;
  readonly tokenAllowanceRemaining: number;
}

export interface EscalationDecision {
  readonly action: EscalationAction;
  readonly reason: string;
  readonly nextTopology?: TeamTopologyKind;
  readonly nextTeamSize?: number;
  readonly nextBudget?: TeamMessageBudget;
}

export interface EscalationPolicyConfig {
  readonly maxAttempts: number;
  readonly allowTopologySwitch: boolean;
  /** Truncation reason that triggers budget expansion instead of retry. */
  readonly expandOnTruncation: boolean;
}

export const DEFAULT_ESCALATION_CONFIG: EscalationPolicyConfig = {
  maxAttempts: 3,
  allowTopologySwitch: true,
  expandOnTruncation: true,
};

/**
 * Decide the escalation step. Order of preference:
 * 1. attempts exhausted → give-up;
 * 2. token truncation → expand budget (if allowance allows);
 * 3. message/round truncation on chain/star → switch to debate (verification);
 * 4. low score with success → add-critic for verification;
 * 5. otherwise → plain retry.
 */
export function decideEscalation(
  ctx: EscalationContext,
  config: EscalationPolicyConfig = DEFAULT_ESCALATION_CONFIG,
): EscalationDecision {
  if (ctx.attempt >= config.maxAttempts) {
    return { action: 'give-up', reason: `attempts exhausted (${ctx.attempt}/${config.maxAttempts})` };
  }

  if (config.expandOnTruncation && ctx.rollout.truncatedReason === 'tokens') {
    const scaled: TeamMessageBudget = {
      maxMessages: Math.ceil(ctx.currentBudget.maxMessages * 1.5),
      maxRounds: ctx.currentBudget.maxRounds,
      maxTokens: Math.ceil(ctx.currentBudget.maxTokens * 1.5),
    };
    if (scaled.maxTokens <= ctx.tokenAllowanceRemaining) {
      return {
        action: 'expand-budget',
        reason: `token truncation; expanding budget ${ctx.currentBudget.maxTokens} → ${scaled.maxTokens}`,
        nextBudget: scaled,
      };
    }
    return { action: 'give-up', reason: 'token truncation and no allowance left to expand' };
  }

  if (ctx.rollout.truncatedReason === 'messages' || ctx.rollout.truncatedReason === 'rounds') {
    if (config.allowTopologySwitch && (ctx.currentTopology === 'chain' || ctx.currentTopology === 'star')) {
      return {
        action: 'switch-topology',
        reason: `communication truncation under ${ctx.currentTopology}; debate adds structured turn-taking`,
        nextTopology: 'debate',
        nextTeamSize: ctx.currentTeamSize + 1,
      };
    }
    return {
      action: 'expand-budget',
      reason: `truncation by ${ctx.rollout.truncatedReason}`,
      nextBudget: {
        maxMessages: Math.ceil(ctx.currentBudget.maxMessages * 1.5),
        maxRounds: ctx.currentBudget.maxRounds + 2,
        maxTokens: Math.ceil(ctx.currentBudget.maxTokens * 1.5),
      },
    };
  }

  const score = ctx.rollout.outcome.score;
  if (!ctx.rollout.outcome.success && score < 0.5 && ctx.attempt === 1) {
    // first failure: cheap retry (transient errors are common)
    return { action: 'retry', reason: `score ${score.toFixed(2)} on first attempt; retrying` };
  }
  if (!ctx.rollout.outcome.success && config.allowTopologySwitch) {
    const recommended = recommendTeam({
      difficulty: 'hard',
      expectedSteps: 4,
      needsVerification: true,
      tokenAllowancePerTask: ctx.tokenAllowanceRemaining,
    });
    return {
      action: 'switch-topology',
      reason: `repeated failure (score ${score.toFixed(2)}); escalating to ${recommended.topology}`,
      nextTopology: recommended.topology,
      nextTeamSize: recommended.teamSize,
      nextBudget: recommended.budget,
    };
  }
  if (ctx.rollout.outcome.success && score < 0.8) {
    return { action: 'add-critic', reason: `marginal success (${score.toFixed(2)}); adding verification role` };
  }
  return { action: 'retry', reason: 'unspecified underperformance; retrying' };
}

/** Apply a decision to produce the next rollout's parameters. */
export function applyEscalation(
  decision: EscalationDecision,
  current: { topology: TeamTopologyKind; teamSize: number; budget: TeamMessageBudget },
): { topology: TeamTopologyKind; teamSize: number; budget: TeamMessageBudget } {
  return {
    topology: decision.nextTopology ?? current.topology,
    teamSize: decision.nextTeamSize ?? current.teamSize,
    budget: decision.nextBudget ?? current.budget,
  };
}

/** Escalation ladder summary for telemetry: which action at which attempt. */
export function escalationLadder(
  ctx: Omit<EscalationContext, 'attempt'>,
  config: EscalationPolicyConfig = DEFAULT_ESCALATION_CONFIG,
): ReadonlyArray<{ attempt: number; action: EscalationAction }> {
  const ladder: Array<{ attempt: number; action: EscalationAction }> = [];
  let state = { topology: ctx.currentTopology, teamSize: ctx.currentTeamSize, budget: ctx.currentBudget };
  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    const decision = decideEscalation({ ...ctx, attempt, currentTopology: state.topology, currentTeamSize: state.teamSize, currentBudget: state.budget }, config);
    ladder.push({ attempt, action: decision.action });
    if (decision.action === 'give-up') break;
    state = applyEscalation(decision, state);
  }
  return ladder;
}

export function recommendTopologyForRetry(difficulty: Task['difficulty']): TeamTopologyKind {
  return recommendTopology({ difficulty, tokenAllowancePerTask: 20_000 });
}
