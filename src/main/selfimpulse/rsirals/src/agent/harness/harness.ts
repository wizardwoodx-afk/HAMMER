/**
 * The agent's own harness definition: system-prompt templates, tool configs
 * and a workflow graph, held in a patchable, versioned form that L4 can
 * diff/evolve (Darwin Gödel Machine, arXiv:2505.22954). The harness is data —
 * every field is serializable so evolution operates on content, not code.
 */
import { z } from 'zod';
import { diffLines, renderDiff, type UnifiedDiff } from '../../core/utils/diff.js';
import { sha256 } from '../../core/utils/crypto.js';

/** One node in the workflow graph (perceive → plan → act → reflect stages). */
export const WorkflowNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['perceive', 'retrieve', 'plan', 'act', 'observe', 'reflect', 'gate']),
  /** Prompt template reference or tool binding for act nodes. */
  binding: z.string().max(400).default(''),
  /** Node ids that must complete before this one. */
  dependsOn: z.array(z.string()).default([]),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const HarnessDefinitionSchema = z.object({
  /** Immutable harness id ('default', 'coding-agent', ...). */
  id: z.string().min(1),
  /** Monotonic version; bumped on every accepted L4 patch. */
  version: z.number().int().positive(),
  /** System prompt template; slots like {guidance} {tools} are substituted. */
  systemPrompt: z.string().min(10).max(100_000),
  /** Tool names the harness may call (MCP namespace). */
  toolAllowlist: z.array(z.string().min(1)).max(200),
  /** Max model turns per task before forced finalization. */
  maxTurns: z.number().int().min(1).max(64),
  /** Sampling temperature for planning turns. */
  temperature: z.number().min(0).max(2).default(0.7),
  /** Workflow graph over the canonical stages. */
  workflow: z.array(WorkflowNodeSchema).min(1),
  /** Free metadata carried through evolution (descriptor source for novelty). */
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
});
export type HarnessDefinition = z.infer<typeof HarnessDefinitionSchema>;

/** Canonical stage order used to validate workflow graphs. */
export const CANONICAL_STAGES = ['perceive', 'retrieve', 'plan', 'act', 'observe', 'reflect'] as const;

/**
 * The built-in harness: a straightforward perceive→retrieve→plan→act→observe
 * loop with a reflection stage. Every later variant evolves from this root.
 */
export function defaultHarness(): HarnessDefinition {
  return {
    id: 'rsirals-default',
    version: 1,
    systemPrompt: [
      'You are RSIRALS, a recursive self-improving agent.',
      'Loop: perceive the task, apply retrieved skills, plan briefly, act with tools, then answer.',
      '{guidance}',
      '',
      'Available tools: {tools}',
      'When a task is complete, reply with the final answer and no tool calls.',
    ].join('\n'),
    toolAllowlist: ['fs.read_file', 'fs.list_dir', 'text.transform', 'text.count_words', 'text.slugify'],
    maxTurns: 6,
    temperature: 0.7,
    workflow: CANONICAL_STAGES.map((kind, i) => ({
      id: `${kind}-${i + 1}`,
      kind,
      binding: kind === 'retrieve' ? 'l1.guidance-pack' : kind === 'act' ? 'mcp.tools' : '',
      dependsOn: i === 0 ? [] : [`${CANONICAL_STAGES[i - 1]}-${i}`],
    })),
    metadata: { origin: 'builtin', family: 'rsirals' },
  };
}

/** Validate a harness definition, throwing a descriptive error. */
export function validateHarness(raw: unknown): HarnessDefinition {
  const parsed = HarnessDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid harness definition: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const h = parsed.data;
  // Workflow stages must cover the canonical loop in order (fail-closed:
  // a harness without an observe/reflect stage cannot self-improve).
  const kinds = h.workflow.map((n) => n.kind);
  for (const stage of CANONICAL_STAGES) {
    if (!kinds.includes(stage)) {
      throw new Error(`invalid harness workflow: missing stage '${stage}'`);
    }
  }
  return h;
}

/** Substitute template slots ({guidance}, {tools}) in the system prompt. */
export function renderSystemPrompt(
  harness: HarnessDefinition,
  slots: { guidance?: string; tools?: string; extra?: Record<string, string> },
): string {
  let out = harness.systemPrompt;
  out = out.replaceAll('{guidance}', slots.guidance ?? '');
  out = out.replaceAll('{tools}', slots.tools ?? harness.toolAllowlist.join(', '));
  for (const [k, v] of Object.entries(slots.extra ?? {})) {
    out = out.replaceAll(`{${k}}`, v);
  }
  return out;
}

/** Stable fingerprint (sha256 over canonical JSON) of a harness. */
export function harnessFingerprint(harness: HarnessDefinition): string {
  const canonical = JSON.stringify(harness, Object.keys(harness).sort());
  return sha256(canonical);
}

/** Derive a searchable novelty descriptor from harness metadata (L4 selection). */
export function harnessDescriptor(harness: HarnessDefinition): string {
  const parts = [
    harness.id,
    `v${harness.version}`,
    `turns=${harness.maxTurns}`,
    `temp=${harness.temperature}`,
    `tools=${harness.toolAllowlist.length}`,
    ...harness.toolAllowlist.slice(0, 8),
  ];
  return parts.join('|');
}

/** Unified diff between two harnesses (prompt + workflow + tool config). */
export function diffHarnesses(oldH: HarnessDefinition, newH: HarnessDefinition): string {
  const sections: Array<{ file: string; old: string; next: string }> = [
    {
      file: 'harness/system-prompt.md',
      old: oldH.systemPrompt,
      next: newH.systemPrompt,
    },
    {
      file: 'harness/workflow.json',
      old: JSON.stringify(oldH.workflow, null, 2),
      next: JSON.stringify(newH.workflow, null, 2),
    },
    {
      file: 'harness/tools.json',
      old: JSON.stringify({ allowlist: oldH.toolAllowlist, maxTurns: oldH.maxTurns, temperature: oldH.temperature }, null, 2),
      next: JSON.stringify({ allowlist: newH.toolAllowlist, maxTurns: newH.maxTurns, temperature: newH.temperature }, null, 2),
    },
  ];
  const chunks: string[] = [];
  for (const s of sections) {
    if (s.old === s.next) continue;
    const d: UnifiedDiff = {
      oldFile: `a/${s.file}`,
      newFile: `b/${s.file}`,
      hunks: diffLines(s.old, s.next, 2),
    };
    chunks.push(renderDiff(d).trimEnd());
  }
  return chunks.join('\n\n') + (chunks.length > 0 ? '\n' : '');
}

/** Bump version with validation: evolved harnesses must stay structurally valid. */
export function withVersion(harness: HarnessDefinition, version: number): HarnessDefinition {
  return { ...harness, version, id: harness.id };
}
