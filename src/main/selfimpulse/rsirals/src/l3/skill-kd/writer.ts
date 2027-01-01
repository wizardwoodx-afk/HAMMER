// SKILL-KD library writer: upserts distilled skills into the L1 skill
// library through the declared port, emitting evidence + rationale events.

import type { EventBus } from '../eventbus.js';
import type { Trajectory } from '../base.js';
import type { SkillLibrary, LibrarySkill } from '../ports.js';
import type { SkillKdOptions } from '../types.js';
import { parseOrThrow, SkillKdOptionsSchema } from '../schemas.js';
import { extractSkillCandidates } from './extractor.js';
import { clusterSkillCandidates } from './clusterer.js';

export interface SkillKdWriteResult {
  readonly written: readonly LibrarySkill[];
  readonly skipped: number;
}

export class SkillKdWriter {
  private readonly options: Required<SkillKdOptions>;

  constructor(
    private readonly library: SkillLibrary,
    private readonly bus: EventBus,
    options: SkillKdOptions,
  ) {
    this.options = parseOrThrow(SkillKdOptionsSchema, {
      minClusterSize: options.minClusterSize ?? 1,
      maxSkills: options.maxSkills ?? 20,
      similarityThreshold: options.similarityThreshold ?? 0.55,
    }, 'skill-kd options');
  }

  /** Extract → cluster → write skills to the L1 library via port. */
  async distillSkills(
    winners: readonly Trajectory[],
    negativesByTask: ReadonlyMap<string, readonly Trajectory[]> = new Map(),
  ): Promise<SkillKdWriteResult> {
    const raw = extractSkillCandidates(winners, negativesByTask);
    const clustered = clusterSkillCandidates(raw, {
      similarityThreshold: this.options.similarityThreshold,
      minClusterSize: this.options.minClusterSize,
      maxSkills: this.options.maxSkills,
    });

    const existing = await this.library.list();
    const seenInstructions = new Set(existing.map((s) => normalize(s.instruction)));
    const written: LibrarySkill[] = [];
    let skipped = 0;

    for (const skill of clustered) {
      const key = normalize(skill.instruction);
      if (seenInstructions.has(key)) {
        skipped++;
        continue;
      }
      const lib = await this.library.upsert({
        name: skill.name,
        instruction: skill.instruction,
        domain: skill.domain,
        evidence: {
          source: 'skill-kd',
          clusterSize: skill.clusterSize,
          trajectoryIds: skill.evidence.trajectoryIds,
          contrastiveRationale: skill.evidence.contrastiveRationale,
          meanQuality: skill.evidence.meanQuality,
        },
      });
      written.push(lib);
      seenInstructions.add(key);
      this.bus.emit('l3/skill.kd', {
        skillId: lib.id,
        evidence: skill.clusterSize,
        source: skill.domain ?? 'general',
      });
    }
    return { written, skipped };
  }
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}
