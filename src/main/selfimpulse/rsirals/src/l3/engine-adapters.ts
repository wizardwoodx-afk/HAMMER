// Adapter: convert a SubAgentTeam rollout into the canonical core Trajectory
// so L3 outputs flow through the shared cross-module contract.

import { newId } from './base.js';
import type { TaskId, Trajectory } from './base.js';
import type { TeamRolloutResult } from './types.js';

export function TeamRolloutToTrajectory(rollout: TeamRolloutResult, taskDescription: string): Trajectory {
  const steps = rollout.messages.map((m, i) => ({
    index: i,
    role: m.from,
    action: m.kind,
    observation: m.content,
    thought: m.kind === 'critique' ? m.content : undefined,
    tokensIn: m.tokens,
    tokensOut: m.tokens,
  }));
  return {
    id: newId('trj'),
    taskId: rollout.taskId as TaskId,
    steps,
    outcome: {
      success: rollout.outcome.success,
      score: rollout.outcome.score,
      qualityScore: rollout.outcome.score,
    },
    tokensSpent: rollout.tokensSpent,
    createdAt: Date.now(),
    metadata: {
      teamId: rollout.teamId,
      workflowId: rollout.workflowId,
      messages: rollout.messages.length,
      descriptionChars: taskDescription.length,
    },
  };
}
