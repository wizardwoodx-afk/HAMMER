// EDGE-style experience distillation (EMNLP 2026): convert retrieved winning
// experience into guidance packs — reusable principles + pitfalls that steer
// exploration without copying trajectories verbatim.

import { newId, estimateTokens } from '../base.js';
import type { Trajectory, Task } from '../base.js';
import type { GuidancePack } from '../types.js';
import { wordShingles } from '../util.js';

export interface GuidanceOptions {
  readonly maxPrinciples?: number; // default 5
  readonly maxPitfalls?: number; // default 3
  readonly maxPackTokens?: number; // default 800
  readonly minExperiencesPerPack?: number; // default 1
}

const PRINCIPLE_PREFIX = 'Principle';
const PITFALL_PREFIX = 'Avoid';

/** Distill one winning trajectory into principle/pitfall statements. */
export function trajectoryToGuidance(t: Trajectory, task: Task | undefined): { principles: string[]; pitfalls: string[]; sketch: string } {
  const principles: string[] = [];
  const pitfalls: string[] = [];
  for (const step of t.steps) {
    const thought = step.thought?.trim();
    if (thought && thought.length > 15) principles.push(`${PRINCIPLE_PREFIX}: ${sentence(thought)}`);
    const obs = step.observation?.trim().toLowerCase();
    if (obs && (obs.startsWith('error') || obs.startsWith('fail') || obs.includes('exception'))) {
      pitfalls.push(`${PITFALL_PREFIX} ${sentence(step.action)} (observed: ${sentence(step.observation!)})`);
    }
  }
  const sketch = t.steps
    .slice(0, 4)
    .map((s) => s.action)
    .join(' → ');
  return {
    principles: principles.slice(0, 5),
    pitfalls: pitfalls.slice(0, 3),
    sketch,
  };
}

function sentence(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim().replace(/[.,;]+$/, '');
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** Build guidance packs: cluster experiences by task domain/taskId, distill
 * merged principle sets (dedup by shingle overlap), cap pack tokens. */
export function buildGuidancePacks(
  trajectories: readonly Trajectory[],
  tasks: readonly Task[],
  options: GuidanceOptions = {},
): GuidancePack[] {
  const maxPrinciples = options.maxPrinciples ?? 5;
  const maxPackTokens = options.maxPackTokens ?? 800;
  const taskMap = new Map(tasks.map((t) => [t.id, t]));

  // Group by domain (or taskId when domain missing) — packs generalize within a domain.
  const groups = new Map<string, Trajectory[]>();
  for (const t of trajectories) {
    const key = taskMap.get(t.taskId)?.domain ?? t.taskId;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }

  const packs: GuidancePack[] = [];
  for (const [domain, trajs] of groups) {
    const mergedPrinciples: string[] = [];
    const mergedPitfalls: string[] = [];
    const seenShingles = new Set<string>();
    const sourceIds: string[] = [];
    let sketch = '';

    for (const t of trajs) {
      sourceIds.push(t.id);
      const g = trajectoryToGuidance(t, taskMap.get(t.taskId));
      for (const p of [...g.principles, ...g.pitfalls]) {
        const sh = wordShingles(p, 4);
        if (sh.some((x) => seenShingles.has(x))) continue; // near-duplicate guidance
        sh.forEach((x) => seenShingles.add(x));
        if (p.startsWith(PRINCIPLE_PREFIX)) mergedPrinciples.push(p);
        else mergedPitfalls.push(p);
      }
      sketch = sketch || g.sketch;
    }

    const packId = newId('gp');
    const trimmed = capPack(mergedPrinciples, mergedPitfalls, sketch, maxPrinciples, maxPackTokens);
    packs.push({
      id: packId,
      taskId: trajs[0].taskId,
      domain,
      principles: trimmed.principles,
      pitfalls: trimmed.pitfalls,
      exemplarSketch: trimmed.sketch,
      sourceTrajectoryIds: sourceIds,
      tokens: estimateTokens(trimmed.principles.join(' ') + trimmed.pitfalls.join(' ') + trimmed.sketch),
    });
  }
  return packs;
}

function capPack(
  principles: readonly string[],
  pitfalls: readonly string[],
  sketch: string,
  maxPrinciples: number,
  maxTokens: number,
): { principles: string[]; pitfalls: string[]; sketch: string } {
  const keepP = principles.slice(0, maxPrinciples);
  const keepN = pitfalls.slice(0, 3);
  const budget = maxTokens * 4; // tokens→chars
  let used = (keepP.join(' ') + keepN.join(' ') + sketch).length;
  const dropOverflow = (arr: string[]) => {
    const out = [...arr];
    while (out.length > 1 && used > budget) {
      const removed = out.pop()!;
      used -= removed.length;
    }
    return out;
  };
  return { principles: dropOverflow(keepP), pitfalls: dropOverflow(keepN), sketch: sketch.slice(0, 400) };
}

/** Render a guidance pack as an exploration prefix injected into a role prompt. */
export function guidancePackToPromptPrefix(pack: GuidancePack): string {
  const lines = [
    ...(pack.principles.length > 0 ? ['Guidance from prior successful experience:', ...pack.principles] : []),
    ...(pack.pitfalls.length > 0 ? ['Known pitfalls:', ...pack.pitfalls] : []),
    ...(pack.exemplarSketch ? [`Successful approach sketch: ${pack.exemplarSketch}`] : []),
  ];
  return lines.join('\n');
}
