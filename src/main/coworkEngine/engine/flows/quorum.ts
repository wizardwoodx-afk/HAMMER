// Join quorum policies and fail-fast unreachability.

/**
 * A join fires once enough incoming edges have succeeded. The policy decides
 * "enough": all, any, majority, or an explicit quorum count. Skipped upstreams
 * are excluded from the denominator; a branch that never ran is not a vote
 * against the join. Failed or cancelled upstreams shrink the achievable
 * maximum, and when the quota can no longer be met the join fails fast rather
 * than parking forever.
 */

import type { CompiledJoinGroup, FlowNodeErrorRecord, FlowNodeRunStatus } from './types';

/** The state one upstream edge contributes to a join evaluation. */
export interface JoinInputState {
  readonly nodeId: string;
  readonly status: FlowNodeRunStatus;
}

/** Decision returned by a join evaluation. */
export type JoinDecision =
  | { readonly kind: 'wait' }
  | { readonly kind: 'fire'; readonly succeededInputs: readonly string[] }
  | { readonly kind: 'unreachable'; readonly error: FlowNodeErrorRecord };

/** Resolve the required number of successes against a fan-in size. */
export function effectiveQuorum(policy: CompiledJoinGroup['policy'], quorum: number | null, fanIn: number): number | null {
  switch (policy) {
    case 'all':
      return Math.max(fanIn, 1);
    case 'any':
      return 1;
    case 'majority':
      return Math.floor(fanIn / 2) + 1;
    case 'quorum':
      return quorum === null ? Math.max(fanIn, 1) : Math.max(1, Math.min(quorum, fanIn));
  }
}

/** Evaluate a join against its upstream states. */
export function evaluateJoin(group: CompiledJoinGroup, states: readonly JoinInputState[]): JoinDecision {
  const succeeded: string[] = [];
  let excluded = 0;
  let failed = 0;
  let open = 0;
  for (const state of states) {
    switch (state.status) {
      case 'succeeded':
        succeeded.push(state.nodeId);
        break;
      case 'skipped':
        excluded += 1;
        break;
      case 'failed':
      case 'cancelled':
        failed += 1;
        break;
      case 'pending':
      case 'running':
      case 'waiting':
        open += 1;
        break;
    }
  }
  const denominator = states.length - excluded;
  const required = effectiveQuorum(group.policy, group.quorum, Math.max(denominator, 1)) ?? Math.max(denominator, 1);
  if (succeeded.length >= required) return { kind: 'fire', succeededInputs: succeeded };
  const achievable = succeeded.length + open;
  if (achievable < required) {
    return {
      kind: 'unreachable',
      error: {
        code: 'flows.join_quorum_unreachable',
        message:
          `Join '${group.nodeId}' can no longer reach its quota: policy '${group.policy}' needs ` +
          `${required} succeeded input(s) of ${denominator} candidate(s), ${succeeded.length} succeeded, ` +
          `${failed} failed/cancelled, ${open} still open.`,
        retryable: false,
      },
    };
  }
  return { kind: 'wait' };
}

/** Describe a join policy for inspection surfaces. */
export function describeJoinPolicy(group: CompiledJoinGroup): string {
  const fanIn = group.upstreamIds.length;
  const required = effectiveQuorum(group.policy, group.quorum, Math.max(fanIn, 1)) ?? fanIn;
  const label =
    group.policy === 'all'
      ? 'all'
      : group.policy === 'any'
        ? 'any'
        : group.policy === 'majority'
          ? 'majority'
          : 'quorum';
  return `${label} of ${required} (fan-in ${fanIn})`;
}
