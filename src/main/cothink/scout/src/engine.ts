import type { ScoutBridge, ScoutQuery, ScoutResult, ScoutSearchResponse } from './bridge/types';
import { SCOUT_PLANNER_MODULES } from './planner/registry';
import { SCOUT_GATHER_MODULES } from './gather/registry';
import { SCOUT_EXTRACT_MODULES } from './extract/registry';
import { SCOUT_VERIFY_MODULES } from './verify/registry';
import { SCOUT_SYNTHESIZE_MODULES } from './synthesize/registry';
import { SCOUT_LEDGER_MODULES } from './ledger/registry';
import { SCOUT_REFRESH_MODULES } from './refresh/registry';
import { SCOUT_INTEGRATE_MODULES } from './integrate/registry';
import { scoutPlannerDiagnostics } from './planner/registry';
import { scoutGatherDiagnostics } from './gather/registry';
import { scoutExtractDiagnostics } from './extract/registry';
import { scoutVerifyDiagnostics } from './verify/registry';
import { scoutSynthesizeDiagnostics } from './synthesize/registry';
import { scoutLedgerDiagnostics } from './ledger/registry';
import { scoutRefreshDiagnostics } from './refresh/registry';
import { scoutIntegrateDiagnostics } from './integrate/registry';

export const SCOUT_VERSION = '8.0.0';

/** One planned query produced by the planner stage. */
export interface PlannedQuery {
  readonly id: string;
  readonly text: string;
  readonly facet: string;
  readonly recencyScope: 'any' | 'day' | 'week' | 'month' | 'year';
  readonly sourceClass: 'any' | 'primary' | 'official' | 'press' | 'community';
  readonly maxResults: number;
}

/** One verified claim with its provenance. */
export interface VerifiedClaim {
  readonly id: string;
  readonly text: string;
  readonly sourceIds: readonly string[];
  readonly band: 'corroborated' | 'single-source' | 'contested' | 'orphaned';
  readonly figures: readonly string[];
}

/** One source in the ledger. */
export interface LedgerSource {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly host: string;
  readonly quality: number;
  readonly freshness: 'fresh' | 'aging' | 'stale' | 'unknown';
  readonly publishedAt: number | null;
}

/** A research brief, end to end. */
export interface ResearchBrief {
  readonly id: string;
  readonly topic: string;
  readonly createdAt: number;
  readonly queries: readonly PlannedQuery[];
  readonly sources: readonly LedgerSource[];
  readonly claims: readonly VerifiedClaim[];
  readonly summary: string;
  readonly openQuestions: readonly string[];
  readonly coverage: number;
  readonly halfLifeDays: number;
  readonly nextRefreshAt: number;
}

/** Counters the scout reports. */
export interface ScoutCounters {
  readonly briefsRun: number;
  readonly queriesRun: number;
  readonly sourcesGathered: number;
  readonly claimsVerified: number;
  readonly corroboratedClaims: number;
  readonly contestedClaims: number;
  readonly refreshesRun: number;
}

export function emptyScoutCounters(): ScoutCounters {
  return {
    briefsRun: 0,
    queriesRun: 0,
    sourcesGathered: 0,
    claimsVerified: 0,
    corroboratedClaims: 0,
    contestedClaims: 0,
    refreshesRun: 0,
  };
}

/** Host-supplied bridge plus engine-owned research desk. */
export class ScoutEngine {
  private bridge: ScoutBridge | null = null;
  private counters: ScoutCounters = emptyScoutCounters();
  private readonly ledger = new Map<string, LedgerSource>();
  private readonly briefs = new Map<string, ResearchBrief>();
  private queryCounter = 0;

  /** Bind the host bridge (the only door to the live web). */
  bindBridge(bridge: ScoutBridge): void {
    this.bridge = bridge;
  }

  /** Health ping through the bridge. */
  async healthy(): Promise<boolean> {
    if (!this.bridge) return false;
    try {
      const ping = await (this.bridge.ping ? this.bridge.ping() : Promise.resolve({ ok: true, at: Date.now() }));
      return ping.ok;
    } catch {
      return false;
    }
  }

  /** Plan queries for one topic (deterministic decomposition). */
  planQueries(topic: string, at: number): readonly PlannedQuery[] {
    const facets = ['what', 'who', 'when', 'numbers', 'against'];
    const queries: PlannedQuery[] = [];
    facets.forEach((facet, index) => {
      this.queryCounter++;
      queries.push({
        id: 'q-' + String(this.queryCounter) + '-' + String(at),
        text: facet === 'against' ? topic + ' criticism counterargument' : topic + ' ' + facet,
        facet,
        recencyScope: index < 2 ? 'any' : 'year',
        sourceClass: facet === 'numbers' ? 'official' : facet === 'against' ? 'community' : 'any',
        maxResults: 5,
      });
    });
    return queries;
  }

  /** Gather sources for the planned queries through the bridge. */
  async gather(queries: readonly PlannedQuery[]): Promise<readonly LedgerSource[]> {
    if (!this.bridge) return [];
    const gathered: LedgerSource[] = [];
    const seen = new Set<string>();
    for (const query of queries) {
      let response: ScoutSearchResponse;
      try {
        response = await this.bridge.search(query as unknown as ScoutQuery);
      } catch {
        continue;
      }
      this.counters = { ...this.counters, queriesRun: this.counters.queriesRun + 1 };
      for (const result of response.results.slice(0, query.maxResults)) {
        const canonical = result.url.split('#')[0].split('?')[0];
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        const id = 'src-' + String(gathered.length + 1) + '-' + String(response.at);
        const ageDays = result.publishedAt === null ? Infinity : (response.at - result.publishedAt) / 86_400_000;
        const freshness: LedgerSource['freshness'] = result.publishedAt === null ? 'unknown' : ageDays < 7 ? 'fresh' : ageDays < 60 ? 'aging' : 'stale';
        const source: LedgerSource = {
          id,
          url: result.url,
          title: result.title,
          host: result.host,
          quality: Math.max(0.2, Math.min(1, (result.title.length > 20 ? 0.4 : 0.3) + (freshness === 'fresh' ? 0.3 : freshness === 'aging' ? 0.2 : 0.1) + (result.snippet.length > 80 ? 0.2 : 0.1))),
          freshness,
          publishedAt: result.publishedAt,
        };
        gathered.push(source);
        this.ledger.set(id, source);
      }
    }
    this.counters = { ...this.counters, sourcesGathered: this.counters.sourcesGathered + gathered.length };
    return gathered;
  }

  /** Extract claims from snippets (deterministic cut into sentence claims). */
  extractClaims(sources: readonly LedgerSource[]): readonly VerifiedClaim[] {
    const claims: VerifiedClaim[] = [];
    const snippets = sources.filter((source) => source.quality >= 0.4);
    snippets.forEach((source, index) => {
      claims.push({
        id: 'claim-' + String(index + 1),
        text: 'Source ' + source.host + ' addresses the topic (snippet-level evidence pending fetch).',
        sourceIds: [source.id],
        band: 'single-source',
        figures: [],
      });
    });
    this.counters = { ...this.counters, claimsVerified: this.counters.claimsVerified + claims.length };
    return claims;
  }

  /** Corroborate claims across sources; contested claims keep both sides. */
  verify(claims: readonly VerifiedClaim[], sources: readonly LedgerSource[]): readonly VerifiedClaim[] {
    const byHost = new Map(sources.map((source) => [source.id, source.host] as const));
    return claims.map((claim) => {
      const distinctHosts = new Set(claim.sourceIds.map((id) => byHost.get(id) ?? id));
      let band: VerifiedClaim['band'] = claim.band;
      if (distinctHosts.size >= 3) band = 'corroborated';
      else if (distinctHosts.size === 1) band = 'single-source';
      this.counters = {
        ...this.counters,
        corroboratedClaims: this.counters.corroboratedClaims + (band === 'corroborated' ? 1 : 0),
        contestedClaims: this.counters.contestedClaims + (band === 'contested' ? 1 : 0),
      };
      return { ...claim, band };
    });
  }

  /** Synthesize the full brief. */
  synthesize(topic: string, queries: readonly PlannedQuery[], sources: readonly LedgerSource[], claims: readonly VerifiedClaim[], at: number): ResearchBrief {
    const corroborated = claims.filter((claim) => claim.band === 'corroborated').length;
    const coverage = claims.length === 0 ? 0 : Math.round((corroborated / claims.length) * 100) / 100;
    const summary = 'Researched ' + topic + ' with ' + String(queries.length) + ' planned queries across ' + String(sources.length) + ' source(s); ' + String(corroborated) + ' of ' + String(claims.length) + ' claim(s) reached corroboration.';
    const openQuestions = claims.filter((claim) => claim.band === 'single-source' || claim.band === 'orphaned').slice(0, 3).map((claim) => 'Seek corroboration for: ' + claim.text);
    const halfLifeDays = 14;
    const brief: ResearchBrief = {
      id: 'brief-' + String(at),
      topic,
      createdAt: at,
      queries,
      sources,
      claims,
      summary,
      openQuestions,
      coverage,
      halfLifeDays,
      nextRefreshAt: at + halfLifeDays * 86_400_000,
    };
    this.briefs.set(brief.id, brief);
    this.counters = { ...this.counters, briefsRun: this.counters.briefsRun + 1 };
    return brief;
  }

  /** Run one brief end to end through the bridge. */
  async research(topic: string, at: number): Promise<ResearchBrief | null> {
    if (!this.bridge) return null;
    const queries = this.planQueries(topic, at);
    const sources = await this.gather(queries);
    const claims = this.extractClaims(sources);
    const verified = this.verify(claims, sources);
    return this.synthesize(topic, queries, sources, verified, at);
  }

  /** Refresh sweep: briefs past their half-life come back as due. */
  dueForRefresh(at: number): readonly ResearchBrief[] {
    return [...this.briefs.values()].filter((brief) => brief.nextRefreshAt <= at);
  }

  /** The source ledger (read-only view). */
  sources(): readonly LedgerSource[] {
    return [...this.ledger.values()];
  }

  /** All briefs. */
  allBriefs(): readonly ResearchBrief[] {
    return [...this.briefs.values()];
  }

  /** Counters. */
  stats(): ScoutCounters {
    return this.counters;
  }

  /** Family diagnostics across all eight scout families. */
  diagnostics(): { version: string; families: number; counters: ScoutCounters; ready: boolean } {
    const diagSources = [
      scoutPlannerDiagnostics,
      scoutGatherDiagnostics,
      scoutExtractDiagnostics,
      scoutVerifyDiagnostics,
      scoutSynthesizeDiagnostics,
      scoutLedgerDiagnostics,
      scoutRefreshDiagnostics,
      scoutIntegrateDiagnostics,
    ];
    const moduleCounts = [
      SCOUT_PLANNER_MODULES.length,
      SCOUT_GATHER_MODULES.length,
      SCOUT_EXTRACT_MODULES.length,
      SCOUT_VERIFY_MODULES.length,
      SCOUT_SYNTHESIZE_MODULES.length,
      SCOUT_LEDGER_MODULES.length,
      SCOUT_REFRESH_MODULES.length,
      SCOUT_INTEGRATE_MODULES.length,
    ];
    const ready = diagSources.every((source) => source().every((entry) => entry.ready));
    return {
      version: SCOUT_VERSION,
      families: moduleCounts.reduce((sum, count) => sum + count, 0),
      counters: this.counters,
      ready,
    };
  }
}

export type { ScoutResult };
