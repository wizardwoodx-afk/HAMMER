/**
 * Skill∞ (2026) meta-skills: skills whose procedure modifies HOW skills are
 * generated, updated or filtered. Gated behind explicit config (disabled by
 * default per safety conventions). A meta-reflection pass over skill usage
 * statistics proposes merges, deprecations and at most one new meta-skill.
 */
import type { ModelClient } from '../ports.js';
import { SkillValidationFailedError } from '../errors.js';
import { l1Id, nowIso, clamp } from '../utils.js';
import type { SkillEntry } from '../schemas/skill.js';
import type { MetaSkillConfig, SkillMetadata } from '../schemas/skill.js';
import {
  META_REFLECTION_SYSTEM,
  buildMetaReflectionPrompt,
  parseModelJson,
} from '../reflection/prompts.js';
import type { SkillRegistry } from './registry.js';
import type { UsageReport } from './usage.js';

export interface MetaReflectionOutcome {
  merges: Array<{ from: string[]; into: string }>;
  deprecations: string[];
  metaSkill: { name: string; description: string; trigger: string; procedure: string; metaOperation: 'generate' | 'update' | 'filter' } | null;
  tokensUsed: number;
  applied: boolean;
  notes: string[];
}

const DEFAULT_META_CONFIG: Required<MetaSkillConfig> = {
  enabled: false,
  maxMetaSkills: 8,
  allowGenerationMutation: false,
};

export interface MetaSkillConfigInput {
  enabled?: boolean;
  maxMetaSkills?: number;
  allowGenerationMutation?: boolean;
}

export class MetaSkillManager {
  private readonly config: Required<MetaSkillConfig>;

  constructor(
    private readonly registry: SkillRegistry,
    private readonly model: ModelClient | null,
    config: MetaSkillConfigInput = {},
  ) {
    this.config = { ...DEFAULT_META_CONFIG, ...config };
  }

  get isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Run meta-reflection over usage stats + recent failure labels. All
   * actions are NO-OPs unless `config.enabled` is true.
   */
  async reflect(
    usageReport: UsageReport,
    recentFailureLabels: string[],
    signal?: AbortSignal,
  ): Promise<MetaReflectionOutcome> {
    const notes: string[] = [];
    if (!this.config.enabled) {
      notes.push('meta-skills disabled by config; reflection not applied');
      return { merges: [], deprecations: [], metaSkill: null, tokensUsed: 0, applied: false, notes };
    }
    let tokensUsed = 0;
    let outcome: Omit<MetaReflectionOutcome, 'applied' | 'notes' | 'tokensUsed'> = {
      merges: [],
      deprecations: [],
      metaSkill: null,
    };
    if (this.model) {
      const res = await this.model.complete(
        {
          system: META_REFLECTION_SYSTEM,
          messages: [
            {
              role: 'user',
              content: buildMetaReflectionPrompt({
                skills: usageReport.skills.map((s) => ({
                  name: s.name,
                  trigger: s.name,
                  retrievals: s.retrievals,
                  successes: Math.round(s.successRate * s.applications),
                  failures: s.applications - Math.round(s.successRate * s.applications),
                  decayedSuccessRate: s.decayedSuccessRate,
                  meanRolloutGain: s.meanRolloutGain,
                })),
                recentFailureLabels,
              }),
            },
          ],
          temperature: 0.2,
          maxTokens: 1800,
        },
        signal,
      );
      if (!res.ok) {
        notes.push(`meta-reflection model error: ${String(res.error)}`);
      } else {
        tokensUsed = (res.value.tokensIn ?? 0) + (res.value.tokensOut ?? 0);
        const parsed = parseModelJson<Record<string, unknown>>(res.value.text);
        if (parsed.ok) {
          outcome = this.normalizeOutcome(parsed.value, notes);
        } else {
          notes.push(`meta-reflection JSON error: ${parsed.error}`);
        }
      }
    } else {
      outcome = heuristicMetaReflection(usageReport);
      notes.push('heuristic meta-reflection (no model)');
    }

    if (!this.config.enabled) {
      notes.push('meta-skills disabled by config; proposed actions discarded');
      return { ...outcome, tokensUsed, applied: false, notes };
    }

    const appliedNotes = await this.apply(outcome, signal);
    return {
      ...outcome,
      tokensUsed,
      applied: true,
      notes: [...notes, ...appliedNotes],
    };
  }

  /** Execute merges, deprecations, and (bounded) meta-skill creation. */
  private async apply(outcome: Omit<MetaReflectionOutcome, 'applied' | 'notes' | 'tokensUsed'>, signal?: AbortSignal): Promise<string[]> {
    const notes: string[] = [];
    for (const m of outcome.merges) {
      if (m.from.length < 1) continue;
      const survivor = await this.registry.byName(m.into, signal);
      if (!survivor) {
        notes.push(`merge skipped: survivor '${m.into}' not found`);
        continue;
      }
      for (const from of m.from) {
        const loser = await this.registry.byName(from, signal);
        if (!loser || loser.id === survivor.id) continue;
        try {
          await this.registry.setStatus(loser.id, 'merged', survivor.id, signal);
          this.registry.removeFromIndex(loser.id);
          notes.push(`merged '${from}' into '${m.into}'`);
        } catch (err) {
          notes.push(`merge failed for '${from}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    for (const name of outcome.deprecations) {
      const e = await this.registry.byName(name, signal);
      if (!e) continue;
      await this.registry.archive(e.id, 'meta-reflection deprecation', signal);
      notes.push(`deprecated '${name}'`);
    }
    if (outcome.metaSkill) {
      const metaCount = (await this.registry.list(signal)).filter((e) => e.metadata.isMeta).length;
      if (metaCount >= this.config.maxMetaSkills) {
        notes.push(`meta-skill '${outcome.metaSkill.name}' rejected: max ${this.config.maxMetaSkills} reached`);
      } else {
        try {
          await this.createMetaSkill(outcome.metaSkill, signal);
          notes.push(`created meta-skill '${outcome.metaSkill.name}' (${outcome.metaSkill.metaOperation})`);
        } catch (err) {
          notes.push(`meta-skill creation failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return notes;
  }

  /** Create a meta-skill entry (origin='meta', isMeta=true). */
  async createMetaSkill(
    spec: { name: string; description: string; trigger: string; procedure: string; metaOperation: 'generate' | 'update' | 'filter' },
    signal?: AbortSignal,
  ): Promise<SkillEntry> {
    if (!this.config.enabled) {
      throw new SkillValidationFailedError('meta-skills are disabled by config');
    }
    const metaCount = (await this.registry.list(signal)).filter((e) => e.metadata.isMeta).length;
    if (metaCount >= this.config.maxMetaSkills) {
      throw new SkillValidationFailedError(`meta-skill cap reached (${this.config.maxMetaSkills})`);
    }
    if (!this.config.allowGenerationMutation && spec.metaOperation === 'generate') {
      throw new SkillValidationFailedError('meta-skills may not mutate generation (allowGenerationMutation=false)');
    }
    const metadata: Omit<SkillMetadata, 'origin' | 'schemaVersion'> = {
      name: spec.name,
      description: spec.description,
      // Metadata schema requires trigger >= 5 chars; pad terse meta triggers.
      trigger: spec.trigger.length >= 5 ? spec.trigger : `meta trigger: ${spec.trigger}`,
      tags: ['meta'],
      isMeta: true,
      metaOperation: spec.metaOperation,
      subskillIds: [],
      mergedFrom: [],
      author: 'meta-reflector',
    };
    const body = [
      `# Meta-skill: ${spec.name}`,
      '',
      `**Operation:** ${spec.metaOperation}`,
      '',
      `## Trigger`,
      spec.trigger,
      '',
      `## Procedure`,
      spec.procedure,
    ].join('\n');
    return this.registry.createManual({ ...metadata, origin: 'meta' }, body, signal);
  }

  /** Retrieve meta-skills applicable to a phase of the improvement loop. */
  async metaSkillsFor(operation: 'generate' | 'update' | 'filter', signal?: AbortSignal): Promise<SkillEntry[]> {
    const all = await this.registry.list(signal);
    return all.filter((e) => e.metadata.isMeta && e.metadata.metaOperation === operation && e.status === 'active');
  }

  private normalizeOutcome(raw: Record<string, unknown>, notes: string[]): Omit<MetaReflectionOutcome, 'applied' | 'notes' | 'tokensUsed'> {
    const merges: MetaReflectionOutcome['merges'] = [];
    if (Array.isArray(raw.merge)) {
      for (const m of raw.merge as Array<Record<string, unknown>>) {
        const from = Array.isArray(m.from) ? (m.from as string[]).filter((x) => typeof x === 'string') : [];
        const into = typeof m.into === 'string' ? m.into : '';
        if (from.length >= 1 && into) merges.push({ from, into });
      }
    }
    const deprecations = Array.isArray(raw.deprecate)
      ? (raw.deprecate as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];
    let metaSkill: MetaReflectionOutcome['metaSkill'] = null;
    const ms = raw.metaSkill as Record<string, unknown> | null | undefined;
    if (ms && typeof ms === 'object' && typeof ms.name === 'string') {
      const op = ms.metaOperation;
      if (op === 'generate' || op === 'update' || op === 'filter') {
        metaSkill = {
          name: ms.name,
          description: typeof ms.description === 'string' ? ms.description : '',
          trigger: typeof ms.trigger === 'string' ? ms.trigger : '',
          procedure: typeof ms.procedure === 'string' ? ms.procedure : '',
          metaOperation: op,
        };
      } else {
        notes.push('meta-skill rejected: invalid metaOperation');
      }
    }
    return { merges, deprecations, metaSkill };
  }
}

/**
 * Heuristic meta-reflection (offline): merge skills with identical triggers
 * overlap and low value; deprecate never-retrieved or harmful skills;
 * propose a conservative 'filter' meta-skill when success rates are low.
 */
export function heuristicMetaReflection(report: UsageReport): Omit<MetaReflectionOutcome, 'applied' | 'notes' | 'tokensUsed'> {
  const merges: MetaReflectionOutcome['merges'] = [];
  const deprecations: string[] = [];
  const byName = new Map(report.skills.map((s) => [s.name, s] as const));
  for (const s of report.skills) {
    if (s.applications === 0 && s.retrievals === 0) deprecations.push(s.name);
    else if (s.applications >= 10 && s.successRate < 0.15) deprecations.push(s.name);
  }
  const names = [...byName.keys()];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = byName.get(names[i])!;
      const b = byName.get(names[j])!;
      const share = a.name.split('-').filter((t) => b.name.split('-').includes(t)).length;
      if (share >= 3) {
        const winner = a.successRate >= b.successRate ? a : b;
        const loser = winner === a ? b : a;
        if (!deprecations.includes(loser.name) && !deprecations.includes(winner.name)) {
          merges.push({ from: [loser.name], into: winner.name });
        }
      }
    }
  }
  const lowRate = report.skills.filter((s) => s.applications >= 5 && s.successRate < 0.4).length;
  const metaSkill =
    lowRate >= 3 && report.librarySuccessRate < 0.5
      ? {
          name: 'filter-low-success-candidates',
          description: 'Reject skill candidates whose evidence success rate is below 0.4 during Save.',
          trigger: 'When running the SAGE Save policy over proposed skills',
          procedure:
            '1. Compute evidence success rate for each candidate.\n2. Reject candidates below 0.4.\n3. Log rejection reasons for the next reflection.',
          metaOperation: 'filter' as const,
        }
      : null;
  return { merges, deprecations, metaSkill };
}

/** Guard: verify a meta-skill's operation is permitted by the config. */
export function isMetaOperationAllowed(config: Required<MetaSkillConfig>, operation: 'generate' | 'update' | 'filter'): boolean {
  if (!config.enabled) return false;
  if (operation === 'generate' && !config.allowGenerationMutation) return false;
  return true;
}

/** Id helper for meta-reflection records. */
export const metaReflectionId = (): string => l1Id('meta');

/** Normalized score helper (kept for the engine's meta weighting). */
export const clampMetaScore = (v: number): number => clamp(v, 0, 1);

/** Timestamp helper for meta records. */
export const metaNow = (): string => nowIso();
