// Genome serialization: export/import workflows as portable JSON prompt
// configs (for L4 harness evolution and external evaluation harnesses).

import { ValidationError } from '../errors.js';
import type { WorkflowGenome, TeamTopology } from '../types.js';
import { validateTopology } from '../teams/topology.js';
import { genomeSignature, matchTemplates, SEED_TEMPLATES } from './genome.js';
import { sha256Hex } from '../util.js';

export interface WorkflowConfigFile {
  readonly format: 'rsirals-workflow';
  readonly version: 1;
  readonly workflowId: string;
  readonly topology: WorkflowGenome['topology'];
  readonly generation: number;
  readonly roles: WorkflowGenome['roles'];
  readonly edges: WorkflowGenome['edges'];
  readonly answerRoles: WorkflowGenome['answerRoles'];
  readonly templates: WorkflowGenome['templates'];
  readonly checksum: string;
}

/** Serialize a genome to a portable config object. */
export function toWorkflowConfig(genome: WorkflowGenome): WorkflowConfigFile {
  const payload = JSON.stringify({
    topology: genome.topology,
    generation: genome.generation,
    roles: genome.roles,
    edges: genome.edges,
    answerRoles: genome.answerRoles,
    templates: genome.templates,
  });
  return {
    format: 'rsirals-workflow',
    version: 1,
    workflowId: genome.id,
    topology: genome.topology,
    generation: genome.generation,
    roles: genome.roles,
    edges: genome.edges,
    answerRoles: genome.answerRoles,
    templates: genome.templates,
    checksum: sha256Hex(payload),
  };
}

/** Deserialize and validate a config back into a genome. */
export function fromWorkflowConfig(config: WorkflowConfigFile, generationOverride?: number): WorkflowGenome {
  if (config.format !== 'rsirals-workflow' || config.version !== 1) {
    throw new ValidationError('unsupported workflow config format', { got: config.format });
  }
  const payload = JSON.stringify({
    topology: config.topology,
    generation: config.generation,
    roles: config.roles,
    edges: config.edges,
    answerRoles: config.answerRoles,
    templates: config.templates,
  });
  if (sha256Hex(payload) !== config.checksum) {
    throw new ValidationError('workflow config checksum mismatch');
  }
  const topology: TeamTopology = {
    kind: config.topology,
    roles: config.roles,
    edges: config.edges,
    answerRoles: config.answerRoles,
    templates: config.templates,
  };
  const problems = validateTopology(topology);
  if (problems.length > 0) throw new ValidationError('invalid workflow config topology', { problems });
  return {
    id: config.workflowId,
    topology: config.topology,
    roles: config.roles,
    edges: config.edges,
    answerRoles: config.answerRoles,
    templates: matchTemplates(config.roles, [...config.templates, ...SEED_TEMPLATES]),
    lineage: [config.workflowId],
    generation: generationOverride ?? config.generation,
  };
}

/** Render a human-readable prompt card for a genome (documentation/debug). */
export function workflowToPromptCard(genome: WorkflowGenome): string {
  const lines: string[] = [
    `# Workflow ${genome.id} (gen ${genome.generation}, ${genome.topology})`,
    `Answer roles: ${genome.answerRoles.join(', ')}`,
    '',
    '## Roles',
  ];
  for (const r of genome.roles) {
    lines.push(`### ${r.name}`);
    lines.push(r.systemPrompt);
    lines.push(`maxTokens=${r.maxOutputTokens} temperature=${r.temperature ?? 'default'}`);
    lines.push('');
  }
  lines.push('## Edges');
  for (const e of genome.edges) lines.push(`- ${e.from} → ${e.to}`);
  lines.push('');
  lines.push('## Templates');
  for (const t of genome.templates) {
    lines.push(`### ${t.role} (${t.id}, ${t.source ?? 'seed'})`);
    lines.push(t.template);
    lines.push('');
  }
  return lines.join('\n');
}

/** Structural equality check between two genomes (ignoring ids/lineage). */
export function genomesEquivalent(a: WorkflowGenome, b: WorkflowGenome): boolean {
  const norm = (g: WorkflowGenome) => ({
    topology: g.topology,
    roles: [...g.roles].sort((x, y) => x.name.localeCompare(y.name)),
    edges: [...g.edges].sort((x, y) => `${x.from}>${x.to}`.localeCompare(`${y.from}>${y.to}`)),
    answerRoles: [...g.answerRoles].sort(),
    templates: [...g.templates].sort((x, y) => x.role.localeCompare(y.role)).map((t) => ({ role: t.role, template: t.template })),
  });
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

export { genomeSignature };
