/**
 * shared/types/states.ts — The state machines (spec §5).
 *
 * Two machines, both total: every legal transition is listed; every
 * unlisted transition is rejected. A rejected, revoked or rolled-back
 * version is NEVER reactivated — a fix is a new version.
 */

import type { CandidateState, TaskState } from './records';

/** A legal transition edge. */
export interface TransitionEdge<S extends string> {
  readonly from: S;
  readonly to: S;
}

/** Candidate machine (spec §5). */
export const CANDIDATE_TRANSITIONS: readonly TransitionEdge<CandidateState>[] = [
  { from: 'proposed', to: 'screened' },
  { from: 'screened', to: 'scanned' },
  { from: 'scanned', to: 'gated' },
  { from: 'gated', to: 'shadow' },
  { from: 'shadow', to: 'suggest' },
  { from: 'suggest', to: 'canary' },
  { from: 'canary', to: 'active' },
  { from: 'proposed', to: 'rejected' },
  { from: 'screened', to: 'rejected' },
  { from: 'scanned', to: 'rejected' },
  { from: 'gated', to: 'rejected' },
  { from: 'shadow', to: 'rejected' },
  { from: 'shadow', to: 'rolled_back' },
  { from: 'shadow', to: 'revoked' },
  { from: 'suggest', to: 'rejected' },
  { from: 'suggest', to: 'rolled_back' },
  { from: 'suggest', to: 'revoked' },
  { from: 'canary', to: 'rejected' },
  { from: 'canary', to: 'rolled_back' },
  { from: 'canary', to: 'revoked' },
  { from: 'active', to: 'rolled_back' },
  { from: 'active', to: 'revoked' },
  { from: 'active', to: 'retired' },
];

/** Task machine (spec §5). */
export const TASK_TRANSITIONS: readonly TransitionEdge<TaskState>[] = [
  { from: 'received', to: 'admitted' },
  { from: 'admitted', to: 'planning' },
  { from: 'planning', to: 'executing' },
  { from: 'executing', to: 'awaiting_approval' },
  { from: 'awaiting_approval', to: 'executing' },
  { from: 'executing', to: 'verifying' },
  { from: 'verifying', to: 'succeeded' },
  { from: 'verifying', to: 'failed' },
  { from: 'verifying', to: 'unverified' },
  { from: 'received', to: 'cancelled' },
  { from: 'admitted', to: 'cancelled' },
  { from: 'planning', to: 'cancelled' },
  { from: 'executing', to: 'cancelled' },
  { from: 'awaiting_approval', to: 'cancelled' },
  { from: 'verifying', to: 'cancelled' },
  { from: 'received', to: 'budget_exceeded' },
  { from: 'admitted', to: 'budget_exceeded' },
  { from: 'planning', to: 'budget_exceeded' },
  { from: 'executing', to: 'budget_exceeded' },
  { from: 'awaiting_approval', to: 'budget_exceeded' },
  { from: 'verifying', to: 'budget_exceeded' },
];

/** Terminal candidate states (no outgoing edges except none). */
export const CANDIDATE_TERMINAL: readonly CandidateState[] = [
  'rejected', 'rolled_back', 'revoked', 'retired',
];

/** Terminal task states. */
export const TASK_TERMINAL: readonly TaskState[] = [
  'succeeded', 'failed', 'unverified', 'cancelled', 'budget_exceeded',
];

/** Is this transition legal? */
export function isLegal<S extends string>(edges: readonly TransitionEdge<S>[], from: S, to: S): boolean {
  return edges.some((edge) => edge.from === from && edge.to === to);
}

/** Legal targets from a state. */
export function legalTargets<S extends string>(edges: readonly TransitionEdge<S>[], from: S): readonly S[] {
  return edges.filter((edge) => edge.from === from).map((edge) => edge.to);
}

/**
 * The never-reactivate rule (spec §5): a rejected/revoked/rolled-back
 * candidate may never return to a live state; a fix is a NEW candidate.
 */
export function canEverReactivate(state: CandidateState): boolean {
  return !CANDIDATE_TERMINAL.includes(state);
}
