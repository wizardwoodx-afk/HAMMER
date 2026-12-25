// Workflow genome operations (MASS arXiv:2610.12176): seed populations from
// topology templates, hashing, serialization, and prompt-template slots.

import { newId, seededRandom } from '../base.js';
import type { RoleSpec, PromptTemplate, WorkflowGenome, TeamTopology, TopologyEdges } from '../types.js';
import { buildChainTopology, buildStarTopology, buildDebateTopology, buildHierarchicalTopology } from '../teams/topology.js';

export const SEED_TEMPLATES: readonly PromptTemplate[] = [
  { id: 'tpl_plan', role: 'planner', template: 'Task: {task}\nConversation so far:\n{history}\nAs {role}, produce a numbered plan.', source: 'seed' },
  { id: 'tpl_exec', role: 'executor', template: 'Task: {task}\nConversation so far:\n{history}\nAs {role}, execute the plan and draft the answer.', source: 'seed' },
  { id: 'tpl_critic', role: 'critic', template: 'Task: {task}\nConversation so far:\n{history}\nAs {role}, critique the draft and list concrete fixes.', source: 'seed' },
  { id: 'tpl_synth', role: 'synthesizer', template: 'Task: {task}\nConversation so far:\n{history}\nAs {role}, merge everything into the final answer.', source: 'seed' },
  { id: 'tpl_debater', role: 'debater_a', template: 'Task: {task}\nDebate history:\n{history}\nAs {role}, argue your position.', source: 'seed' },
  { id: 'tpl_debater_b', role: 'debater_b', template: 'Task: {task}\nDebate history:\n{history}\nAs {role}, rebut and argue.', source: 'seed' },
  { id: 'tpl_judge', role: 'judge', template: 'Task: {task}\nDebate history:\n{history}\nAs {role}, decide the final answer.', source: 'seed' },
  { id: 'tpl_manager', role: 'manager', template: 'Task: {task}\nReports:\n{history}\nAs {role}, delegate and produce the final answer.', source: 'seed' },
];

export function genomeFromTopology(topology: TeamTopology, generation = 0, lineage: readonly string[] = []): WorkflowGenome {
  return {
    id: newId('wf'),
    topology: topology.kind,
    roles: topology.roles,
    edges: topology.edges,
    answerRoles: topology.answerRoles,
    templates: matchTemplates(topology.roles, SEED_TEMPLATES),
    lineage,
    generation,
  };
}

/** Build the seed population: one genome per topology kind (+ prompt variants). */
export function seedPopulation(rng: () => number = seededRandom(Date.now() >>> 0)): WorkflowGenome[] {
  const seeds = [
    buildChainTopology(),
    buildStarTopology(),
    buildDebateTopology(),
    buildHierarchicalTopology(),
  ];
  const genomes = seeds.map((t) => genomeFromTopology(t));
  // Add prompt-varied clones of the best-structured seeds for genetic diversity.
  for (const base of seeds.slice(0, 2)) {
    const variant = genomeFromTopology(base);
    const temperature = Math.round(rng() * 100) / 100;
    genomes.push({
      ...variant,
      id: newId('wf'),
      roles: base.roles.map((r) => ({ ...r, temperature })),
    });
  }
  return genomes;
}

/** Ensure every role in the topology has a matching template. */
export function matchTemplates(roles: readonly RoleSpec[], templates: readonly PromptTemplate[]): PromptTemplate[] {
  const byRole = new Map(templates.map((t) => [t.role, t]));
  return roles.map((r) => {
    const found = byRole.get(r.name);
    if (found) return found;
    return {
      id: newId('tpl'),
      role: r.name,
      template: `Task: {task}\nConversation:\n{history}\nAs {role}, do your part well.`,
      source: 'seed' as const,
    };
  });
}

export function genomeSignature(genome: WorkflowGenome): string {
  const edges = [...genome.edges].map((e) => `${e.from}>${e.to}`).sort().join(',');
  const roles = genome.roles.map((r) => `${r.name}@${r.temperature ?? '-'}`).sort().join(',');
  const tpl = genome.templates.map((t) => `${t.role}:${t.template.length}`).sort().join(',');
  return `${genome.topology}|${roles}|${edges}|${tpl}|g${genome.generation}`;
}

export function edgeCount(genome: WorkflowGenome): TopologyEdges {
  return genome.edges;
}

export function genomeDepth(genome: WorkflowGenome): number {
  const adj = new Map<string, string[]>();
  for (const e of genome.edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
  const answers = new Set(genome.answerRoles);
  const memo = new Map<string, number>();
  const depth = (node: string, visiting: Set<string>): number => {
    if (answers.has(node)) return 0;
    if (memo.has(node)) return memo.get(node)!;
    if (visiting.has(node)) return 0;
    visiting.add(node);
    let best = 0;
    for (const nxt of adj.get(node) ?? []) best = Math.max(best, depth(nxt, visiting) + 1);
    visiting.delete(node);
    memo.set(node, best);
    return best;
  };
  return Math.max(...genome.roles.map((r) => depth(r.name, new Set())), 0);
}
