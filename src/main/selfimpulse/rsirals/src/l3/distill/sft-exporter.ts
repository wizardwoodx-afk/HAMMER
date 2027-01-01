// SFT exporter: curated winner trajectories → prompt→completion JSONL
// (distillation pipeline; MASS arXiv:2610.12176 Stage: behavior cloning).

import type { Trajectory } from '../base.js';
import type { SftExample } from '../types.js';
import { renderTemplate } from '../util.js';
import { SftExampleSchema } from '../schemas.js';

export interface SftRenderOptions {
  /** Prompt template with {task} slot; completion becomes the final answer + trace. */
  readonly promptTemplate?: string;
  readonly includeTrace?: boolean; // embed reasoning steps into the completion
  readonly system?: string;
  readonly maxCompletionChars?: number;
}

export const DEFAULT_PROMPT_TEMPLATE = 'Task: {task}\nSolve the task end-to-end.';

/** Render a winning trajectory as an SFT example. */
export function trajectoryToSftExample(
  taskDescription: string,
  t: Trajectory,
  options: SftRenderOptions = {},
): SftExample {
  const prompt = renderTemplate(options.promptTemplate ?? DEFAULT_PROMPT_TEMPLATE, { task: taskDescription });
  const finalStep = t.steps.at(-1);
  const completionBody = options.includeTrace
    ? formatTrace(t) + '\n\nFinal answer: ' + (finalStep?.observation ?? finalStep?.action ?? '')
    : finalStep?.observation ?? finalStep?.action ?? '';
  const completion = truncateCompletion(completionBody, options.maxCompletionChars ?? 8000);
  return {
    prompt,
    completion,
    system: options.system,
    metadata: {
      trajectoryId: t.id,
      taskId: t.taskId,
      qualityScore: t.outcome.qualityScore ?? t.outcome.score,
      tokens: t.tokensSpent,
      steps: t.steps.length,
    },
  };
}

function formatTrace(t: Trajectory): string {
  return t.steps
    .map((s) => `Step ${s.index + 1} [${s.role}] thought: ${s.thought ?? '-'} → action: ${s.action}${s.observation ? ` → obs: ${s.observation}` : ''}`)
    .join('\n');
}

function truncateCompletion(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…';
}

/** Build the full SFT export from curated winners. */
export function buildSftExport(
  winners: readonly Trajectory[],
  taskDescriptions: ReadonlyMap<string, string>,
  options: SftRenderOptions = {},
): SftExample[] {
  const examples: SftExample[] = [];
  for (const t of winners) {
    const description = taskDescriptions.get(t.taskId) ?? t.taskId;
    const ex = trajectoryToSftExample(description, t, options);
    examples.push(ex);
  }
  // Validate boundary data before export (Zod, per conventions).
  return examples.map((e) => SftExampleSchema.parse(e));
}

/** Deduplicate identical prompts keeping the highest-quality completion. */
export function dedupeSftExamples(examples: readonly SftExample[]): SftExample[] {
  const byPrompt = new Map<string, SftExample>();
  for (const e of examples) {
    const existing = byPrompt.get(e.prompt);
    const q = (v?: string | number | boolean) => typeof v === 'number' ? v : 0;
    if (!existing || q(e.metadata.qualityScore) > q(existing.metadata.qualityScore)) {
      byPrompt.set(e.prompt, e);
    }
  }
  return [...byPrompt.values()];
}
