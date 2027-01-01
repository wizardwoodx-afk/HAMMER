// DPO preference-pair exporter (contrastive pairs → chosen/rejected JSONL)
// for direct preference optimization over team trajectories.

import type { DpoPair, ContrastivePair } from '../types.js';
import { DpoPairSchema } from '../schemas.js';
import { TrajectoryCurator } from '../curation/trajectory-curator.js';
import { DEFAULT_PROMPT_TEMPLATE } from './sft-exporter.js';
import { renderTemplate } from '../util.js';
import type { Task } from '../base.js';

export interface DpoRenderOptions {
  readonly promptTemplate?: string;
  readonly includeNegativeTrace?: boolean;
}

/** Render one contrastive pair as a DPO training pair (chosen = positive
 * trajectory completion, rejected = negative trajectory completion). */
export function contrastivePairToDpo(
  pair: ContrastivePair,
  taskDescriptions: ReadonlyMap<string, string>,
  options: DpoRenderOptions = {},
): DpoPair {
  const taskDescription = taskDescriptions.get(pair.taskId) ?? pair.taskId;
  const prompt = renderTemplate(options.promptTemplate ?? DEFAULT_PROMPT_TEMPLATE, { task: taskDescription });
  const chosen = trajectoryCompletion(pair.positive, false);
  const rejected = trajectoryCompletion(pair.negative, options.includeNegativeTrace ?? true);
  return {
    prompt,
    chosen,
    rejected,
    margin: pair.margin,
    taskId: pair.taskId,
    metadata: {
      pairId: pair.id,
      rationale: pair.rationale,
      positiveQuality: pair.positive.outcome.qualityScore ?? pair.positive.outcome.score,
      negativeQuality: pair.negative.outcome.qualityScore ?? pair.negative.outcome.score,
    },
  };
}

function trajectoryCompletion(t: ContrastivePair['positive'], includeTrace: boolean): string {
  const finalStep = t.steps.at(-1);
  const body = includeTrace
    ? TrajectoryCurator.trajectoryToText(t)
    : finalStep?.observation ?? finalStep?.action ?? '';
  return body.slice(0, 8000);
}

/** Build the DPO export from curated contrastive pairs, Zod-validated. */
export function buildDpoExport(
  pairs: readonly ContrastivePair[],
  tasks: readonly Task[],
  options: DpoRenderOptions = {},
): DpoPair[] {
  const descriptions = new Map(tasks.map((t) => [t.id, t.description]));
  return pairs.map((p) => DpoPairSchema.parse(contrastivePairToDpo(p, descriptions, options)));
}

/** Keep only pairs whose margin clears the floor, sorted by margin desc. */
export function filterDpoByMargin(pairs: readonly DpoPair[], minMargin: number): DpoPair[] {
  return pairs.filter((p) => p.margin >= minMargin).sort((a, b) => b.margin - a.margin);
}
