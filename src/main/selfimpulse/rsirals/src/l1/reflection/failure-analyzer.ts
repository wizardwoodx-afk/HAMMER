/**
 * FailureAnalyzer — root-cause clustering over failed episodes (arXiv:2607.13104
 * failure-reflection slot). Two stages: (1) deterministic heuristic clustering
 * by error signature (tool, error text similarity), (2) optional ModelClient
 * pass that labels clusters and proposes remediations / skill candidates.
 */
import type { ModelClient } from '../ports.js';
import { ReflectionFailedError } from '../errors.js';
import { levenshtein, truncate, nowIso, l1Id } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { RootCauseCluster } from '../schemas/reflection.js';
import {
  FAILURE_ANALYSIS_SYSTEM,
  buildFailureAnalysisPrompt,
  parseModelJson,
} from './prompts.js';

export interface FailureAnalyzerOptions {
  /** Minimum number of failed episodes to bother clustering. */
  minEpisodes?: number;
  /** Max error-text edit distance for the same heuristic cluster. */
  errorDistanceThreshold?: number;
  /** Max episodes sent to the model per analysis. */
  maxEpisodesPerPass?: number;
  /** Skip model calls (heuristic clustering only). */
  offline?: boolean;
}

const DEFAULTS: Required<FailureAnalyzerOptions> = {
  minEpisodes: 1,
  errorDistanceThreshold: 24,
  maxEpisodesPerPass: 30,
  offline: false,
};

/** Heuristic cluster produced from error signatures. */
export interface HeuristicCluster {
  label: string;
  episodeIds: string[];
  /** Representative error text of the cluster centroid. */
  centroid: string;
  /** Distinct tools involved in the errors. */
  tools: string[];
}

/** Result of a full failure analysis pass. */
export interface FailureAnalysisResult {
  ranAt: string;
  analyzedEpisodes: number;
  heuristicClusters: HeuristicCluster[];
  /** Final clusters (model-refined when model available). */
  clusters: RootCauseCluster[];
  /** Skill-candidate remediations proposed by the model (may be empty). */
  remediationCandidates: Array<{
    label: string;
    trigger: string;
    procedure: string;
  }>;
  tokensUsed: number;
}

interface ErrorSignature {
  episodeId: string;
  tool: string | null;
  text: string;
}

export class FailureAnalyzer {
  private readonly opts: Required<FailureAnalyzerOptions>;

  constructor(
    private readonly model: ModelClient | null,
    options: FailureAnalyzerOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Analyze a batch of failed episodes into root-cause clusters.
   * Falls back to heuristic clusters when the model is unavailable or fails
   * (never throws on model failure unless nothing can be produced at all).
   */
  async analyze(
    taskType: string,
    failures: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<FailureAnalysisResult> {
    if (failures.length < this.opts.minEpisodes) {
      return {
        ranAt: nowIso(),
        analyzedEpisodes: 0,
        heuristicClusters: [],
        clusters: [],
        remediationCandidates: [],
        tokensUsed: 0,
      };
    }
    const heuristic = this.clusterHeuristically(failures);
    const selected = failures.slice(0, this.opts.maxEpisodesPerPass);
    let lastTokensUsed = 0;
    if (this.model && !this.opts.offline) {
      try {
        const refined = await this.refineWithModel(taskType, selected, heuristic, signal);
        if (refined.clusters.length > 0) {
          return {
            ranAt: nowIso(),
            analyzedEpisodes: selected.length,
            heuristicClusters: heuristic,
            clusters: refined.clusters,
            remediationCandidates: refined.remediations,
            tokensUsed: refined.tokensUsed,
          };
        }
        // Model output referenced no known episode ids — fall back to the
        // heuristic clusters below while keeping the token accounting.
        lastTokensUsed = refined.tokensUsed;
      } catch (err) {
        if (signal?.aborted) throw err;
        // graceful degradation: return heuristic clusters as RootCauseCluster
      }
    }
    const clusters = heuristic.map((c, i) => toRootCause(c, i, failures.length));
    return {
      ranAt: nowIso(),
      analyzedEpisodes: selected.length,
      heuristicClusters: heuristic,
      clusters,
      remediationCandidates: [],
      tokensUsed: lastTokensUsed,
    };
  }

  /**
   * Stage 1: deterministic clustering. Signature = (tool ?? 'no-tool') +
   * normalized error text; greedy agglomerative merge by edit distance.
   */
  clusterHeuristically(failures: EpisodeRecord[]): HeuristicCluster[] {
    const signatures: ErrorSignature[] = [];
    for (const e of failures) {
      const errs = e.steps.filter((s) => s.verdict === 'error');
      if (errs.length === 0) {
        signatures.push({ episodeId: e.id, tool: null, text: 'silent failure (no error steps)' });
        continue;
      }
      for (const s of errs) {
        signatures.push({
          episodeId: e.id,
          tool: s.toolName ?? null,
          text: normalizeError(s.error ?? s.content),
        });
      }
    }
    const clusters: Array<{ centroid: string; tool: string | null; ids: Set<string>; texts: string[] }> = [];
    for (const sig of signatures) {
      let best: (typeof clusters)[number] | null = null;
      let bestDist = Infinity;
      for (const c of clusters) {
        if (c.tool !== sig.tool) continue;
        const d = levenshtein(c.centroid, sig.text, this.opts.errorDistanceThreshold + 1);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      if (best && bestDist <= this.opts.errorDistanceThreshold) {
        best.ids.add(sig.episodeId);
        best.texts.push(sig.text);
        // centroid drifts to the most representative (shortest) error text
        if (sig.text.length < best.centroid.length) best.centroid = sig.text;
      } else {
        clusters.push({ centroid: sig.text, tool: sig.tool, ids: new Set([sig.episodeId]), texts: [sig.text] });
      }
    }
    return clusters
      .sort((a, b) => b.ids.size - a.ids.size)
      .map((c) => ({
        label: makeClusterLabel(c),
        episodeIds: [...c.ids],
        centroid: c.centroid,
        tools: [...new Set(c.texts.flatMap(() => (c.tool ? [c.tool] : [])))],
      }));
  }

  /** Stage 2: model labeling + remediation over heuristic pre-clusters. */
  private async refineWithModel(
    taskType: string,
    episodes: EpisodeRecord[],
    heuristic: HeuristicCluster[],
    signal?: AbortSignal,
  ): Promise<{ clusters: RootCauseCluster[]; remediations: FailureAnalysisResult['remediationCandidates']; tokensUsed: number }> {
    const res = await this.model!.complete(
      {
        system: FAILURE_ANALYSIS_SYSTEM,
        messages: [
          {
            role: 'user',
            content: buildFailureAnalysisPrompt({
              taskType,
              episodes,
              heuristicClusters: heuristic,
            }),
          },
        ],
        temperature: 0.1,
        maxTokens: 2000,
      },
      signal,
    );
    if (!res.ok) throw new ReflectionFailedError(`failure analysis model error: ${String(res.error)}`);
    const parsed = parseModelJson<{ clusters?: unknown }>(res.value.text);
    if (!parsed.ok) throw new ReflectionFailedError(`failure analysis JSON error: ${parsed.error}`);
    const rawClusters = Array.isArray((parsed.value as { clusters?: unknown }).clusters)
      ? ((parsed.value as { clusters: unknown[] }).clusters as Array<Record<string, unknown>>)
      : [];
    const episodeIdSet = new Set(episodes.map((e) => e.id));
    const clusters: RootCauseCluster[] = [];
    const remediations: FailureAnalysisResult['remediationCandidates'] = [];
    for (const [i, raw] of rawClusters.entries()) {
      const label = typeof raw.label === 'string' ? raw.label : `cluster-${i}`;
      const ids = Array.isArray(raw.episodeIds)
        ? (raw.episodeIds as string[]).filter((id) => episodeIdSet.has(id))
        : [];
      if (ids.length === 0) continue;
      const remed = Array.isArray(raw.remediations) ? (raw.remediations as string[]) : [];
      for (const r of remed) {
        if (typeof r === 'string' && r.length > 10) {
          remediations.push({ label, trigger: `Situation matching root cause '${label}'`, procedure: r });
        }
      }
      clusters.push({
        label: truncate(label, 120),
        description: typeof raw.description === 'string' ? raw.description : '',
        episodeIds: ids,
        frequency: ids.length / episodes.length,
        remediations: remed.filter((r): r is string => typeof r === 'string'),
      });
    }
    return {
      clusters,
      remediations,
      tokensUsed: (res.value.tokensIn ?? 0) + (res.value.tokensOut ?? 0),
    };
  }
}

/** Wrap a heuristic cluster into a RootCauseCluster record. */
function toRootCause(c: HeuristicCluster, i: number, totalFailures: number): RootCauseCluster {
  return {
    label: c.label,
    description: `Errors sharing signature "${truncate(c.centroid, 160)}"`,
    episodeIds: c.episodeIds,
    frequency: totalFailures === 0 ? 0 : c.episodeIds.length / totalFailures,
    remediations: [],
  };
}

/** Build a short deterministic label: tool + first words of centroid. */
function makeClusterLabel(c: { tool: string | null; centroid: string }): string {
  const toolPart = c.tool ? `${c.tool}:` : '';
  const words = c.centroid.split(/\s+/).slice(0, 5).join('-').toLowerCase().replace(/[^a-z0-9-]/g, '');
  return `${toolPart}${words || 'silent-failure'}`.slice(0, 100);
}

/** Normalize error text for clustering (lowercase, strip digits/ids). */
export function normalizeError(text: string): string {
  return truncate(
    text
      .toLowerCase()
      .replace(/[0-9a-f]{8,}/g, '<id>')
      .replace(/\b\d{2,}\b/g, '<n>')
      .replace(/\s+/g, ' ')
      .trim(),
    300,
  );
}

/** Convenience: pick failures from a mixed episode list. */
export function failuresOf(episodes: EpisodeRecord[]): EpisodeRecord[] {
  return episodes.filter((e) => e.outcome === 'failure');
}

/** Id generator re-exported for analysis record ids. */
export const failureAnalysisId = (): string => l1Id('fa');

/** Timestamped analysis envelope for persistence. */
export function analysisEnvelope(result: FailureAnalysisResult): { id: string; storedAt: string; result: FailureAnalysisResult } {
  return { id: l1Id('fa'), storedAt: nowIso(), result };
}
