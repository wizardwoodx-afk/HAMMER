// Team topology builders (MASS arXiv:2610.12176): star, chain, debate,
// hierarchical role graphs + validation of reachability to an answer role.

import { ValidationError } from '../errors.js';
import type { RoleSpec, TeamTopology, TeamTopologyKind } from '../types.js';

export interface TopologyBuildOptions {
  readonly plannerPrompt?: string;
  readonly executorPrompt?: string;
  readonly criticPrompt?: string;
  readonly synthesizerPrompt?: string;
  readonly debateRounds?: number;
  readonly maxOutputTokensPerRole?: number;
  readonly extraRoles?: readonly RoleSpec[];
}

const DEFAULT_OUTPUT_TOKENS = 512;

function role(
  name: string,
  systemPrompt: string,
  canMessage: readonly string[] | '*',
  maxOutputTokens = DEFAULT_OUTPUT_TOKENS,
  temperature?: number,
): RoleSpec {
  return { name, systemPrompt, canMessage, maxOutputTokens, temperature };
}

/** Star: planner fans tasks out to workers (executor + critic), synthesizer merges. */
export function buildStarTopology(options: TopologyBuildOptions = {}): TeamTopology {
  return {
    kind: 'star',
    roles: [
      role('planner', options.plannerPrompt ?? 'You are the planner. Decompose the task and dispatch subtasks to teammates.', '*'),
      role('executor', options.executorPrompt ?? 'You are the executor. Produce a concrete draft answer for your subtask.', ['planner', 'synthesizer']),
      role('critic', options.criticPrompt ?? 'You are the critic. Identify flaws and risks in drafts you receive.', ['executor', 'planner']),
      role('synthesizer', options.synthesizerPrompt ?? 'You are the synthesizer. Merge drafts and critiques into one final answer.', '*'),
      ...(options.extraRoles ?? []),
    ],
    edges: [
      { from: 'planner', to: 'executor' },
      { from: 'planner', to: 'critic' },
      { from: 'executor', to: 'critic' },
      { from: 'critic', to: 'synthesizer' },
      { from: 'executor', to: 'synthesizer' },
    ],
    answerRoles: ['synthesizer'],
  };
}

/** Chain: linear planner→executor→critic→synthesizer pipeline. */
export function buildChainTopology(options: TopologyBuildOptions = {}): TeamTopology {
  const names = ['planner', 'executor', 'critic', 'synthesizer'];
  const prompts: Record<string, string | undefined> = {
    planner: options.plannerPrompt,
    executor: options.executorPrompt,
    critic: options.criticPrompt,
    synthesizer: options.synthesizerPrompt,
  };
  const defaults: Record<string, string> = {
    planner: 'You are the planner. Produce a step-by-step plan for the task.',
    executor: 'You are the executor. Execute the plan and produce a draft answer.',
    critic: 'You are the critic. Review and improve the draft answer.',
    synthesizer: 'You are the synthesizer. Output the final corrected answer.',
  };
  const roles = names.map((n, i) =>
    role(n, prompts[n] ?? defaults[n], i < names.length - 1 ? [names[i + 1]] : []),
  );
  return {
    kind: 'chain',
    roles: [...roles, ...(options.extraRoles ?? [])],
    edges: names.slice(0, -1).map((n, i) => ({ from: n, to: names[i + 1] })),
    answerRoles: ['synthesizer'],
  };
}

/** Debate: two debater roles argue N rounds, judge decides the answer. */
export function buildDebateTopology(options: TopologyBuildOptions = {}): TeamTopology {
  const judgePrompt =
    options.synthesizerPrompt ?? 'You are the judge. Weigh both sides of the debate and output the final answer.';
  return {
    kind: 'debate',
    roles: [
      role('debater_a', 'You are debater A. Argue the strongest case for your position.', '*'),
      role('debater_b', 'You are debater B. Rebut A and argue the strongest opposing case.', '*'),
      role('judge', judgePrompt, ['debater_a', 'debater_b']),
      ...(options.extraRoles ?? []),
    ],
    edges: [
      { from: 'debater_a', to: 'debater_b' },
      { from: 'debater_b', to: 'debater_a' },
      { from: 'debater_a', to: 'judge' },
      { from: 'debater_b', to: 'judge' },
    ],
    answerRoles: ['judge'],
  };
}

/** Hierarchical: manager → two leads → workers, leads report up, manager answers. */
export function buildHierarchicalTopology(options: TopologyBuildOptions = {}): TeamTopology {
  return {
    kind: 'hierarchical',
    roles: [
      role('manager', options.plannerPrompt ?? 'You are the manager. Delegate to leads, integrate reports, give the final answer.', '*'),
      role('lead_research', 'You are the research lead. Direct workers and report findings upward.', ['manager', 'worker_1', 'worker_2']),
      role('lead_ops', 'You are the operations lead. Verify feasibility and report upward.', ['manager', 'worker_1', 'worker_2']),
      role('worker_1', options.executorPrompt ?? 'You are a worker. Produce artifacts as directed by your lead.', ['lead_research', 'lead_ops']),
      role('worker_2', options.executorPrompt ?? 'You are a worker. Produce artifacts as directed by your lead.', ['lead_research', 'lead_ops']),
      ...(options.extraRoles ?? []),
    ],
    edges: [
      { from: 'manager', to: 'lead_research' },
      { from: 'manager', to: 'lead_ops' },
      { from: 'lead_research', to: 'worker_1' },
      { from: 'lead_research', to: 'worker_2' },
      { from: 'lead_ops', to: 'worker_1' },
      { from: 'worker_1', to: 'lead_research' },
      { from: 'worker_2', to: 'lead_research' },
      { from: 'lead_research', to: 'manager' },
      { from: 'lead_ops', to: 'manager' },
    ],
    answerRoles: ['manager'],
  };
}

export function buildTopology(kind: TeamTopologyKind, options: TopologyBuildOptions = {}): TeamTopology {
  switch (kind) {
    case 'star': return buildStarTopology(options);
    case 'chain': return buildChainTopology(options);
    case 'debate': return buildDebateTopology(options);
    case 'hierarchical': return buildHierarchicalTopology(options);
    default: throw new ValidationError(`unknown topology kind: ${kind}`);
  }
}

/** Validate a topology: unique role names, edges reference existing roles,
 * at least one answer role exists, and every role can reach an answer role. */
export function validateTopology(topology: TeamTopology): readonly string[] {
  const problems: string[] = [];
  const names = new Set(topology.roles.map((r) => r.name));
  if (names.size !== topology.roles.length) problems.push('duplicate role names');
  for (const edge of topology.edges) {
    if (!names.has(edge.from)) problems.push(`edge from unknown role ${edge.from}`);
    if (!names.has(edge.to)) problems.push(`edge to unknown role ${edge.to}`);
  }
  const answerSet = new Set(topology.answerRoles);
  for (const a of topology.answerRoles) if (!names.has(a)) problems.push(`answer role ${a} not defined`);
  if (answerSet.size === 0) problems.push('no answer roles');

  // BFS reachability from each role to any answer role.
  const adj = new Map<string, string[]>();
  for (const e of topology.edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
  for (const r of topology.roles) {
    if (answerSet.has(r.name)) continue;
    const seen = new Set([r.name]);
    const queue = [r.name];
    let reachable = false;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (answerSet.has(cur)) {
        reachable = true;
        break;
      }
      for (const nxt of adj.get(cur) ?? []) if (!seen.has(nxt)) {
        seen.add(nxt);
        queue.push(nxt);
      }
    }
    if (!reachable) problems.push(`role ${r.name} cannot reach an answer role`);
  }
  return problems;
}

/** Estimated token cost per full team rollout (planning heuristic for search). */
export function estimateTopologyCost(topology: TeamTopology, rounds: number): number {
  const perMessage = topology.roles.reduce((acc, r) => acc + r.maxOutputTokens, 0) / topology.roles.length;
  const edgesPerRound = Math.max(1, topology.edges.length);
  return Math.ceil(perMessage * edgesPerRound * Math.max(1, rounds));
}
