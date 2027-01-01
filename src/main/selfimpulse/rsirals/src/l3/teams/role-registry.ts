// Role registry: validated library of agent role specifications (MASS role
// graphs). Provides canonical planner/executor/critic/synthesizer specs,
// custom role registration, and composition into role lists for topologies.

import type { RoleSpec } from '../types.js';
import { ValidationError } from '../errors.js';

export interface RoleTemplate {
  readonly name: string;
  readonly description: string;
  readonly spec: Omit<RoleSpec, 'name'>;
  readonly tags: readonly string[];
}

export const CANONICAL_ROLES: Readonly<Record<string, RoleTemplate>> = {
  planner: {
    name: 'planner',
    description: 'Decomposes the task into an ordered plan for executors.',
    spec: {
      systemPrompt: 'You are the planner. Decompose the task into concrete, ordered steps with acceptance criteria for each.',
      maxOutputTokens: 512,
      temperature: 0.3,
      canMessage: ['executor', 'critic'],
    },
    tags: ['core', 'planning'],
  },
  executor: {
    name: 'executor',
    description: 'Executes plan steps and produces drafts.',
    spec: {
      systemPrompt: 'You are the executor. Carry out the plan step by step and produce a complete draft answer.',
      maxOutputTokens: 1024,
      temperature: 0.7,
      canMessage: ['critic', 'synthesizer'],
    },
    tags: ['core', 'execution'],
  },
  critic: {
    name: 'critic',
    description: 'Reviews drafts and lists concrete fixes.',
    spec: {
      systemPrompt: 'You are the critic. Identify concrete flaws, missing requirements, and risks in drafts. Be specific.',
      maxOutputTokens: 512,
      temperature: 0.2,
      canMessage: ['executor', 'synthesizer'],
    },
    tags: ['core', 'verification'],
  },
  synthesizer: {
    name: 'synthesizer',
    description: 'Merges drafts and critiques into the final answer.',
    spec: {
      systemPrompt: 'You are the synthesizer. Merge the strongest parts of all drafts and critiques into one final answer.',
      maxOutputTokens: 1024,
      temperature: 0.4,
      canMessage: '*',
    },
    tags: ['core', 'aggregation'],
  },
  judge: {
    name: 'judge',
    description: 'Decides between competing answers (debate topologies).',
    spec: {
      systemPrompt: 'You are the judge. Weigh all arguments and select or compose the best final answer.',
      maxOutputTokens: 768,
      temperature: 0,
      canMessage: '*',
    },
    tags: ['debate', 'aggregation'],
  },
  debater: {
    name: 'debater',
    description: 'Argues a stance in debate topologies (instantiated per side).',
    spec: {
      systemPrompt: 'You are a debater. Argue your assigned position with evidence and rebut opposing points.',
      maxOutputTokens: 512,
      temperature: 0.8,
      canMessage: ['judge'],
    },
    tags: ['debate'],
  },
  manager: {
    name: 'manager',
    description: 'Hierarchical coordinator delegating to workers.',
    spec: {
      systemPrompt: 'You are the manager. Delegate subtasks to workers, integrate their reports, and deliver the final answer.',
      maxOutputTokens: 768,
      temperature: 0.4,
      canMessage: '*',
    },
    tags: ['hierarchical', 'coordination'],
  },
  researcher: {
    name: 'researcher',
    description: 'Gathers facts and evidence for a question.',
    spec: {
      systemPrompt: 'You are the researcher. Collect and verify the facts needed to answer the task; cite sources inline.',
      maxOutputTokens: 768,
      temperature: 0.5,
      canMessage: ['synthesizer', 'critic'],
    },
    tags: ['research'],
  },
};

export class RoleRegistry {
  private readonly templates = new Map<string, RoleTemplate>();

  constructor() {
    for (const [key, tpl] of Object.entries(CANONICAL_ROLES)) {
      this.templates.set(key, tpl);
    }
  }

  /** Register a custom role template; validates its spec. */
  register(template: RoleTemplate): void {
    validateRoleSpec({ name: template.name, ...template.spec });
    if (this.templates.has(template.name)) {
      throw new ValidationError(`role '${template.name}' already registered`);
    }
    this.templates.set(template.name, template);
  }

  has(name: string): boolean {
    return this.templates.has(name);
  }

  get(name: string): RoleTemplate | undefined {
    return this.templates.get(name);
  }

  names(): readonly string[] {
    return [...this.templates.keys()].sort();
  }

  searchByTag(tag: string): readonly RoleTemplate[] {
    return [...this.templates.values()].filter((t) => t.tags.includes(tag));
  }

  /** Instantiate a role spec bound to a concrete role name. */
  instantiate(templateName: string, asName?: string, overrides: Partial<RoleSpec> = {}): RoleSpec {
    const tpl = this.templates.get(templateName);
    if (!tpl) throw new ValidationError(`unknown role template '${templateName}'`);
    const base: RoleSpec = { name: asName ?? templateName, ...tpl.spec };
    return { ...base, ...overrides, name: asName ?? templateName };
  }

  /** Compose the canonical four-role team (planner/executor/critic/synthesizer). */
  coreTeam(): readonly RoleSpec[] {
    return ['planner', 'executor', 'critic', 'synthesizer'].map((n) => this.instantiate(n));
  }

  /** Compose a debate team: two debaters + judge. */
  debateTeam(stanceAName = 'debater_a', stanceBName = 'debater_b'): readonly RoleSpec[] {
    return [
      this.instantiate('debater', stanceAName, { systemPrompt: 'You are debater A. Argue the affirmative position.' }),
      this.instantiate('debater', stanceBName, { systemPrompt: 'You are debater B. Argue the negative position.' }),
      this.instantiate('judge'),
    ];
  }

  /** Compose a hierarchical team: manager + N executors + synthesizer. */
  hierarchicalTeam(workerCount = 2): readonly RoleSpec[] {
    const workers = Array.from({ length: workerCount }, (_, i) =>
      this.instantiate('executor', `worker_${i + 1}`));
    return [this.instantiate('manager'), ...workers, this.instantiate('synthesizer')];
  }
}

/** Validate a role spec (structure + budget sanity). */
export function validateRoleSpec(spec: RoleSpec): void {
  if (!spec.name || spec.name.trim().length === 0) {
    throw new ValidationError('role name must be non-empty');
  }
  if (!spec.systemPrompt || spec.systemPrompt.trim().length < 10) {
    throw new ValidationError(`role '${spec.name}' system prompt too short`);
  }
  if (!Number.isFinite(spec.maxOutputTokens) || spec.maxOutputTokens <= 0 || spec.maxOutputTokens > 100_000) {
    throw new ValidationError(`role '${spec.name}' maxOutputTokens out of range`);
  }
  if (spec.temperature !== undefined && (spec.temperature < 0 || spec.temperature > 2)) {
    throw new ValidationError(`role '${spec.name}' temperature out of range`);
  }
  if (spec.canMessage !== '*' && (!Array.isArray(spec.canMessage) || spec.canMessage.length === 0)) {
    throw new ValidationError(`role '${spec.name}' canMessage must be '*' or a non-empty list`);
  }
}

/** Resolve a canMessage list against known role names; drops unknown targets. */
export function resolveCanMessage(spec: RoleSpec, knownRoles: readonly string[]): readonly string[] {
  if (spec.canMessage === '*') return knownRoles.filter((r) => r !== spec.name);
  return spec.canMessage.filter((r) => knownRoles.includes(r) && r !== spec.name);
}
