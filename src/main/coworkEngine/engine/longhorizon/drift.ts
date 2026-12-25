// Deterministic drift heuristics for the long-horizon module.
//
// Four checks run over records supplied by the caller: an open horizon past
// its end, an alive node with no recent status change, a blocked node whose
// dependencies cannot satisfy, and an open decision ticket past its expiry.
// The caller supplies the clock and identifier allocator.

import {
  DEFAULT_DRIFT_THRESHOLDS,
  LH_ALIVE_TASK_STATUSES,
  LH_TERMINAL_TASK_STATUSES,
  MS_PER_DAY,
  type DriftThresholds,
  type LhDriftFinding,
  type LhDriftKind,
  type LhHandoff,
  type LhMission,
  type LhTask,
  type Millis,
} from './types';

export { DEFAULT_DRIFT_THRESHOLDS };
export type { DriftThresholds };

/** Identifiers and clock supplied by the caller. */
export interface DriftScanDeps {
  readonly newId: () => string;
  readonly now: Millis;
}

/** True when the scheduled wake window has no gate or is due. */
export function scheduleOpen(task: LhTask, now: Millis): boolean {
  return task.scheduledFor === null || task.scheduledFor <= now;
}

/** True when the node status cannot change again. */
export function isTerminal(task: LhTask): boolean {
  return (LH_TERMINAL_TASK_STATUSES as readonly string[]).includes(task.status);
}

/** Stable dedupe key for one finding subject. */
export function findingKey(
  kind: LhDriftKind,
  missionId: string,
  taskId: string | null,
  handoffId: string | null,
): string {
  return `${kind}:${missionId}:${taskId ?? '-'}:${handoffId ?? '-'}`;
}

/** Dedupe key derived from a persisted finding record. */
export function persistedFindingKey(finding: LhDriftFinding): string {
  return findingKey(finding.kind, finding.missionId, finding.taskId, finding.handoffId);
}

function hoursBetween(from: Millis, to: Millis): number {
  return Math.round((to - from) / 3_600_000);
}

function findingOf(
  deps: DriftScanDeps,
  missionId: string,
  kind: LhDriftKind,
  severity: LhDriftFinding['severity'],
  taskId: string | null,
  handoffId: string | null,
  detail: string,
  evidence: LhDriftFinding['evidence'],
): LhDriftFinding {
  return {
    id: deps.newId(),
    kind,
    severity,
    missionId,
    taskId,
    handoffId,
    detail,
    evidence,
    detectedAt: deps.now,
  };
}

/**
 * Run the four checks for one mission. Findings are emitted in a stable
 * order: mission-level first, then alive nodes in input order, then tickets.
 */
export function scanDrift(
  mission: LhMission,
  tasks: readonly LhTask[],
  handoffs: readonly LhHandoff[],
  thresholds: Readonly<DriftThresholds>,
  deps: DriftScanDeps,
): readonly LhDriftFinding[] {
  const findings: LhDriftFinding[] = [];
  const now = deps.now;
  const alive = tasks.filter((task) =>
    (LH_ALIVE_TASK_STATUSES as readonly string[]).includes(task.status),
  );

  if (mission.status === 'active' && now > mission.horizonEndAt) {
    const daysPast = Math.max(1, Math.round((now - mission.horizonEndAt) / MS_PER_DAY));
    findings.push(
      findingOf(
        deps,
        mission.id,
        'horizon_overrun',
        'high',
        null,
        null,
        `Horizon ended ${daysPast} day(s) ago for a ${mission.horizonDays}-day window with ` +
          `${alive.length} of ${tasks.length} node(s) unfinished (progress ${mission.progress}%).`,
        {
          horizonEndAt: mission.horizonEndAt,
          horizonDays: mission.horizonDays,
          aliveTasks: alive.length,
          totalTasks: tasks.length,
          progress: mission.progress,
        },
      ),
    );
  }

  for (const task of alive) {
    const age = now - task.updatedAt;
    if (task.status === 'blocked') {
      if (age > thresholds.starvationMs) {
        findings.push(
          findingOf(
            deps,
            mission.id,
            'dependency_starvation',
            'high',
            task.id,
            null,
            `'${task.title}' has been blocked for ${hoursBetween(task.updatedAt, now)}h ` +
              `(threshold ${Math.round(thresholds.starvationMs / 3_600_000)}h) — dependencies cannot satisfy.`,
            {
              taskId: task.id,
              status: task.status,
              dependsOn: [...task.dependsOn],
              blockedSince: task.updatedAt,
              ageMs: age,
            },
          ),
        );
      }
      continue;
    }
    if (age > thresholds.stalenessMs) {
      findings.push(
        findingOf(
          deps,
          mission.id,
          'stale_task',
          'medium',
          task.id,
          null,
          `'${task.title}' (${task.status}) unchanged for ${hoursBetween(task.updatedAt, now)}h ` +
            `(threshold ${Math.round(thresholds.stalenessMs / 3_600_000)}h).`,
          {
            taskId: task.id,
            status: task.status,
            lastStatusChangeAt: task.updatedAt,
            ageMs: age,
          },
        ),
      );
    }
  }

  for (const handoff of handoffs) {
    if (handoff.status !== 'open' || handoff.expiresAt > now) continue;
    findings.push(
      findingOf(
        deps,
        mission.id,
        'handoff_expiry',
        'high',
        handoff.taskId,
        handoff.id,
        `Ticket '${handoff.question.slice(0, 120)}' expired after ` +
          `${hoursBetween(handoff.createdAt, now)}h without an answer; the node stays waiting_human.`,
        {
          handoffId: handoff.id,
          taskId: handoff.taskId,
          createdAt: handoff.createdAt,
          expiredAt: handoff.expiresAt,
          urgency: handoff.urgency,
        },
      ),
    );
  }

  return Object.freeze(findings);
}

/** Deterministic one-line summary of a finding set. */
export function summarizeFindings(findings: readonly LhDriftFinding[]): string {
  if (findings.length === 0) {
    return 'No drift detected: horizon, staleness, dependency, and ticket checks are all clear.';
  }
  const byKind = new Map<string, number>();
  for (const finding of findings) {
    byKind.set(finding.kind, (byKind.get(finding.kind) ?? 0) + 1);
  }
  const parts = [...byKind.entries()].map(([kind, count]) => `${kind} x${count}`);
  return `${findings.length} drift finding(s): ${parts.join(', ')}.`;
}

/** Recompute derived statuses from the graph and schedule gate. */
export function recomputeDerivedStatus(
  task: LhTask,
  statusById: ReadonlyMap<string, LhTask['status']>,
  missionStatus: LhMission['status'],
  now: Millis,
): LhTask['status'] {
  if (task.status !== 'pending' && task.status !== 'blocked' && task.status !== 'ready') {
    return task.status;
  }
  const deps = task.dependsOn;
  if (deps.length === 0) {
    return task.status === 'pending' && missionStatus === 'active' && scheduleOpen(task, now)
      ? 'ready'
      : task.status;
  }
  let anyDead = false;
  let allSucceeded = true;
  for (const dep of deps) {
    const depStatus = statusById.get(dep);
    if (depStatus === undefined) continue;
    if ((LH_TERMINAL_TASK_STATUSES as readonly string[]).includes(depStatus) && depStatus !== 'succeeded') {
      anyDead = true;
    }
    if (depStatus !== 'succeeded') allSucceeded = false;
  }
  if (anyDead) return 'blocked';
  if (allSucceeded && missionStatus === 'active' && scheduleOpen(task, now)) return 'ready';
  return 'pending';
}
