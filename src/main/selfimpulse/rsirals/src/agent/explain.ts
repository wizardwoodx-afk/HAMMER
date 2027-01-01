/**
 * Explainability for the single RSIRALS agent: given any decision (a skill
 * that was used, a reward that was given, a variant that was accepted),
 * produce a provenance trace citing episodes, verifiers, gate decisions and
 * approvals. Every improvement action's audit events are first-class inputs.
 */
import type { EpisodeRecord } from '../l1/schemas/episode.js';
import type { SkillEntry } from '../l1/schemas/skill.js';
import type { VariantRecord } from '../l4/schemas.js';
import type { VariantArchive } from '../l4/archive/variant-archive.js';
import type { HashChainedAuditLog } from '../safety/audit/audit-log.js';
import type { AuditEvent } from '../core/types/audit.js';
import type { L1Engine } from '../l1/l1-engine.js';
import type { CycleResult } from './ports.js';

/** One step in a provenance chain. */
export interface ProvenanceStep {
  readonly kind:
    | 'episode'
    | 'skill-version'
    | 'reflection'
    | 'usage'
    | 'verifier'
    | 'gate-decision'
    | 'approval'
    | 'variant'
    | 'lineage';
  readonly ref: string;
  readonly detail: string;
  readonly at?: string;
}

/** Full explainability report for one decision. */
export interface ExplainReport {
  readonly decisionKind: 'skill-used' | 'reward-given' | 'variant-accepted';
  readonly subjectId: string;
  readonly summary: string;
  readonly chain: ProvenanceStep[];
  readonly citations: string[];
  readonly generatedAt: string;
}

export interface ExplainabilityDeps {
  readonly l1: L1Engine;
  readonly auditLog: HashChainedAuditLog;
  /** Optional archive access for variant explainability. */
  archive?: VariantArchive;
}

/**
 * The explainability engine. Read-only; never mutates stores. Traces are
 * assembled from the L1 episode/skill stores, the hash-chained audit log and
 * (for variants) the L4 archive lineage.
 */
export class ExplainabilityEngine {
  constructor(readonly deps: ExplainabilityDeps) {}

  /** Why was this skill used / what supports its current version? */
  async explainSkill(skillId: string, signal?: AbortSignal): Promise<ExplainReport> {
    const chain: ProvenanceStep[] = [];
    const entry = await this.deps.l1.registry.find(skillId, signal);
    if (!entry) {
      return this.report('skill-used', skillId, `skill '${skillId}' not found in the library`, chain);
    }
    chain.push({
      kind: 'skill-version',
      ref: `${entry.id}#v${entry.version}`,
      detail: `status=${entry.status} name=${entry.metadata.name} trigger="${entry.metadata.trigger}"`,
      at: entry.updatedAt,
    });
    for (const v of entry.versions) {
      chain.push({
        kind: 'skill-version',
        ref: `v${v.version}`,
        detail: `${v.changelog} — body digest ${v.digest}`,
        at: v.createdAt,
      });
      for (const epId of v.evidenceEpisodes) {
        const ep = await this.deps.l1.episodeStore.find(epId, signal).catch(() => null);
        if (ep) {
          chain.push({
            kind: 'episode',
            ref: ep.id,
            detail: `outcome=${ep.outcome} taskType=${ep.taskType} input="${ep.taskInput.slice(0, 120)}"`,
            at: ep.endedAt,
          });
        } else {
          chain.push({ kind: 'episode', ref: epId, detail: 'evidence episode compacted/archived' });
        }
      }
    }
    const usage = entry.usage;
    chain.push({
      kind: 'usage',
      ref: `${skillId}#usage`,
      detail: `retrievals=${usage.retrievals} applications=${usage.applications} successes=${usage.successes} failures=${usage.failures} decayedSuccessRate=${usage.decayedSuccessRate.toFixed(3)}`,
    });
    // Audit events referencing this skill (gate verdicts, promotions).
    const auditEvents = await this.findAuditEvents(skillId);
    for (const e of auditEvents) {
      chain.push(this.auditStep(e));
    }
    return this.report(
      'skill-used',
      skillId,
      `skill '${entry.metadata.name}' v${entry.version} (${entry.status}); ${usage.applications} application(s), success rate ${(usage.recentSuccessRate * 100).toFixed(0)}%`,
      chain,
    );
  }

  /** Why was this reward given for this episode? */
  async explainReward(episodeId: string, signal?: AbortSignal): Promise<ExplainReport> {
    const chain: ProvenanceStep[] = [];
    const ep = await this.deps.l1.episodeStore.find(episodeId, signal);
    if (!ep) {
      return this.report('reward-given', episodeId, `episode '${episodeId}' not found`, chain);
    }
    chain.push({
      kind: 'episode',
      ref: ep.id,
      detail: `outcome=${ep.outcome} reward=${ep.reward ?? 'unset'} taskType=${ep.taskType} tokens=${ep.totalTokensIn + ep.totalTokensOut}`,
      at: ep.endedAt,
    });
    // Per-step verdicts explain the outcome derivation.
    for (const s of ep.steps) {
      if (s.verdict !== 'ok' || s.kind === 'answer') {
        chain.push({
          kind: 'verifier',
          ref: `step-${s.index}`,
          detail: `${s.kind} verdict=${s.verdict}${s.error ? ` error="${s.error.slice(0, 160)}"` : ''}`,
        });
      }
    }
    // Reflection verdict citing the same episode.
    chain.push({
      kind: 'reflection',
      ref: `${ep.id}#reflection`,
      detail: 'post-episode reflection processed by L1Engine.processEpisode',
      at: ep.endedAt,
    });
    const auditEvents = await this.findAuditEvents(ep.id);
    for (const e of auditEvents) chain.push(this.auditStep(e));
    return this.report(
      'reward-given',
      episodeId,
      `outcome '${ep.outcome}' derived from ${ep.steps.length} step(s); reward=${ep.reward ?? 'unset (success episodes default)'}`,
      chain,
    );
  }

  /** Why was this harness variant accepted into the archive? */
  async explainVariant(variantId: string, signal?: AbortSignal): Promise<ExplainReport> {
    const chain: ProvenanceStep[] = [];
    const archive = this.deps.archive;
    if (!archive) {
      return this.report('variant-accepted', variantId, 'evolution archive not available', chain);
    }
    const record = await archive.get(variantId);
    if (!record) {
      return this.report('variant-accepted', variantId, `variant '${variantId}' not found`, chain);
    }
    chain.push(...this.variantSteps(record));
    // Lineage walk to root.
    const ancestry = await archive.ancestry(variantId).catch(() => []);
    for (const anc of ancestry) {
      chain.push({
        kind: 'lineage',
        ref: anc.id,
        detail: `generation ${anc.generation} composite=${anc.compositeScore?.toFixed(3) ?? 'n/a'} status=${anc.status}`,
      });
    }
    const auditEvents = await this.findAuditEvents(variantId);
    for (const e of auditEvents) chain.push(this.auditStep(e));
    return this.report(
      'variant-accepted',
      variantId,
      `variant '${record.name}' status=${record.status} composite=${record.compositeScore?.toFixed(3) ?? 'n/a'}; lineage depth ${ancestry.length}`,
      chain,
    );
  }

  /** Dispatch on a generic decision reference. */
  async explain(decisionKind: 'skill-used' | 'reward-given' | 'variant-accepted', id: string, signal?: AbortSignal): Promise<ExplainReport> {
    if (decisionKind === 'skill-used') return this.explainSkill(id, signal);
    if (decisionKind === 'reward-given') return this.explainReward(id, signal);
    return this.explainVariant(id, signal);
  }

  /** Why did this improvement cycle run / why did it produce this result? */
  async explainCycle(cycle: CycleResult, signal?: AbortSignal): Promise<ExplainReport> {
    const chain: ProvenanceStep[] = [];
    chain.push({
      kind: 'gate-decision',
      ref: `cycle-${cycle.cycle}`,
      detail: `layer=${cycle.layer} what="${cycle.decision.what}" when=${cycle.decision.when.join(' & ')} how="${cycle.decision.how}" score=${cycle.decision.score}`,
    });
    if (cycle.gate) {
      chain.push({
        kind: 'gate-decision',
        ref: `cycle-${cycle.cycle}#gate`,
        detail: `safety gate verdict=${cycle.gate.verdict} stage=${cycle.gate.stage}${cycle.gate.explanations.length > 0 ? ` explanations="${cycle.gate.explanations.join(' | ').slice(0, 240)}"` : ''}`,
      });
    }
    chain.push({
      kind: 'usage',
      ref: `cycle-${cycle.cycle}#result`,
      detail: `accepted=${cycle.accepted} tokens=${cycle.tokensUsed} duration=${cycle.durationMs}ms detail="${cycle.detail.slice(0, 200)}"`,
    });
    // Artifacts get their own provenance traces inlined (skill ids resolve to
    // skill records; variant ids resolve via the archive when available).
    for (const artifact of cycle.artifacts) {
      const skillEntry = await this.deps.l1.registry.find(artifact, signal).catch(() => null);
      if (skillEntry) {
        chain.push({
          kind: 'skill-version',
          ref: `${skillEntry.id}#v${skillEntry.version}`,
          detail: `artifact skill: ${skillEntry.metadata.name} (${skillEntry.status})`,
          at: skillEntry.updatedAt,
        });
        continue;
      }
      const variant = this.deps.archive ? await this.deps.archive.get(artifact).catch(() => null) : null;
      if (variant) {
        chain.push({ kind: 'variant', ref: variant.id, detail: `artifact variant: ${variant.name} (${variant.status})` });
        continue;
      }
      chain.push({ kind: 'usage', ref: artifact, detail: 'artifact id (no resolvable record in L1/L4 stores)' });
    }
    const auditEvents = await this.findAuditEvents(`cycle-${cycle.cycle}`);
    for (const e of auditEvents) chain.push(this.auditStep(e));
    return this.report(
      'skill-used',
      `cycle-${cycle.cycle}`,
      `improvement cycle ${cycle.cycle} on ${cycle.layer}: ${cycle.accepted ? 'accepted' : 'not accepted'} — ${cycle.detail.slice(0, 160)}`,
      chain,
    );
  }

  // ---- internals -----------------------------------------------------------------

  private variantSteps(record: VariantRecord): ProvenanceStep[] {
    const steps: ProvenanceStep[] = [
      {
        kind: 'variant',
        ref: record.id,
        detail: `name=${record.name} status=${record.status} parent=${record.parentId} generation=${record.generation}${record.rejectionReason ? ` rejection=${record.rejectionReason.slice(0, 160)}` : ''}`,
      },
    ];
    for (const score of record.scores) {
      steps.push({
        kind: 'verifier',
        ref: score.benchmarkId,
        detail: `score=${score.score.toFixed(3)} passRate=${score.passRate.toFixed(3)} tasks=${score.taskCount} suiteHash=${score.suiteHash.slice(0, 12)}`,
        at: new Date(score.evaluatedAt).toISOString(),
      });
    }
    if (record.status === 'accepted') {
      steps.push({
        kind: 'gate-decision',
        ref: `${record.id}#accept`,
        detail: `accepted at ${new Date(record.acceptedAt ?? record.createdAt).toISOString()}; composite=${record.compositeScore.toFixed(3)}`,
      });
    }
    for (const patch of record.patches) {
      steps.push({
        kind: 'gate-decision',
        ref: patch.id,
        detail: `patch kind=${patch.kind} risk=${patch.risk} proposer=${patch.proposer}`,
      });
    }
    return steps;
  }

  private async findAuditEvents(subjectId: string): Promise<AuditEvent[]> {
    try {
      const latest = await this.deps.auditLog.latestSeq();
      const scanFrom = Math.max(0, latest - 2000);
      const events = await this.deps.auditLog.readFrom(scanFrom, 2000);
      const needle = subjectId.toLowerCase();
      return events.filter((e) => {
        const target = e.action?.target;
        const params = JSON.stringify(e.action?.params ?? {}).toLowerCase();
        return (typeof target === 'string' && target.toLowerCase().includes(needle)) || params.includes(needle);
      }).slice(-20);
    } catch {
      return [];
    }
  }

  private auditStep(e: AuditEvent): ProvenanceStep {
    if (e.kind === 'approval-request' || e.kind === 'approval-decision') {
      return {
        kind: 'approval',
        ref: e.id,
        detail: `${e.kind} outcome=${e.outcome} by=${(e.actor as { id?: string }).id ?? 'unknown'}`,
        at: new Date(e.timestamp).toISOString(),
      };
    }
    return {
      kind: 'gate-decision',
      ref: e.id,
      detail: `${e.kind} action=${e.action?.name ?? 'unknown'} outcome=${e.outcome}${(e as { reason?: string }).reason ? ` reason="${((e as { reason?: string }).reason ?? '').slice(0, 160)}"` : ''}`,
      at: new Date(e.timestamp).toISOString(),
    };
  }

  private report(
    decisionKind: ExplainReport['decisionKind'],
    subjectId: string,
    summary: string,
    chain: ProvenanceStep[],
  ): ExplainReport {
    return {
      decisionKind,
      subjectId,
      summary,
      chain,
      citations: chain.map((c) => `${c.kind}:${c.ref}`),
      generatedAt: new Date().toISOString(),
    };
  }
}

/** Convenience: explain the most recent episode (demo/CLI entrypoint). */
export async function explainLatestEpisode(engine: ExplainabilityEngine, signal?: AbortSignal): Promise<ExplainReport | null> {
  const recent = engine.deps.l1.episodeIndex.query({ limit: 1, sortBy: 'recency' });
  const latest: EpisodeRecord | undefined = recent[0];
  if (!latest) return null;
  return engine.explainReward(latest.id, signal);
}

/** Type re-exports for CLI output shaping. */
export type { SkillEntry };
