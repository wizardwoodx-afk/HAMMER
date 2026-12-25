// SKILL-KD skill extraction (arXiv:2607.28048): mine reusable skill
// candidates from winning trajectories via action-pattern mining and
// contrastive rationale generation against negatives.

import { newId } from '../base.js';
import type { Trajectory } from '../base.js';
import type { SkillCandidate } from '../types.js';
import { divergenceRationale } from '../curation/contrastive.js';

export interface ExtractOptions {
  readonly minTrajectoryQuality?: number; // default 0.6
  readonly maxCandidates?: number; // default 32
  readonly maxInstructionChars?: number;
}

/** Extract the recurring "how" of a winning trajectory as an instruction. */
export function extractSkillInstruction(t: Trajectory): string | undefined {
  const thoughts = t.steps.map((s) => s.thought?.trim()).filter((x): x is string => !!x && x.length > 10);
  const actions = t.steps.map((s) => s.action.trim()).filter((a) => a.length > 0);
  if (actions.length === 0) return undefined;
  const firstThought = thoughts[0];
  const actionVerbs = [...new Set(actions.map((a) => a.split(/\s+/)[0]?.toLowerCase()).filter(Boolean))];
  const how = firstThought ?? `apply steps: ${actions.slice(0, 3).join(' → ')}`;
  return `When facing tasks of this type: ${how} (key operations: ${actionVerbs.slice(0, 4).join(', ')}).`
    .slice(0, 400);
}

/** Domain label: explicit metadata.domain else derived from action keywords. */
export function inferDomain(t: Trajectory): string {
  const domain = t.metadata?.domain;
  if (typeof domain === 'string' && domain.length > 0) return domain;
  const text = TrajectoryText(t);
  const domainHints: ReadonlyArray<[string, string]> = [
    ['code|function|compile|test', 'coding'],
    ['search|fetch|http|web', 'research'],
    ['data|csv|json|table', 'data-analysis'],
    ['write|draft|summar|report', 'writing'],
    ['plan|schedule|organize', 'planning'],
  ];
  for (const [pattern, label] of domainHints) {
    if (new RegExp(pattern).test(text)) return label;
  }
  return 'general';
}

function TrajectoryText(t: Trajectory): string {
  return t.steps.map((s) => `${s.action} ${s.thought ?? ''} ${s.observation ?? ''}`).join(' ').toLowerCase();
}

/** Mine skill candidates from winning trajectories. */
export function extractSkillCandidates(
  winners: readonly Trajectory[],
  negativesByTask: ReadonlyMap<string, readonly Trajectory[]> = new Map(),
  options: ExtractOptions = {},
): SkillCandidate[] {
  const minQuality = options.minTrajectoryQuality ?? 0.6;
  const maxCandidates = options.maxCandidates ?? 32;
  const candidates: SkillCandidate[] = [];

  for (const t of winners) {
    const q = t.outcome.qualityScore ?? t.outcome.score;
    if (q < minQuality) continue;
    const instruction = extractSkillInstruction(t);
    if (!instruction) continue;
    const domain = inferDomain(t);
    const negatives = negativesByTask.get(t.taskId) ?? [];
    const hardestNegative = negatives
      .slice()
      .sort((a, b) => (a.outcome.qualityScore ?? a.outcome.score) - (b.outcome.qualityScore ?? b.outcome.score))[0];
    const rationale = hardestNegative
      ? divergenceRationale(t, hardestNegative)
      : 'no negative counterpart for this task; skill retained for coverage';
    const positiveExample = t.steps.map((s) => s.action).join(' → ').slice(0, 400);
    candidates.push({
      id: newId('skc'),
      name: `skill-${domain}-${t.steps.length}step`,
      instruction,
      domain,
      clusterSize: 1,
      evidence: {
        trajectoryIds: [t.id],
        positiveExample,
        negativeCounterExample: hardestNegative
          ? hardestNegative.steps.map((s) => s.action).join(' → ').slice(0, 400)
          : undefined,
        contrastiveRationale: rationale,
        meanQuality: q,
      },
    });
    if (candidates.length >= maxCandidates) break;
  }
  return candidates;
}
