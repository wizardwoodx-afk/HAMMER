/**
 * Skill usage analytics beyond the per-skill counters in `usage.ts`: library
 * level insights — effectiveness per task type, co-retrieval patterns,
 * neglected skills, trigger conflicts (two skills claiming the same situation)
 * and actionable recommendations consumed by the meta-skill manager and CLI.
 */
import type { SkillEntry } from '../schemas/skill.js';
import { clamp, tokenize } from '../utils.js';

export interface SkillInsight {
  skillId: string;
  name: string;
  taskType?: string;
  retrievals: number;
  applications: number;
  /** applications / retrievals (how often retrieved guidance is actually used). */
  applyRate: number;
  decayedSuccessRate: number;
  /** Value = decayedSuccessRate × applyRate × log(1+applications). */
  value: number;
}

/** Insights sorted by descending value. */
export function skillInsights(entries: SkillEntry[]): SkillInsight[] {
  return entries
    .map((e) => {
      const retrievals = e.usage.retrievals;
      const applications = e.usage.applications;
      const applyRate = retrievals === 0 ? 0 : clamp(applications / retrievals, 0, 1);
      const value =
        e.usage.decayedSuccessRate * applyRate * Math.log(1 + applications);
      return {
        skillId: e.id,
        name: e.metadata.name,
        taskType: e.metadata.taskType,
        retrievals,
        applications,
        applyRate: Number(applyRate.toFixed(3)),
        decayedSuccessRate: e.usage.decayedSuccessRate,
        value: Number(value.toFixed(4)),
      };
    })
    .sort((a, b) => b.value - a.value);
}

export interface EffectivenessCell {
  taskType: string;
  skillId: string;
  successRate: number;
  applications: number;
}

/** Task-type × skill effectiveness matrix (only cells with applications). */
export function effectivenessMatrix(entries: SkillEntry[]): EffectivenessCell[] {
  const cells: EffectivenessCell[] = [];
  for (const e of entries) {
    if (e.usage.applications === 0) continue;
    cells.push({
      taskType: e.metadata.taskType ?? '*',
      skillId: e.id,
      successRate: Number((e.usage.successes / e.usage.applications).toFixed(3)),
      applications: e.usage.applications,
    });
  }
  return cells.sort((a, b) => b.successRate - a.successRate);
}

export interface CoRetrievalEdge {
  a: string;
  b: string;
  count: number;
}

/**
 * Co-retrieval pattern finder over retrieval batches: which skills get pulled
 * together? Frequent pairs suggest either natural composition or redundancy.
 */
export function coRetrievalPatterns(batches: string[][], minCount = 2): CoRetrievalEdge[] {
  const counts = new Map<string, number>();
  for (const batch of batches) {
    const unique = [...new Set(batch)];
    for (let i = 0; i < unique.length; i++) {
      for (let j = i + 1; j < unique.length; j++) {
        const key = [unique[i], unique[j]].sort().join('~');
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => {
      const [a, b] = key.split('~');
      return { a, b, count };
    })
    .filter((e) => e.count >= minCount)
    .sort((x, y) => y.count - x.count);
}

export interface TriggerConflict {
  a: string;
  b: string;
  /** Token overlap of the two trigger texts in [0,1]. */
  overlap: number;
  aName: string;
  bName: string;
  /** Severity guess: same task type + high overlap + divergent success rates. */
  severity: 'low' | 'high';
}

/**
 * Trigger conflict detector: two active skills whose triggers share ≥
 * `threshold` token overlap — the retriever cannot decide reliably which to
 * apply, so one should absorb or deprecate the other.
 */
export function triggerConflicts(entries: SkillEntry[], threshold = 0.5): TriggerConflict[] {
  const active = entries.filter((e) => e.status === 'active' || e.status === 'draft');
  const conflicts: TriggerConflict[] = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if ((a.metadata.taskType ?? '*') !== (b.metadata.taskType ?? '*')) continue;
      const ta = new Set(tokenize(a.metadata.trigger));
      const tb = new Set(tokenize(b.metadata.trigger));
      if (ta.size === 0 || tb.size === 0) continue;
      let inter = 0;
      for (const t of ta) if (tb.has(t)) inter++;
      const overlap = inter / Math.min(ta.size, tb.size);
      if (overlap >= threshold) {
        const rateA = a.usage.applications === 0 ? 0 : a.usage.successes / a.usage.applications;
        const rateB = b.usage.applications === 0 ? 0 : b.usage.successes / b.usage.applications;
        conflicts.push({
          a: a.id,
          b: b.id,
          overlap: Number(overlap.toFixed(3)),
          aName: a.metadata.name,
          bName: b.metadata.name,
          severity: Math.abs(rateA - rateB) > 0.4 ? 'high' : 'low',
        });
      }
    }
  }
  return conflicts.sort((x, y) => y.overlap - x.overlap);
}

export interface LibraryRecommendation {
  kind:
    | 'prune-neglected'
    | 'merge-conflict'
    | 'promote-star'
    | 'generate-for-gap'
    | 'recover-unused';
  targetSkillId?: string;
  detail: string;
  priority: number; // 0..1, higher = act sooner
}

/**
 * Actionable library recommendations (consumed by MetaSkillManager.reflect and
 * the periodic engine job).
 */
export function recommend(
  entries: SkillEntry[],
  options: { retrievalEpoch?: number; taskTypesSeen?: string[] } = {},
): LibraryRecommendation[] {
  const recs: LibraryRecommendation[] = [];
  const insights = skillInsights(entries);
  const epoch = options.retrievalEpoch ?? 20;

  for (const i of insights) {
    if (i.applications === 0 && i.retrievals === 0 && epoch > 10) {
      recs.push({
        kind: 'prune-neglected',
        targetSkillId: i.skillId,
        detail: `'${i.name}' was never retrieved in ${epoch} epochs — candidate for deprecation`,
        priority: 0.5,
      });
    }
    if (i.applications >= 5 && i.decayedSuccessRate >= 0.9) {
      recs.push({
        kind: 'promote-star',
        targetSkillId: i.skillId,
        detail: `'${i.name}' is highly reliable (${i.decayedSuccessRate}) — promote to permanent status`,
        priority: 0.8,
      });
    }
  }
  for (const c of triggerConflicts(entries)) {
    recs.push({
      kind: 'merge-conflict',
      targetSkillId: c.severity === 'high' ? c.b : undefined,
      detail: `'${c.aName}' and '${c.bName}' triggers overlap ${c.overlap} — merge or deprecate the weaker`,
      priority: c.severity === 'high' ? 0.9 : 0.6,
    });
  }
  if (options.taskTypesSeen) {
    const covered = new Set(entries.filter((e) => e.metadata.taskType).map((e) => e.metadata.taskType!));
    for (const tt of options.taskTypesSeen) {
      if (!covered.has(tt)) {
        recs.push({
          kind: 'generate-for-gap',
          detail: `no skill covers task type '${tt}' — generation should target it`,
          priority: 0.7,
        });
      }
    }
  }
  return recs.sort((a, b) => b.priority - a.priority);
}
