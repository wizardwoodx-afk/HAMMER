/**
 * Skill composition (SAGE): build composite skills from subskills, decompose
 * merged skills back into components, and merge near-duplicate skills.
 * Composition forms a DAG; cycles are rejected on construction.
 */
import { SkillValidationFailedError, SkillNotFoundError } from '../errors.js';
import { nowIso } from '../utils.js';
import type { SkillEntry } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';

export interface CompositionInput {
  name: string;
  description: string;
  trigger: string;
  /** Ordered subskill ids — executed in order when the composite applies. */
  subskillIds: string[];
  taskType?: string;
  tags?: string[];
}

export class SkillComposer {
  constructor(private readonly registry: SkillRegistry) {}

  /**
   * Compose a new skill out of existing ones. The composite body stitches the
   * subskill bodies with order markers; the DAG is cycle-checked transitively.
   */
  async compose(input: CompositionInput, signal?: AbortSignal): Promise<SkillEntry> {
    if (input.subskillIds.length < 2) {
      // A single-subskill composition is only meaningful as a wrapper around an
      // existing composite (nesting); plain skills must not be wrapped 1:1.
      const only = input.subskillIds[0];
      const e = only ? await this.registry.find(only, signal) : null;
      if (!e || e.metadata.subskillIds.length < 2) {
        throw new SkillValidationFailedError('composition requires >= 2 subskills');
      }
    }
    const subskills: SkillEntry[] = [];
    for (const id of input.subskillIds) {
      const e = await this.registry.find(id, signal);
      if (!e) throw new SkillNotFoundError(id);
      if (e.status === 'deprecated' || e.status === 'merged') {
        throw new SkillValidationFailedError(`subskill '${e.metadata.name}' is ${e.status}`);
      }
      subskills.push(e);
    }
    await this.assertAcyclic(input.subskillIds, signal);
    const body = composeBody(input.name, subskills);
    const evidenceEpisodes = [...new Set(subskills.flatMap((s) => s.versions[s.versions.length - 1]?.evidenceEpisodes ?? []))];
    const created = await this.registry.createManual(
      {
        name: input.name,
        description: input.description,
        trigger: input.trigger,
        taskType: input.taskType,
        tags: input.tags ?? [],
        subskillIds: input.subskillIds,
        isMeta: false,
      },
      body,
      signal,
    );
    // Overwrite origin + evidence into the created entry via addVersion-free put path.
    const fixed: SkillEntry = {
      ...created,
      metadata: { ...created.metadata, origin: 'composition', subskillIds: input.subskillIds },
      versions: [
        {
          ...created.versions[0],
          evidenceEpisodes,
          changelog: `composed from ${subskills.map((s) => s.metadata.name).join(' + ')}`,
        },
      ],
    };
    await this.registry.put(fixed, signal);
    return fixed;
  }

  /**
   * Cycle check: DFS over the transitive subskill closure from the candidate
   * roots; if any root can reach another root, composition would create a cycle.
   */
  private async assertAcyclic(subskillIds: string[], signal?: AbortSignal): Promise<void> {
    const rootSet = new Set(subskillIds);
    const visited = new Set<string>();
    const stack = [...subskillIds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const e = await this.registry.find(id, signal);
      if (!e) continue;
      for (const sub of e.metadata.subskillIds) {
        if (rootSet.has(sub)) {
          throw new SkillValidationFailedError(
            `composition would create a cycle: '${sub}' is both a root and a transitive subskill`,
          );
        }
        stack.push(sub);
      }
    }
  }

  /**
   * Decompose: return the full transitive subskill list (ordered, deduped).
   * Used before deleting a parent so children survive.
   */
  async decompose(skillId: string, signal?: AbortSignal): Promise<SkillEntry[]> {
    const entry = await this.registry.find(skillId, signal);
    if (!entry) throw new SkillNotFoundError(skillId);
    const out: SkillEntry[] = [];
    const seen = new Set<string>();
    const queue = [...entry.metadata.subskillIds];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const e = await this.registry.find(id, signal);
      if (!e) continue;
      out.push(e);
      queue.push(...e.metadata.subskillIds);
    }
    return out;
  }

  /**
   * Merge two near-duplicate skills into one: the survivor keeps the better
   * usage stats; the loser is marked `merged` with a supersededBy pointer.
   */
  async merge(loserId: string, winnerId: string, signal?: AbortSignal): Promise<SkillEntry> {
    const loser = await this.registry.find(loserId, signal);
    const winner = await this.registry.find(winnerId, signal);
    if (!loser) throw new SkillNotFoundError(loserId);
    if (!winner) throw new SkillNotFoundError(winnerId);
    if (loserId === winnerId) throw new SkillValidationFailedError('cannot merge a skill into itself');

    // Winner inherits loser's usage mass and evidence.
    const mergedUsage = {
      retrievals: winner.usage.retrievals + loser.usage.retrievals,
      applications: winner.usage.applications + loser.usage.applications,
      successes: winner.usage.successes + loser.usage.successes,
      failures: winner.usage.failures + loser.usage.failures,
      decayedSuccessRate: Math.max(winner.usage.decayedSuccessRate, loser.usage.decayedSuccessRate),
      recentSuccessRate: winner.usage.recentSuccessRate,
      meanRolloutGain:
        winner.usage.applications + loser.usage.applications === 0
          ? 0
          : (winner.usage.meanRolloutGain * winner.usage.applications +
              loser.usage.meanRolloutGain * loser.usage.applications) /
            (winner.usage.applications + loser.usage.applications),
      lastUsedAt: winner.usage.lastUsedAt ?? loser.usage.lastUsedAt,
      history: [...winner.usage.history, ...loser.usage.history].slice(-50),
    };
    const lastBody = winner.versions[winner.versions.length - 1];
    const body = `${lastBody.body}\n\n> Merged from '${loser.metadata.name}' (deprecated ${nowIso()}).`;
    const updatedWinner = await this.registry.addVersion(
      winnerId,
      body,
      `merged skill '${loser.metadata.name}'`,
      [...lastBody.evidenceEpisodes, ...loser.versions[loser.versions.length - 1].evidenceEpisodes],
      winner.version,
      signal,
    );
    const winnerWithUsage: SkillEntry = { ...updatedWinner, usage: mergedUsage };
    await this.registry.put(winnerWithUsage, signal);
    await this.registry.setStatus(loserId, 'merged', winnerId, signal);
    this.registry.removeFromIndex(loserId);
    return winnerWithUsage;
  }

  /**
   * Reparent children of a doomed skill onto its replacement (deprecation
   * hygiene): any skill listing `doomedId` as subskill gets it replaced.
   */
  async reparentChildren(doomedId: string, replacementId: string | null, signal?: AbortSignal): Promise<number> {
    const all = await this.registry.list(signal);
    let touched = 0;
    for (const e of all) {
      if (!e.metadata.subskillIds.includes(doomedId)) continue;
      const subskillIds = e.metadata.subskillIds.filter((s) => s !== doomedId);
      if (replacementId) subskillIds.push(replacementId);
      const updated: SkillEntry = {
        ...e,
        metadata: { ...e.metadata, subskillIds: [...new Set(subskillIds)] },
        updatedAt: nowIso(),
      };
      await this.registry.put(updated, signal);
      touched++;
    }
    return touched;
  }
}

/** Stitch subskill bodies into a composite skill.md body. */
export function composeBody(name: string, subskills: SkillEntry[]): string {
  const lines: string[] = [`# Composite skill: ${name}`, '', 'Execute the following sub-procedures in order:', ''];
  subskills.forEach((s, i) => {
    const body = s.versions[s.versions.length - 1]?.body ?? '';
    lines.push(`## Step ${i + 1}: ${s.metadata.name}`);
    lines.push(`Trigger: ${s.metadata.trigger}`);
    lines.push(body);
    lines.push('');
  });
  return lines.join('\n').trim();
}

/** Detect overlapping triggers between two skills (merge candidate signal). */
export function triggerOverlap(a: SkillEntry, b: SkillEntry): number {
  const tokensA = new Set(a.metadata.trigger.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2));
  const tokensB = new Set(b.metadata.trigger.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let inter = 0;
  for (const t of tokensA) if (tokensB.has(t)) inter++;
  return inter / Math.min(tokensA.size, tokensB.size);
}
