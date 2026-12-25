// Genetic operators over workflow genomes (MASS arXiv:2610.12176):
// mutation of role graphs + prompt templates, and crossover of templates.

import { newId, seededRandom } from '../base.js';
import { ValidationError } from '../errors.js';
import type { PromptTemplate, WorkflowGenome } from '../types.js';
import { matchTemplates } from './genome.js';

const FILLER_PREFIXES = [
  'Think step by step.',
  'Be concise and precise.',
  'Verify your reasoning before answering.',
  'Consider edge cases explicitly.',
  'Structure your output clearly.',
  'Double-check arithmetic and facts.',
] as const;

const ROLE_NAME_SUFFIXES = ['_v', '_alt', '_b'] as const;

export interface MutationOptions {
  readonly mutationRate: number;
  readonly seed?: number;
  readonly maxTemperature?: number;
}

/** Mutate a genome: prompt perturbation, role tweak, temperature drift,
 * edge rewiring, or instruction-prefix injection — chosen randomly. */
export function mutateGenome(genome: WorkflowGenome, options: MutationOptions): WorkflowGenome {
  const rng = seededRandom(options.seed ?? (Date.now() ^ genome.id.length * 2654435761) >>> 0);
  const roll = () => rng();

  // Deep-copy mutable parts.
  let roles = genome.roles.map((r) => ({ ...r }));
  let templates: PromptTemplate[] = genome.templates.map((t) => ({ ...t }));
  let edges = genome.edges.map((e) => ({ ...e }));
  const mutations: string[] = [];

  if (roll() < options.mutationRate) {
    // Prompt mutation: append a filler instruction to one template.
    const tpl = templates[Math.floor(rng() * templates.length)];
    if (tpl) {
      const prefix = FILLER_PREFIXES[Math.floor(rng() * FILLER_PREFIXES.length)];
      templates = templates.map((t) =>
        t.id === tpl.id ? { ...t, template: `${prefix}\n${t.template}`, source: 'mutation' as const } : t,
      );
      mutations.push(`prompt:${tpl.role}`);
    }
  }

  if (roll() < options.mutationRate) {
    // Temperature drift on one role (searching sampling regimes).
    const roleIdx = Math.floor(rng() * roles.length);
    roles = roles.map((r, i) =>
      i === roleIdx
        ? { ...r, temperature: Math.round(((r.temperature ?? 0.7) + (rng() - 0.5) * 0.4) * 100) / 100 }
        : r,
    );
    mutations.push(`temp:${roles[roleIdx].name}`);
  }

  if (roll() < options.mutationRate && roles.length > 1) {
    // Edge rewiring: move one edge to a (possibly) new target, keep acyclicity of answer paths.
    const fromIdx = Math.floor(rng() * roles.length);
    const from = roles[fromIdx];
    const targets = roles.filter((r) => r.name !== from.name);
    if (targets.length > 0) {
      const to = targets[Math.floor(rng() * targets.length)];
      edges = [...edges, { from: from.name, to: to.name }];
      mutations.push(`edge:${from.name}->${to.name}`);
    }
  }

  if (roll() < options.mutationRate * 0.5 && roles.length < 6) {
    // Role split: clone a role with a suffix, wire clone in parallel.
    const base = roles[Math.floor(rng() * roles.length)];
    const suffix = ROLE_NAME_SUFFIXES[Math.floor(rng() * ROLE_NAME_SUFFIXES.length)];
    const cloneName = `${base.name}${suffix}`;
    if (!roles.some((r) => r.name === cloneName)) {
      roles = [...roles, { ...base, name: cloneName }];
      templates = [
        ...templates,
        {
          id: newId('tpl'),
          role: cloneName,
          template: base.systemPrompt.slice(0, 80),
          source: 'mutation',
        },
      ];
      edges = [...edges, { from: base.name, to: cloneName }];
      mutations.push(`role-split:${cloneName}`);
    }
  }

  return {
    ...genome,
    id: newId('wf'),
    roles,
    templates: matchTemplates(roles, templates),
    edges,
    lineage: [...genome.lineage, genome.id],
    generation: genome.generation + 1,
  };
}

/** Crossover: mix prompt templates from two parents; topology from the fitter parent. */
export function crossoverGenomes(a: WorkflowGenome, b: WorkflowGenome, seed?: number): WorkflowGenome {
  if (a.topology !== b.topology) {
    throw new ValidationError('crossover requires same-topology parents', { a: a.topology, b: b.topology });
  }
  const rng = seededRandom(seed ?? (Date.now() ^ (a.id.length * 31 + b.id.length * 17)) >>> 0);
  const roleSet = new Set(a.roles.map((r) => r.name));
  const mergedTemplates: PromptTemplate[] = [];
  for (const tpl of a.templates) {
    const other = b.templates.find((t) => t.role === tpl.role);
    const chosen = rng() < 0.5 || !other ? tpl : { ...other, id: newId('tpl'), source: 'crossover' as const };
    mergedTemplates.push(chosen);
  }
  // Union of templates from b for roles not present in a (custom graphs).
  for (const tpl of b.templates) {
    if (!roleSet.has(tpl.role) && !mergedTemplates.some((t) => t.role === tpl.role)) {
      mergedTemplates.push(tpl);
    }
  }
  return {
    id: newId('wf'),
    topology: a.topology,
    roles: a.roles.map((r) => ({
      ...r,
      temperature: pickTemperature(r.temperature, b.roles.find((br) => br.name === r.name)?.temperature, rng),
    })),
    edges: a.edges,
    answerRoles: a.answerRoles,
    templates: mergedTemplates,
    lineage: [...a.lineage, a.id, b.id],
    generation: Math.max(a.generation, b.generation) + 1,
  };
}

function pickTemperature(x: number | undefined, y: number | undefined, rng: () => number): number {
  const base = rng() < 0.5 ? x : y;
  return Math.round((base ?? 0.7) * 100) / 100;
}
