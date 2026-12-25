// Proposal-only recovery planning for the long-horizon module.
//
// Failed nodes get exactly one intervention each, ordered root cause first:
// a failed node another failed node depends on is repaired before its
// dependent. Blocked nodes get a step only when no root repair applies.
// Nothing here applies a proposal.

import {
  DECOMPOSE_PROGRESS_THRESHOLD,
  LH_TERMINAL_TASK_STATUSES,
  RECOVERY_EST_MINUTES,
  RECOVERY_RETRY_ATTEMPT_CEILING,
  type LhMission,
  type LhRecoveryPlan,
  type LhRecoveryStep,
  type LhTask,
} from './types';

/** Statuses that can never satisfy a dependent. */
const DEAD_STATUSES: readonly string[] = ['failed', 'skipped', 'cancelled'];

/** True when a status is terminal. */
export function isTerminalStatus(status: LhTask['status']): boolean {
  return (LH_TERMINAL_TASK_STATUSES as readonly string[]).includes(status);
}

/**
 * Order failed nodes root cause first. Memoized recursion is safe because
 * cycles are rejected when the graph is built.
 */
export function orderRootCauseFirst(
  failedTasks: readonly LhTask[],
  byId: ReadonlyMap<string, LhTask>,
): readonly LhTask[] {
  const failedIds = new Set(failedTasks.map((task) => task.id));
  const cache = new Map<string, number>();
  const depthAmongFailed = (task: LhTask): number => {
    const cached = cache.get(task.id);
    if (cached !== undefined) return cached;
    let depth = 0;
    for (const dep of task.dependsOn) {
      if (!failedIds.has(dep)) continue;
      const depTask = byId.get(dep);
      if (depTask !== undefined) depth = Math.max(depth, depthAmongFailed(depTask) + 1);
    }
    cache.set(task.id, depth);
    return depth;
  };
  return [...failedTasks].sort((a, b) => depthAmongFailed(a) - depthAmongFailed(b));
}

/** Deterministic split titles for an over-broad failed node. */
export function decomposeTitles(task: LhTask): readonly string[] {
  return Object.freeze([
    `Part 1: ${task.title}`.slice(0, 300),
    `Part 2: ${task.title} — remainder`.slice(0, 300),
  ]);
}

function depsOf(task: LhTask, byId: ReadonlyMap<string, LhTask>): readonly LhTask[] {
  return task.dependsOn
    .map((id) => byId.get(id))
    .filter((dep): dep is LhTask => dep !== undefined);
}

function allTerminalNonSucceeded(deps: readonly LhTask[]): boolean {
  return deps.length > 0 && deps.every((dep) => dep.status !== 'succeeded' && DEAD_STATUSES.includes(dep.status));
}

function lastErrorOf(task: LhTask): string {
  const value = task.result['lastError'];
  return typeof value === 'string' ? value : 'no error recorded';
}

/** Draft the interventions for one mission, root cause first. */
export function buildRecoverySteps(
  mission: LhMission,
  tasks: readonly LhTask[],
): readonly LhRecoveryStep[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const failed = tasks.filter((task) => task.status === 'failed');
  const blocked = tasks.filter((task) => task.status === 'blocked');
  const steps: LhRecoveryStep[] = [];

  for (const task of orderRootCauseFirst(failed, byId)) {
    const deps = depsOf(task, byId);
    const lastError = lastErrorOf(task);

    if (allTerminalNonSucceeded(deps)) {
      steps.push({
        taskId: task.id,
        taskTitle: task.title,
        action: 'skip_with_rationale',
        rationale:
          `Every dependency is terminal with none succeeded (${deps
            .map((dep) => `'${dep.title}' (${dep.status})`)
            .join(', ')}); this node cannot add value on its own.`,
        estMinutes: RECOVERY_EST_MINUTES.skip_with_rationale,
      });
      continue;
    }

    if (task.kind === 'human') {
      steps.push({
        taskId: task.id,
        taskTitle: task.title,
        action: 'human_escalation',
        rationale: `Human-kind node failed (${task.attemptCount} attempt(s)): ${lastError}`,
        estMinutes: RECOVERY_EST_MINUTES.human_escalation,
        question: `The node '${task.title}' failed (${lastError}). How should the mission proceed?`,
      });
      continue;
    }

    const attemptsExhausted =
      task.attemptCount >= task.maxAttempts ||
      task.attemptCount >= RECOVERY_RETRY_ATTEMPT_CEILING;
    if (attemptsExhausted) {
      if (mission.progress > DECOMPOSE_PROGRESS_THRESHOLD) {
        steps.push({
          taskId: task.id,
          taskTitle: task.title,
          action: 'decompose',
          rationale:
            `Retry budget exhausted (${task.attemptCount}/${task.maxAttempts}) at ${mission.progress}% ` +
            'progress — split the over-broad node into two independent parts.',
          estMinutes: RECOVERY_EST_MINUTES.decompose,
          subtaskTitles: decomposeTitles(task),
        });
      } else {
        steps.push({
          taskId: task.id,
          taskTitle: task.title,
          action: 'human_escalation',
          rationale:
            `Retry budget exhausted (${task.attemptCount}/${task.maxAttempts}) at only ${mission.progress}% ` +
            'progress — a blind split would repeat the failure smaller; a human should decide.',
          estMinutes: RECOVERY_EST_MINUTES.human_escalation,
          question: `Node '${task.title}' failed ${task.attemptCount} time(s): ${lastError}. Retry, split, or drop it?`,
        });
      }
      continue;
    }

    steps.push({
      taskId: task.id,
      taskTitle: task.title,
      action: 'retry_with_backoff',
      rationale:
        `Attempt budget remains (${task.attemptCount}/${task.maxAttempts} used): reset and re-run — last error: ${lastError}`,
      estMinutes: RECOVERY_EST_MINUTES.retry_with_backoff,
    });
  }

  for (const task of blocked) {
    const deps = depsOf(task, byId);
    if (deps.some((dep) => dep.status === 'failed')) continue;
    if (!allTerminalNonSucceeded(deps)) continue;
    steps.push({
      taskId: task.id,
      taskTitle: task.title,
      action: 'skip_with_rationale',
      rationale:
        `Blocked with every dependency terminal and none succeeded (${deps
          .map((dep) => `'${dep.title}' (${dep.status})`)
          .join(', ')}) — no root repair applies.`,
      estMinutes: RECOVERY_EST_MINUTES.skip_with_rationale,
    });
  }

  return Object.freeze(steps);
}

/** Roll plan-level totals from a step list. */
export function planTotals(
  steps: readonly LhRecoveryStep[],
): { readonly estMinutes: number; readonly requiresHuman: boolean } {
  let estMinutes = 0;
  let requiresHuman = false;
  for (const step of steps) {
    estMinutes += step.estMinutes;
    if (step.action === 'human_escalation') requiresHuman = true;
  }
  return { estMinutes, requiresHuman };
}

/** Build a complete proposal record from the drafted steps. */
export function buildRecoveryPlan(
  id: string,
  mission: LhMission,
  steps: readonly LhRecoveryStep[],
  generatedAt: number,
): LhRecoveryPlan {
  const totals = planTotals(steps);
  return {
    id,
    missionId: mission.id,
    status: 'proposed',
    steps,
    estMinutes: totals.estMinutes,
    requiresHuman: totals.requiresHuman,
    generatedAt,
  };
}
