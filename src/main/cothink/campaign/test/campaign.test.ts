import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_EXPANDED2_COUNT,
  CAMPAIGN_EXPANDED_COUNT,
  CAMPAIGN_EXPANDED_MODULES,
  CAMPAIGN_VERSION,
  CampaignEngine,
  campaignExpanded2Diagnostics,
  campaignExpandedDiagnostics,
  campaignModuleCatalog,
  depsDiagnostics,
  expandedInstances,
  findExpandedModule,
  forecastDiagnostics,
  journalDiagnostics,
  recoverDiagnostics,
  rollupDiagnostics,
  stakesDiagnostics,
  treeDiagnostics,
} from '@co-think/campaign';
import { CoreArcModule, coreArcConstants, coreArcDiagnostics } from '../src/expanded/core-arc';
import { milestoneFanDecompose, milestoneFanRollUp, milestoneFanVerify } from '../src/tree/milestone-fan';

const AT = 1_760_000_000_000;
const DAY = 86_400_000;

describe('campaign decomposition', () => {
  it('opens campaigns with the right tree width for each scale', () => {
    const engine = new CampaignEngine();
    const week = engine.open('Ship feature', 'week', AT + 7 * DAY, 10, AT);
    expect(week.milestones).toHaveLength(4);
    expect(week.milestones.every((node) => node.progress === 0)).toBe(true);
    expect(week.patternId).toBe('milestone-fan');
    expect(week.objective).toBe('Ship feature');
    expect(engine.open('m', 'month', AT + 30 * DAY, 10, AT).milestones).toHaveLength(6);
    const quarter = engine.open('q', 'quarter', AT + 90 * DAY, 10, AT);
    expect(quarter.milestones.length).toBeGreaterThanOrEqual(2);
    expect(quarter.milestones.length).toBeLessThanOrEqual(9);
  });

  it('supports the risky-first decomposition pattern', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Risky launch', 'week', AT + 7 * DAY, 10, AT, 'risky-first');
    expect(campaign.patternId).toBe('risky-first');
    expect(campaign.milestones.length).toBeGreaterThan(0);
  });

  it('decomposes, rolls up, and verifies a milestone fan directly', () => {
    const nodes = milestoneFanDecompose({ id: 'obj-1', title: 'Goal', at: AT }, 4, AT);
    expect(nodes).toHaveLength(4);
    expect(nodes[0].id).toBe('milestone-fan-node-1');
    expect(nodes[0].title).toContain('Goal');
    expect(nodes.every((node) => node.spoonCost > 0)).toBe(true);
    const milestones = nodes.map((node, index) => ({
      id: node.id,
      title: node.title,
      spoonCost: node.spoonCost,
      progress: index === 0 ? 1 : 0,
    }));
    expect(milestoneFanRollUp(milestones)).toBeGreaterThan(0);
    expect(milestoneFanRollUp([])).toBe(0);
    expect(milestoneFanVerify(milestones)).toEqual([]);
  });
});

describe('campaign progress and journal', () => {
  it('advances progress with clamping and rolls it up by spoon cost', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Ship', 'week', AT + 7 * DAY, 10, AT);
    const milestoneId = campaign.milestones[0].id;
    const first = engine.progress(campaign.id, milestoneId, 0.5);
    expect(first).toBeGreaterThan(0);
    const full = engine.progress(campaign.id, milestoneId, 10);
    expect(full).toBeGreaterThanOrEqual(first!);
    expect(engine.progress(campaign.id, milestoneId, -10)).toBeGreaterThanOrEqual(0);
    expect(engine.progress('missing', milestoneId, 0.1)).toBeNull();
    expect(engine.progress(campaign.id, 'missing-step', 0.1)).toBeNull();
  });

  it('writes checkpoints and keeps the truth row honest', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Ship', 'week', AT + 7 * DAY, 10, AT);
    expect(engine.journalHonest(campaign.id)).toBe(true);
    const row = engine.checkpoint(campaign.id, 'step-1', 'resume here', 'hash-1', AT);
    expect(row).not.toBeNull();
    expect(row!.currentStep).toBe('step-1');
    expect(row!.checkpointRef).toContain('chk-1');
    expect(campaign.checkpoints).toHaveLength(1);
    expect(campaign.truthRow).not.toBeNull();
    expect(engine.journalHonest(campaign.id)).toBe(true);
    expect(engine.checkpoint('missing', 'step', 'note', 'hash', AT)).toBeNull();
    expect(engine.journalHonest('missing')).toBeNull();
  });
});

describe('campaign forecasts and reviews', () => {
  it('computes a pace forecast from remaining spoons and deadline', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Ship', 'week', AT + 7 * DAY, 2, AT);
    const forecast = engine.forecast(campaign.id, AT);
    expect(forecast).not.toBeNull();
    expect(typeof forecast!.band).toBe('string');
    expect(forecast!.requiredWeeklySpoons).toBeGreaterThanOrEqual(0);
    expect(forecast!.lines.length).toBeGreaterThan(0);
    expect(engine.forecast('missing', AT)).toBeNull();
  });

  it('produces weekly review and risk-register lines', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Ship', 'week', AT + 7 * DAY, 10, AT);
    const review = engine.review(campaign.id, AT);
    expect(review).not.toBeNull();
    expect(review!.length).toBeGreaterThan(0);
    expect(review!.some((line) => line.includes('at'))).toBe(true);
    const risks = engine.risks(campaign.id, AT);
    expect(risks).not.toBeNull();
    expect(risks!.length).toBeGreaterThan(0);
    expect(engine.review('missing', AT)).toBeNull();
    expect(engine.risks('missing', AT)).toBeNull();
  });

  it('triages a stalled campaign differently from one on rhythm', () => {
    const engine = new CampaignEngine();
    const campaign = engine.open('Ship', 'week', AT + 7 * DAY, 10, AT);
    const onRhythm = engine.triage(campaign.id, AT);
    const stalled = engine.triage(campaign.id, AT + 8 * DAY);
    expect(onRhythm).not.toBeNull();
    expect(stalled).not.toBeNull();
    expect(onRhythm).not.toEqual(stalled);
    expect(engine.triage('missing', AT)).toBeNull();
  });
});

describe('campaign facade and registries', () => {
  it('tracks active campaigns and family diagnostics', () => {
    const engine = new CampaignEngine();
    expect(engine.active()).toHaveLength(0);
    engine.open('a', 'week', AT, 10, AT);
    engine.open('b', 'month', AT, 10, AT);
    expect(engine.active()).toHaveLength(2);
    const diag = engine.diagnostics();
    expect(diag.version).toBe(CAMPAIGN_VERSION);
    expect(diag.campaigns).toBe(2);
    expect(diag.families).toBeGreaterThan(0);
  });

  it('publishes the full family catalog with ready diagnostics', () => {
    const catalog = campaignModuleCatalog();
    expect(catalog.map((family) => family.family)).toEqual([
      'tree',
      'deps',
      'journal',
      'forecast',
      'rollup',
      'recover',
      'stakes',
    ]);
    expect(catalog.every((family) => family.modules.length > 0)).toBe(true);
    const all = [
      ...treeDiagnostics(),
      ...depsDiagnostics(),
      ...journalDiagnostics(),
      ...forecastDiagnostics(),
      ...rollupDiagnostics(),
      ...recoverDiagnostics(),
      ...stakesDiagnostics(),
    ];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((entry) => (entry as { ready: boolean }).ready)).toBe(true);
  });

  it('ships both expanded registries and resolves modules by id', () => {
    expect(CAMPAIGN_EXPANDED_MODULES).toHaveLength(240);
    expect(CAMPAIGN_EXPANDED_COUNT).toBe(240);
    expect(CAMPAIGN_EXPANDED2_COUNT).toBe(480);
    expect(expandedInstances()).toHaveLength(240);
    expect(findExpandedModule('core-arc')).not.toBeNull();
    expect(findExpandedModule('missing')).toBeNull();
    expect(campaignExpandedDiagnostics()).toHaveLength(240);
    expect(campaignExpanded2Diagnostics()).toHaveLength(480);
    expect(campaignExpandedDiagnostics().every((entry) => entry.ready)).toBe(true);
  });

  it('runs a concrete expanded module as a stateful detector', () => {
    const module = new CoreArcModule();
    expect(module.id).toBe('core-arc');
    expect(coreArcConstants.windowSize).toBe(7);
    expect(module.quiet(AT)).toBe(true);
    const report = module.evaluate({ id: 'sig-1', at: AT, source: 'lane', magnitude: 2, ok: true }, AT);
    expect(report.score).toBeGreaterThanOrEqual(0);
    expect(report.score).toBeLessThanOrEqual(1);
    expect(report.fired).toBe(false);
    expect(module.stats().evaluations).toBe(1);
    expect(coreArcDiagnostics().ready).toBe(true);
    module.reset();
    expect(module.stats().evaluations).toBe(0);
    expect(module.recent()).toEqual([]);
  });
});
