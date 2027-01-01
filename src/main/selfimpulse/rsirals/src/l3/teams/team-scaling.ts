// Team scaling heuristics (MASS §5.3): choose topology kind, team size and
// message budget from task difficulty and token allowances. Pure functions —
// the engine applies the recommendation when constructing SubAgentTeam.

import type { TeamMessageBudget, TeamTopologyKind } from '../types.js';

export interface ScalingRecommendation {
  readonly topology: TeamTopologyKind;
  readonly teamSize: number;
  readonly budget: TeamMessageBudget;
  readonly rationale: string;
}

export interface ScalingInput {
  readonly difficulty?: 'easy' | 'medium' | 'hard';
  readonly expectedSteps?: number;
  readonly needsVerification?: boolean;
  readonly needsDebate?: boolean;
  readonly tokenAllowancePerTask: number;
}

/** Rough per-message cost estimate used for budget sizing. */
export const DEFAULT_MESSAGE_TOKEN_ESTIMATE = 350;

export function recommendTeamSize(difficulty: ScalingInput['difficulty'], expectedSteps?: number): number {
  const base = difficulty === 'hard' ? 4 : difficulty === 'medium' ? 3 : 2;
  const stepFloor = expectedSteps ? Math.min(6, Math.ceil(expectedSteps / 3) + 1) : 0;
  return Math.max(base, stepFloor);
}

export function recommendBudget(teamSize: number, tokenAllowance: number): TeamMessageBudget {
  // Keep per-message estimate conservative so budgets rarely truncate mid-round.
  const perMessage = DEFAULT_MESSAGE_TOKEN_ESTIMATE;
  const maxTokens = Math.max(perMessage * 4, tokenAllowance);
  const maxMessages = Math.max(4, Math.floor(maxTokens / perMessage));
  const maxRounds = Math.max(2, Math.min(8, Math.floor(maxMessages / Math.max(1, teamSize))));
  return { maxMessages, maxRounds, maxTokens };
}

/**
 * Select topology by task shape:
 * - debate when adversarial verification is requested;
 * - hierarchical for hard multi-step tasks (planner → workers → synthesizer);
 * - chain for sequential multi-step tasks;
 * - star for simple tasks with a coordinator + workers.
 */
export function recommendTopology(input: ScalingInput): TeamTopologyKind {
  if (input.needsDebate) return 'debate';
  if (input.difficulty === 'hard' && (input.expectedSteps ?? 0) >= 4) return 'hierarchical';
  if ((input.expectedSteps ?? 0) >= 2) return 'chain';
  if (input.needsVerification || input.difficulty === 'medium') return 'star';
  return 'star';
}

export function recommendTeam(input: ScalingInput): ScalingRecommendation {
  const topology = recommendTopology(input);
  const teamSize = Math.max(2, recommendTeamSize(input.difficulty, input.expectedSteps) + (input.needsDebate ? 1 : 0));
  const budget = recommendBudget(teamSize, input.tokenAllowancePerTask);
  const reasons: string[] = [];
  reasons.push(`topology=${topology} from difficulty=${input.difficulty ?? 'unknown'}`);
  if (input.needsDebate) reasons.push('debate requested');
  if (input.needsVerification) reasons.push('verification-heavy');
  reasons.push(`size=${teamSize} within ${input.tokenAllowancePerTask} tokens`);
  return { topology, teamSize, budget, rationale: reasons.join('; ') };
}

/** Scale a fixed budget when the team grows: messages/rounds grow sublinearly. */
export function scaleBudgetForSize(budget: TeamMessageBudget, teamSize: number, previousSize: number): TeamMessageBudget {
  const ratio = Math.max(1, teamSize / Math.max(1, previousSize));
  const sublinear = 1 + Math.log2(ratio);
  return {
    maxMessages: Math.ceil(budget.maxMessages * sublinear),
    maxRounds: budget.maxRounds,
    maxTokens: Math.ceil(budget.maxTokens * sublinear),
  };
}

/** Guard: token allowance below the minimum viable budget is rejected. */
export function assertViableAllowance(tokenAllowance: number): void {
  if (tokenAllowance < DEFAULT_MESSAGE_TOKEN_ESTIMATE * 2) {
    throw new Error(
      `token allowance ${tokenAllowance} too small for a viable team (min ${DEFAULT_MESSAGE_TOKEN_ESTIMATE * 2})`,
    );
  }
}
