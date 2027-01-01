import { describe, expect, it } from 'vitest';
import {
  SCOUT_EXPANDED2_COUNT,
  SCOUT_EXPANDED_COUNT,
  SCOUT_EXPANDED_MODULES,
  SCOUT_GATHER_MODULES,
  SCOUT_PLANNER_MODULES,
  SCOUT_VERSION,
  ScoutEngine,
  emptyScoutCounters,
  expandedInstances,
  findExpandedModule,
  scoutExpanded2Diagnostics,
  scoutExpandedDiagnostics,
  scoutGatherDiagnostics,
  scoutPlannerDiagnostics,
  type LedgerSource,
  type PlannedQuery,
  type ScoutBridge,
  type ScoutResult,
  type VerifiedClaim,
} from '@co-think/scout';
import { CoreReconModule, coreReconConstants, coreReconDiagnostics } from '../src/expanded/core-recon';
import { facetSplitRun } from '../src/planner/facet-split';

const AT = 1_760_000_000_000;
const DAY = 86_400_000;

function result(url: string, overrides: Partial<ScoutResult> = {}): ScoutResult {
  return {
    url,
    title: 'A sufficiently detailed title for quality scoring',
    snippet: 'x'.repeat(100),
    publishedAt: AT - 2 * DAY,
    host: new URL(url).host,
    ...overrides,
  };
}

function bridge(map: Record<string, ScoutResult[]> = {}, at = AT, pingOk = true): ScoutBridge {
  return {
    search: async (query) => ({ queryId: query.id, results: map[query.text] ?? [], at }),
    ping: async () => ({ ok: pingOk, at }),
  };
}

const queries: PlannedQuery[] = [
  { id: 'q1', text: 'topic what', facet: 'what', recencyScope: 'any', sourceClass: 'any', maxResults: 3 },
  { id: 'q2', text: 'topic who', facet: 'who', recencyScope: 'any', sourceClass: 'any', maxResults: 3 },
];

describe('scout planning', () => {
  it('decomposes a topic into five stable facets with distinct ids', () => {
    const engine = new ScoutEngine();
    const first = engine.planQueries('solar panels', AT);
    expect(first.map((q) => q.facet)).toEqual(['what', 'who', 'when', 'numbers', 'against']);
    expect(first.every((q) => q.maxResults === 5)).toBe(true);
    expect(first[3].sourceClass).toBe('official');
    expect(first[4].sourceClass).toBe('community');
    expect(first[4].text).toContain('criticism');
    expect(new Set(first.map((q) => q.id)).size).toBe(5);
    const second = engine.planQueries('solar panels', AT);
    expect(second[0].id).not.toBe(first[0].id);
  });

  it('runs a real planner module over inputs', () => {
    const report = facetSplitRun({ items: ['a', 'b'], at: AT }, AT);
    expect(report.moduleId).toBe('facet-split');
    expect(report.lines[0]).toContain('2 item(s) considered.');
    expect(report.lines).toContain('- a');
    expect(report.lines.at(-1)).toContain('Method:');
    expect(report.at).toBe(AT);
  });
});

describe('scout gathering and ledger', () => {
  it('canonicalizes URLs, dedupes sources, scores freshness, and updates counters', async () => {
    const engine = new ScoutEngine();
    engine.bindBridge(
      bridge({
        'topic what': [
          result('https://alpha.com/story?utm=1'),
          result('https://alpha.com/story#section'),
          result('https://beta.com/other'),
        ],
        'topic who': [result('https://gamma.com/who', { publishedAt: AT - 100 * DAY })],
      }),
    );
    const sources = await engine.gather(queries);
    expect(sources).toHaveLength(3);
    expect(new Set(sources.map((s) => s.host))).toEqual(new Set(['alpha.com', 'beta.com', 'gamma.com']));
    expect(sources.every((s) => s.quality >= 0.2 && s.quality <= 1)).toBe(true);
    expect(sources.find((s) => s.host === 'gamma.com')?.freshness).toBe('stale');
    expect(sources.find((s) => s.host === 'alpha.com')?.freshness).toBe('fresh');
    expect(engine.stats().queriesRun).toBe(2);
    expect(engine.stats().sourcesGathered).toBe(3);
    expect(engine.sources()).toHaveLength(3);
  });

  it('is a no-op without a bound bridge', async () => {
    const engine = new ScoutEngine();
    expect(await engine.gather(queries)).toEqual([]);
    expect(engine.stats().queriesRun).toBe(0);
  });
});

describe('scout claim pipeline', () => {
  const source = (id: string, host: string): LedgerSource => ({
    id,
    url: 'https://' + host + '/x',
    title: 'x',
    host,
    quality: 0.9,
    freshness: 'fresh',
    publishedAt: AT,
  });

  it('extracts claims only from sources above the quality floor', () => {
    const engine = new ScoutEngine();
    const low: LedgerSource = { ...source('s-low', 'low.com'), quality: 0.2 };
    const claims = engine.extractClaims([low, source('s-high', 'high.com')]);
    expect(claims).toHaveLength(1);
    expect(claims[0].sourceIds).toEqual(['s-high']);
    expect(claims[0].band).toBe('single-source');
    expect(engine.stats().claimsVerified).toBe(1);
  });

  it('corroborates across three hosts and preserves contested claims', () => {
    const engine = new ScoutEngine();
    const sources = [source('s1', 'a.com'), source('s2', 'b.com'), source('s3', 'c.com')];
    const claims: VerifiedClaim[] = [
      { id: 'c1', text: 'x', sourceIds: ['s1', 's2', 's3'], band: 'single-source', figures: [] },
      { id: 'c2', text: 'y', sourceIds: ['s1', 's2'], band: 'contested', figures: [] },
      { id: 'c3', text: 'z', sourceIds: ['s1'], band: 'orphaned', figures: [] },
    ];
    const verified = engine.verify(claims, sources);
    expect(verified.map((c) => c.band)).toEqual(['corroborated', 'contested', 'single-source']);
    expect(engine.stats().corroboratedClaims).toBe(1);
    expect(engine.stats().contestedClaims).toBe(1);
  });

  it('synthesizes coverage, summary, open questions, and the refresh horizon', () => {
    const engine = new ScoutEngine();
    const claims: VerifiedClaim[] = [
      { id: 'c1', text: 'strong', sourceIds: ['s1'], band: 'corroborated', figures: [] },
      { id: 'c2', text: 'weak', sourceIds: ['s2'], band: 'single-source', figures: [] },
      { id: 'c3', text: 'lonely', sourceIds: ['s3'], band: 'orphaned', figures: [] },
    ];
    const brief = engine.synthesize('topic', queries, [], claims, AT);
    expect(brief.coverage).toBeCloseTo(0.33, 2);
    expect(brief.summary).toContain('Researched topic with 2 planned queries');
    expect(brief.openQuestions).toHaveLength(2);
    expect(brief.halfLifeDays).toBe(14);
    expect(brief.nextRefreshAt).toBe(AT + 14 * DAY);
    expect(engine.allBriefs()).toHaveLength(1);
    expect(engine.stats().briefsRun).toBe(1);
  });
});

describe('scout facade end to end', () => {
  it('runs a full brief and schedules it for refresh', async () => {
    const engine = new ScoutEngine();
    const texts = ['solar what', 'solar who', 'solar when', 'solar numbers', 'solar criticism counterargument'];
    const map = Object.fromEntries(texts.map((text, i) => [text, [result('https://host' + i + '.com/a')]]));
    engine.bindBridge(bridge(map));
    const brief = await engine.research('solar', AT);
    expect(brief).not.toBeNull();
    expect(brief!.queries).toHaveLength(5);
    expect(brief!.sources).toHaveLength(5);
    expect(brief!.claims).toHaveLength(5);
    expect(brief!.coverage).toBe(0);
    expect(engine.stats().queriesRun).toBe(5);
    expect(engine.allBriefs()).toHaveLength(1);
  });

  it('reports due briefs only after their half-life', async () => {
    const engine = new ScoutEngine();
    const texts = ['solar what', 'solar who', 'solar when', 'solar numbers', 'solar criticism counterargument'];
    engine.bindBridge(
      bridge(Object.fromEntries(texts.map((text, i) => [text, [result('https://h' + i + '.com/a')]]))),
    );
    await engine.research('solar', AT);
    expect(engine.dueForRefresh(AT)).toHaveLength(0);
    expect(engine.dueForRefresh(AT + 14 * DAY - 1)).toHaveLength(0);
    expect(engine.dueForRefresh(AT + 14 * DAY)).toHaveLength(1);
  });

  it('reports health through the injected bridge only', async () => {
    const engine = new ScoutEngine();
    expect(await engine.healthy()).toBe(false);
    engine.bindBridge(bridge({}, AT, true));
    expect(await engine.healthy()).toBe(true);
    engine.bindBridge(bridge({}, AT, false));
    expect(await engine.healthy()).toBe(false);
    engine.bindBridge({
      search: async () => ({ queryId: 'q', results: [], at: AT }),
      ping: async () => {
        throw new Error('unreachable');
      },
    });
    expect(await engine.healthy()).toBe(false);
  });

  it('reports version, family totals, and readiness', () => {
    const engine = new ScoutEngine();
    const diag = engine.diagnostics();
    expect(diag.version).toBe(SCOUT_VERSION);
    expect(diag.ready).toBe(true);
    expect(diag.families).toBeGreaterThan(0);
    expect(diag.counters).toEqual(emptyScoutCounters());
  });
});

describe('scout registries', () => {
  it('ships the documented family catalogs with ready diagnostics', () => {
    expect(SCOUT_PLANNER_MODULES).toHaveLength(10);
    expect(SCOUT_GATHER_MODULES).toHaveLength(10);
    expect(scoutPlannerDiagnostics().every((entry) => entry.ready)).toBe(true);
    expect(scoutGatherDiagnostics().every((entry) => entry.ready)).toBe(true);
  });

  it('ships both expanded registries and resolves modules by id', () => {
    expect(SCOUT_EXPANDED_MODULES).toHaveLength(240);
    expect(SCOUT_EXPANDED_COUNT).toBe(240);
    expect(SCOUT_EXPANDED2_COUNT).toBe(480);
    const instances = expandedInstances();
    expect(instances).toHaveLength(240);
    expect(instances.every((instance) => instance.id.length > 0)).toBe(true);
    expect(findExpandedModule('core-recon')).not.toBeNull();
    expect(findExpandedModule('does-not-exist')).toBeNull();
    expect(scoutExpandedDiagnostics()).toHaveLength(240);
    expect(scoutExpanded2Diagnostics()).toHaveLength(480);
    expect(scoutExpandedDiagnostics().every((entry) => entry.ready)).toBe(true);
  });

  it('runs a concrete expanded module as a stateful detector', () => {
    const module = new CoreReconModule();
    expect(module.id).toBe('core-recon');
    expect(coreReconConstants.windowSize).toBe(8);
    expect(module.quiet(AT)).toBe(true);
    const first = module.evaluate({ id: 'sig-1', at: AT, source: 'web', magnitude: 1, ok: true }, AT);
    expect(first.score).toBeGreaterThanOrEqual(0);
    expect(first.score).toBeLessThanOrEqual(1);
    expect(first.fired).toBe(false);
    expect(module.stats().evaluations).toBe(1);
    expect(coreReconDiagnostics().ready).toBe(true);
    module.reset();
    expect(module.stats().evaluations).toBe(0);
    expect(module.recent()).toEqual([]);
  });
});
