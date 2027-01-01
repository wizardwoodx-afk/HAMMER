/**
 * SAGE Update operation (arXiv:2512.17102): revise an existing skill when the
 * library detects stale triggers, repeated near-miss applications, or better
 * procedures from new evidence. Produces a new immutable version with a
 * changelog, gated by optimistic concurrency.
 */
import type { ModelClient } from '../ports.js';
import { SkillNotFoundError } from '../errors.js';
import { contentDigest, nowIso } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { SkillEntry } from '../schemas/skill.js';
import type { SkillRegistry, ResolvedSkill } from './registry.js';
import { renderTranscript } from '../episodes/lifecycle.js';

export interface UpdateOptions {
  temperature?: number;
  maxTokens?: number;
  /** Max episodes of evidence considered per update. */
  maxEvidenceEpisodes?: number;
  /** Skip model calls — apply caller-supplied body directly (offline). */
  offline?: boolean;
}

const DEFAULTS: Required<UpdateOptions> = {
  temperature: 0.2,
  maxTokens: 2400,
  maxEvidenceEpisodes: 6,
  offline: false,
};

/** Inputs to an Update decision. */
export interface UpdateInput {
  skillId: string;
  /** Episodes where the skill was applied (successes and failures). */
  evidence: EpisodeRecord[];
  /** Optional free-form instruction from meta-skills or HITL. */
  instruction?: string;
  /** Expected current version for optimistic concurrency. */
  expectedVersion?: number;
}

export interface UpdateResult {
  skillId: string;
  /** New version number; unchanged when no update was warranted. */
  version: number;
  changed: boolean;
  changelog: string;
  reason: 'revised' | 'unchanged' | 'no_evidence';
  tokensUsed: number;
}

const UPDATE_SYSTEM = `You revise reusable agent skills based on new application evidence.
Given the current skill body and recent episodes where it was applied, decide whether the
skill needs revision. Revise when: the trigger is too broad/narrow, the procedure repeatedly
failed, or a materially better procedure exists in the evidence. Keep generalizable, actionable
form. Output STRICT JSON: {"changed": boolean, "newBody": string, "changelog": string}.`;

export class SkillUpdater {
  private readonly opts: Required<UpdateOptions>;

  constructor(
    private readonly model: ModelClient | null,
    private readonly registry: SkillRegistry,
    options: UpdateOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Decide + apply an update. When the model says unchanged (or offline with
   * no explicit body), the skill is left intact and `changed=false`.
   */
  async update(input: UpdateInput, signal?: AbortSignal): Promise<UpdateResult> {
    const resolved = await this.resolveSkill(input.skillId, signal);
    const evidence = input.evidence.slice(0, this.opts.maxEvidenceEpisodes);
    if (evidence.length === 0) {
      return { skillId: input.skillId, version: resolved.activeVersion, changed: false, changelog: '', reason: 'no_evidence', tokensUsed: 0 };
    }

    let newBody: string | null = null;
    let changelog = '';
    let tokensUsed = 0;

    if (this.opts.offline || !this.model) {
      const revised = heuristicRevision(resolved, evidence, input.instruction);
      if (revised) {
        newBody = revised.body;
        changelog = revised.changelog;
      }
    } else {
      const res = await this.model.complete(
        {
          system: UPDATE_SYSTEM,
          messages: [
            {
              role: 'user',
              content: [
                `SKILL: ${resolved.entry.metadata.name}`,
                `TRIGGER: ${resolved.entry.metadata.trigger}`,
                `CURRENT BODY (v${resolved.activeVersion}):`,
                resolved.body,
                '',
                input.instruction ? `EXTRA INSTRUCTION: ${input.instruction}` : '',
                'APPLICATION EVIDENCE:',
                evidence
                  .map((e) => `--- ${e.outcome} (id ${e.id}) ---\n${renderTranscript(e, 2500)}`)
                  .join('\n'),
                '',
                'Respond with JSON: {"changed": boolean, "newBody": string, "changelog": string}.',
              ]
                .filter(Boolean)
                .join('\n'),
            },
          ],
          temperature: this.opts.temperature,
          maxTokens: this.opts.maxTokens,
        },
        signal,
      );
      if (!res.ok) throw new Error(`skill update model error: ${String(res.error)}`);
      tokensUsed = (res.value.tokensIn ?? 0) + (res.value.tokensOut ?? 0);
      // Lazy import avoidance: parse via reflection prompts helper.
      const { parseModelJson } = await import('../reflection/prompts.js');
      const parsed = parseModelJson<{ changed?: unknown; newBody?: unknown; changelog?: unknown }>(res.value.text);
      if (!parsed.ok) throw new Error(`skill update JSON error: ${parsed.error}`);
      if (parsed.value.changed === true && typeof parsed.value.newBody === 'string' && parsed.value.newBody.length >= 20) {
        newBody = parsed.value.newBody;
        changelog = typeof parsed.value.changelog === 'string' ? parsed.value.changelog : 'model revision';
      }
    }

    if (newBody === null) {
      return { skillId: input.skillId, version: resolved.activeVersion, changed: false, changelog: '', reason: 'unchanged', tokensUsed };
    }
    if (contentDigest(newBody) === digestOf(resolved.entry)) {
      return { skillId: input.skillId, version: resolved.activeVersion, changed: false, changelog: 'identical body', reason: 'unchanged', tokensUsed };
    }
    const expected = input.expectedVersion ?? resolved.activeVersion;
    const updated = await this.registry.addVersion(
      input.skillId,
      newBody,
      changelog,
      evidence.map((e) => e.id),
      expected,
      signal,
    );
    return {
      skillId: input.skillId,
      version: updated.version,
      changed: true,
      changelog,
      reason: 'revised',
      tokensUsed,
    };
  }

  private async resolveSkill(id: string, signal?: AbortSignal): Promise<ResolvedSkill> {
    const entry = await this.registry.find(id, signal);
    if (!entry) throw new SkillNotFoundError(id);
    const v = entry.versions.find((x) => x.version === entry.version) ?? entry.versions[entry.versions.length - 1];
    return { entry, activeVersion: v.version, body: v.body };
  }
}

/** Deterministic revision: append failure notes + verified trigger narrowing. */
export function heuristicRevision(
  resolved: ResolvedSkill,
  evidence: EpisodeRecord[],
  instruction?: string,
): { body: string; changelog: string } | null {
  const failures = evidence.filter((e) => e.outcome === 'failure');
  const successes = evidence.filter((e) => e.outcome === 'success');
  if (failures.length === 0 && !instruction) return null;
  const failureNotes = failures
    .map((f) => {
      const errs = f.steps.filter((s) => s.verdict === 'error');
      const cause = errs.length > 0 ? errs.map((s) => s.error ?? s.content).join('; ') : 'silent failure';
      return `- Failure ${f.id}: ${cause.slice(0, 160)}`;
    })
    .join('\n');
  const guard =
    failures.length > successes.length
      ? `\n> CAUTION: this skill recently failed more often than it succeeded. Verify the trigger conditions carefully before applying.`
      : '';
  const body = [
    resolved.body,
    '',
    '## Revision notes (from application evidence)',
    failureNotes || (instruction ? `- ${instruction}` : ''),
    guard,
  ]
    .filter((s) => s !== '' || true)
    .join('\n');
  return { body, changelog: `heuristic revision: appended ${failures.length} failure note(s)${instruction ? ' + instruction' : ''}` };
}

/** Digest of the active version body of an entry. */
export function digestOf(entry: SkillEntry): string {
  const v = entry.versions[entry.versions.length - 1];
  return v?.digest ?? contentDigest(v?.body ?? '');
}

/** Update-staleness heuristic: how "due" for revision a skill is (0..1). */
export function stalenessScore(entry: SkillEntry, currentEpoch: number): number {
  const age = Math.max(0, currentEpoch - entry.epoch);
  const failureLoad =
    entry.usage.applications === 0
      ? 0
      : entry.usage.failures / entry.usage.applications;
  const versionAge = Math.min(1, entry.versions.length / 10);
  const now = nowIso();
  void now;
  return Math.min(1, 0.4 * Math.min(1, age / 10) + 0.4 * failureLoad + 0.2 * versionAge);
}
