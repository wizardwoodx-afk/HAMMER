// Skill metrics for SKILL-KD (arXiv:2607.28048 §6): post-deployment proxies —
// skill reuse rate across rollouts, per-domain coverage, and co-activation
// pairs (skills applied together). Feeds impact-rank usage lifts.

import type { LibrarySkill } from '../ports.js';
import type { Task } from '../base.js';

export interface SkillUsageEvent {
  readonly skillId: string;
  readonly taskId: string;
  readonly rolloutId: string;
  readonly helped?: boolean; // optional human/verifier judgment
}

export interface SkillUsageStats {
  readonly skillId: string;
  readonly uses: number;
  readonly tasksCovered: number;
  readonly helpRate: number; // fraction of judged uses that helped (0 if unjudged)
}

export interface SkillMetricsReport {
  readonly trackedSkills: number;
  readonly activeSkills: number; // used at least once
  readonly reuseRate: number; // uses / (skills * rollouts) normalized 0..1-ish
  readonly perSkill: readonly SkillUsageStats[];
  readonly coActivation: readonly { a: string; b: string; count: number }[];
}

export class SkillMetrics {
  private readonly events: SkillUsageEvent[] = [];

  record(event: SkillUsageEvent): void {
    this.events.push(event);
  }

  recordMany(events: readonly SkillUsageEvent[]): void {
    this.events.push(...events);
  }

  /** Compute usage stats over the recorded events. */
  report(skills: readonly LibrarySkill[]): SkillMetricsReport {
    const bySkill = new Map<string, SkillUsageEvent[]>();
    for (const e of this.events) {
      const list = bySkill.get(e.skillId) ?? [];
      list.push(e);
      bySkill.set(e.skillId, list);
    }

    const perSkill = skills.map((s) => {
      const uses = bySkill.get(s.id) ?? [];
      const judged = uses.filter((u) => u.helped !== undefined);
      return {
        skillId: s.id,
        uses: uses.length,
        tasksCovered: new Set(uses.map((u) => u.taskId)).size,
        helpRate: judged.length === 0 ? 0 : judged.filter((u) => u.helped).length / judged.length,
      };
    }).sort((a, b) => b.uses - a.uses);

    const rollouts = new Set(this.events.map((e) => e.rolloutId)).size;
    const totalUses = this.events.length;
    const activeSkills = perSkill.filter((s) => s.uses > 0).length;

    return {
      trackedSkills: skills.length,
      activeSkills,
      reuseRate: skills.length * Math.max(1, rollouts) > 0 ? totalUses / (skills.length * Math.max(1, rollouts)) : 0,
      perSkill,
      coActivation: coActivationPairs(this.events),
    };
  }

  /** Usage lifts keyed by skill id (impact-rank input; scaled to 0..1). */
  usageLifts(): Readonly<Record<string, number>> {
    const lifts: Record<string, number> = {};
    const bySkill = new Map<string, SkillUsageEvent[]>();
    for (const e of this.events) {
      const list = bySkill.get(e.skillId) ?? [];
      list.push(e);
      bySkill.set(e.skillId, list);
    }
    for (const [id, uses] of bySkill) {
      const judged = uses.filter((u) => u.helped !== undefined);
      const base = judged.length > 0
        ? judged.filter((u) => u.helped).length / judged.length
        : Math.min(1, uses.length / 10); // unjudged: usage frequency proxy
      lifts[id] = base;
    }
    return lifts;
  }

  eventCount(): number {
    return this.events.length;
  }
}

/** Co-activation: skills used together in the same rollout, count desc. */
function coActivationPairs(events: readonly SkillUsageEvent[]): { a: string; b: string; count: number }[] {
  const byRollout = new Map<string, Set<string>>();
  for (const e of events) {
    const set = byRollout.get(e.rolloutId) ?? new Set<string>();
    set.add(e.skillId);
    byRollout.set(e.rolloutId, set);
  }
  const counts = new Map<string, number>();
  for (const set of byRollout.values()) {
    const ids = [...set].sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}|${ids[j]}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ a: key.split('|')[0]!, b: key.split('|')[1]!, count }))
    .sort((x, y) => y.count - x.count)
    .slice(0, 50);
}

/** Suggest which domains lack skill coverage given a task pool. */
export function coverageGaps(skills: readonly LibrarySkill[], tasks: readonly Task[]): readonly string[] {
  const covered = new Set(skills.map((s) => s.domain ?? 'general'));
  const domains = new Set(tasks.map((t) => t.domain ?? 'general'));
  return [...domains].filter((d) => !covered.has(d)).sort();
}
