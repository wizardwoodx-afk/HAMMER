/**
 * Stage prompt templates for the agent harness: one template per canonical
 * workflow stage (perceive → retrieve → plan → act → observe → reflect).
 * Templates are data (patchable by L4 evolution like any harness field),
 * slot-validated at render time, and versioned with the harness — a patch to
 * a single stage never forces a rewrite of the whole system prompt
 * (DGM arXiv:2505.22954: harness components evolve independently).
 */
import { z } from 'zod';

export const STAGE_TEMPLATE_KINDS = ['perceive', 'retrieve', 'plan', 'act', 'observe', 'reflect'] as const;
export type StageTemplateKind = (typeof STAGE_TEMPLATE_KINDS)[number];

export const StageTemplateSchema = z.object({
  kind: z.enum(STAGE_TEMPLATE_KINDS),
  /** Template body; {slots} are substituted at render time. */
  template: z.string().min(1).max(20_000),
  /** Slot names the template expects (validated at render). */
  slots: z.array(z.string()).max(32).default([]),
});
export type StageTemplate = z.infer<typeof StageTemplateSchema>;

export const StageTemplatePackSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  templates: z.array(StageTemplateSchema).refine(
    (ts) => STAGE_TEMPLATE_KINDS.every((k) => ts.some((t) => t.kind === k)),
    { message: 'template pack must cover every canonical stage exactly' },
  ),
});
export type StageTemplatePack = z.infer<typeof StageTemplatePackSchema>;

/** Slots each stage may reference (render-time whitelist — fail-closed). */
export const ALLOWED_SLOTS: Record<StageTemplateKind, readonly string[]> = {
  perceive: ['taskInput', 'taskType', 'guidance'],
  retrieve: ['skillNames', 'guidance'],
  plan: ['guidance', 'tools', 'maxTurns'],
  act: ['tools', 'observation'],
  observe: ['observation', 'toolName', 'ok'],
  reflect: ['outcome', 'lessons', 'episodeId'],
};

/** The built-in pack: mirrors the default harness loop (root lineage). */
export function defaultTemplatePack(): StageTemplatePack {
  return {
    id: 'rsirals-default-templates',
    version: 1,
    templates: [
      {
        kind: 'perceive',
        template: 'Perceive the task. Restate the goal in one sentence.\nTask ({taskType}): {taskInput}\n{guidance}',
        slots: ['taskType', 'taskInput', 'guidance'],
      },
      {
        kind: 'retrieve',
        template: 'Apply the retrieved skills before planning: {skillNames}.\n{guidance}',
        slots: ['skillNames', 'guidance'],
      },
      {
        kind: 'plan',
        template: 'Plan at most {maxTurns} step(s). Use tools when they add information: {tools}.\n{guidance}',
        slots: ['maxTurns', 'tools', 'guidance'],
      },
      {
        kind: 'act',
        template: 'Execute one step. Prefer the allowlisted tool that directly produces the needed evidence: {tools}.',
        slots: ['tools'],
      },
      {
        kind: 'observe',
        template: 'Observation from {toolName} (ok={ok}): {observation}\nExtract only facts needed for the next step.',
        slots: ['toolName', 'ok', 'observation'],
      },
      {
        kind: 'reflect',
        template: 'Reflect on outcome={outcome} (episode {episodeId}). Lessons: {lessons}\nState what a future run should do differently.',
        slots: ['outcome', 'episodeId', 'lessons'],
      },
    ],
  };
}

export class TemplateRenderError extends Error {
  constructor(kind: StageTemplateKind, issues: string[]) {
    super(`template render failed for stage '${kind}': ${issues.join('; ')}`);
    this.name = 'TemplateRenderError';
  }
}

/**
 * Render one stage template. Unknown slots are an error (a harness patch that
 * references an undefined slot must be rejected at apply-time, not silently
 * rendered as a literal brace expression).
 */
export function renderStage(
  pack: StageTemplatePack,
  kind: StageTemplateKind,
  slots: Record<string, string | number | boolean>,
): string {
  const tpl = pack.templates.find((t) => t.kind === kind);
  if (!tpl) throw new TemplateRenderError(kind, ['stage has no template']);
  const issues: string[] = [];
  for (const slot of tpl.slots) {
    if (!(slot in slots)) issues.push(`missing slot '{${slot}}'`);
    if (!ALLOWED_SLOTS[kind].includes(slot)) issues.push(`slot '{${slot}}' is not allowed for stage '${kind}'`);
  }
  // Supplied slots outside the stage whitelist are an error too (fail-closed).
  for (const slot of Object.keys(slots)) {
    if (!ALLOWED_SLOTS[kind].includes(slot)) {
      issues.push(`supplied slot '${slot}' is not allowed for stage '${kind}'`);
    }
  }
  if (issues.length > 0) throw new TemplateRenderError(kind, issues);
  let out = tpl.template;
  for (const [k, v] of Object.entries(slots)) {
    out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
}

/** Validate a pack (schema + per-stage slot whitelist). */
export function validateTemplatePack(raw: unknown): StageTemplatePack {
  const parsed = StageTemplatePackSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid template pack: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  for (const t of parsed.data.templates) {
    for (const slot of t.slots) {
      if (!ALLOWED_SLOTS[t.kind].includes(slot)) {
        throw new Error(`invalid template pack: slot '${slot}' is not allowed for stage '${t.kind}'`);
      }
    }
  }
  return parsed.data;
}

/** Bump a pack version with a single-stage patch (L4 patch-applier shape). */
export function patchStage(
  pack: StageTemplatePack,
  kind: StageTemplateKind,
  next: Partial<Pick<StageTemplate, 'template' | 'slots'>>,
): StageTemplatePack {
  const templates = pack.templates.map((t) => {
    if (t.kind !== kind) return t;
    const merged = { ...t, ...next, kind };
    return StageTemplateSchema.parse(merged);
  });
  return validateTemplatePack({ ...pack, version: pack.version + 1, templates });
}

/** Unified diff helper input: per-stage old/new bodies (feeds diffHarnesses). */
export function stageTemplatesToFiles(pack: StageTemplatePack): Record<string, string> {
  const files: Record<string, string> = {
    'templates/pack.json': JSON.stringify({ id: pack.id, version: pack.version }, null, 2),
  };
  for (const t of pack.templates) {
    files[`templates/${t.kind}.txt`] = t.template;
  }
  return files;
}

/** Round-trip: files (as produced by stageTemplatesToFiles) → pack. */
export function filesToStageTemplates(files: Record<string, string>): StageTemplatePack {
  const meta = JSON.parse(files['templates/pack.json'] ?? '{}') as { id?: string; version?: number };
  const templates: StageTemplate[] = [];
  for (const kind of STAGE_TEMPLATE_KINDS) {
    const body = files[`templates/${kind}.txt`];
    if (body === undefined) continue;
    const tpl = { kind, template: body, slots: inferSlots(body) };
    templates.push(StageTemplateSchema.parse(tpl));
  }
  return validateTemplatePack({
    id: meta.id ?? 'rsirals-templates',
    version: meta.version ?? 1,
    templates,
  });
}

/** Infer declared slots from a template body ({name} occurrences). */
export function inferSlots(template: string): string[] {
  const slots = new Set<string>();
  for (const m of template.matchAll(/\{([a-z][a-zA-Z0-9]*)\}/g)) slots.add(m[1]!);
  return [...slots];
}
