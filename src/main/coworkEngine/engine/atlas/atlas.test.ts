// Behavioral tests for the atlas aggregation module.

import { describe, expect, it } from 'vitest';
import { createAtlasEngine } from './engine';
import { resolveAtlasConfig } from './config';
import { decodeTimelineCursor, encodeTimelineCursor, extractSummary } from './timeline';
import { fuzzyScore } from './palette';
import type { AtlasConfig } from './config';
import type { AtlasOptions, TimelineEnvelope } from './types';

function harness(config?: Partial<AtlasConfig>, facades?: AtlasOptions) {
  let t = 1_700_000_000_000;
  let n = 0;
  const now = (): number => {
    t += 1;
    return t;
  };
  const newId = (prefix: string): string => `${prefix}_test${String((n += 1)).padStart(4, '0')}`;
  const engine = createAtlasEngine({ now, newId, config, facades });
  return { engine, now, newId };
}

function envelope(seq: number, spec: Partial<TimelineEnvelope> & { readonly type: string }): TimelineEnvelope {
  return {
    id: `evt_${String(seq).padStart(6, '0')}`,
    seq,
    ts: 1_700_000_000_000 + seq * 1000,
    level: 'info',
    payload: {},
    ...spec,
  };
}

/* -------------------------------------------------------------------------- */
/* Palette                                                                    */
/* -------------------------------------------------------------------------- */

describe('atlas palette', () => {
  it('ranks label matches above keyword-only matches', () => {
    const { engine } = harness();
    const results = engine.palette.search({ query: 'timeline' });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.command.label.toLowerCase()).toContain('timeline');
    const writeOnly = engine.palette.search({ query: '', risk: 'write' });
    expect(writeOnly.length).toBeGreaterThan(0);
    expect(writeOnly.every((result) => result.command.risk === 'write')).toBe(true);
  });

  it('scores adjacency and word starts higher than scattered matches', () => {
    const tight = fuzzyScore('note', 'note');
    const loose = fuzzyScore('note', 'n....o....t....e');
    expect(tight).not.toBeNull();
    expect(loose).not.toBeNull();
    expect(tight?.score).toBeGreaterThan(loose?.score ?? 0);
    expect(fuzzyScore('zzz', 'note')).toBeNull();
  });

  it('floats recently dispatched commands to the top of empty queries', () => {
    const { engine } = harness();
    const result = engine.dispatch('atlas.palette.atlas.timeline', { limit: 10 });
    expect(result.ok).toBe(true);
    const recents = engine.palette.search({ query: '' });
    expect(recents[0]?.command.id).toBe('atlas.palette.atlas.timeline');
    expect(recents[0]?.score).toBe(1000);
  });

  it('defines and removes custom commands under a closed vocabulary', () => {
    const { engine } = harness();
    expect(engine.palette.defineCustomCommand({ label: 'X', kind: 'freeform.dance' }).ok).toBe(false);
    const defined = engine.palette.defineCustomCommand({
      label: 'Queue snapshot',
      kind: 'mission.list',
      keywords: ['queue'],
    });
    expect(defined.ok).toBe(true);
    if (defined.ok) {
      expect(engine.palette.search({ query: 'queue' }).some((r) => r.command.id === defined.value.id)).toBe(true);
      expect(engine.palette.removeCustomCommand(defined.value.id)).toBe(true);
    }
    expect(engine.palette.removeCustomCommand('atlas.palette.mission.list')).toBe(false);
  });

  it('enforces the custom-command cap', () => {
    const { engine } = harness({ paletteMaxCustomCommands: 2 });
    expect(engine.palette.defineCustomCommand({ label: 'One', kind: 'mission.list' }).ok).toBe(true);
    expect(engine.palette.defineCustomCommand({ label: 'Two', kind: 'mission.list' }).ok).toBe(true);
    expect(engine.palette.defineCustomCommand({ label: 'Three', kind: 'mission.list' }).ok).toBe(false);
  });

  it('answers honestly for engine-writing and unknown commands', () => {
    const { engine } = harness();
    expect(engine.dispatch('atlas.palette.atlas.dashboard').ok).toBe(true);
    const submit = engine.dispatch('atlas.palette.mission.submit');
    expect(submit.ok).toBe(false);
    expect(submit.code).toBe('not_routable');
    const missing = engine.dispatch('atlas.palette.does.not.exist');
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('not_found');
  });

  it('routes pinned-item and note commands through the services', () => {
    const { engine } = harness();
    const added = engine.dispatch('atlas.palette.atlas.pin.add', {
      op: 'add',
      kind: 'mission',
      targetId: 'msn_1',
      label: 'The leak',
    });
    expect(added.ok).toBe(true);
    const listed = engine.dispatch('atlas.palette.atlas.pin.list');
    expect(listed.ok).toBe(true);
    const created = engine.dispatch('atlas.palette.atlas.note.create', { op: 'create', title: 'Runbook' });
    expect(created.ok).toBe(true);
    const searched = engine.dispatch('atlas.palette.atlas.note.search', { op: 'search', query: 'runbook' });
    expect(searched.ok).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Onboarding                                                                 */
/* -------------------------------------------------------------------------- */

describe('atlas onboarding', () => {
  it('marks engine_booted at construction and gates later steps', () => {
    const { engine } = harness();
    const state = engine.onboarding.refresh();
    expect(state.steps[0]?.state).toBe('done');
    expect(state.steps[0]?.via).toBe('evidence');
    expect(state.steps[1]?.state).toBe('open');
    expect(state.steps[2]?.state).toBe('locked');
    expect(engine.onboarding.advance('first_mission').ok).toBe(false);
    const advanced = engine.onboarding.advance('agent_ready');
    expect(advanced.ok).toBe(true);
    if (advanced.ok) expect(advanced.value.steps[1]?.via).toBe('manual');
  });

  it('completes steps from facade evidence and never regresses', () => {
    const facades: AtlasOptions = {
      agent: { status: () => ({ state: 'idle', queueDepth: 0 }) },
      missions: {
        list: () => [{ id: 'msn_1', status: 'queued', goal: { text: 'go' }, createdAt: 1 }],
      },
    };
    const { engine } = harness(undefined, facades);
    const state = engine.onboarding.refresh();
    expect(state.steps[1]?.state).toBe('done');
    expect(state.steps[1]?.via).toBe('evidence');
    expect(state.steps[2]?.state).toBe('done');
    expect(state.progress).toBeGreaterThan(0.4);
  });

  it('treats skip as terminal and advances the gate', () => {
    const { engine } = harness();
    const skipped = engine.onboarding.skip('agent_ready');
    expect(skipped.ok).toBe(true);
    if (skipped.ok) expect(skipped.value.steps[1]?.state).toBe('skipped');
    expect(engine.onboarding.skip('agent_ready').ok).toBe(false);
    expect(engine.onboarding.refresh().steps[2]?.state).toBe('open');
  });

  it('uses bus evidence for recovery and re-arms on reset', () => {
    const { engine } = harness();
    expect(engine.onboarding.refresh().steps[4]?.state).toBe('locked');
    engine.onboarding.skip('agent_ready');
    engine.onboarding.skip('first_mission');
    engine.onboarding.skip('first_approval');
    engine.observe('mission.recovered');
    expect(engine.onboarding.refresh().steps[4]?.state).toBe('done');
    const reset = engine.onboarding.reset();
    expect(reset.steps[0]?.state).toBe('done');
    expect(reset.steps[1]?.state).toBe('open');
    expect(reset.steps[4]?.state).toBe('locked');
    engine.onboarding.skip('agent_ready');
    engine.onboarding.skip('first_mission');
    engine.onboarding.skip('first_approval');
    expect(engine.onboarding.refresh().steps[4]?.state).toBe('done');
  });

  it('contains throwing facades without failing the checklist', () => {
    const facades: AtlasOptions = {
      agent: {
        status: () => {
          throw new Error('facade down');
        },
      },
    };
    const { engine } = harness(undefined, facades);
    expect(engine.onboarding.refresh().steps[1]?.state).toBe('open');
  });
});

/* -------------------------------------------------------------------------- */
/* Pins and notes                                                             */
/* -------------------------------------------------------------------------- */

describe('atlas pins and notes', () => {
  it('dedupes pins, caps per kind, counts, and removes by target', () => {
    const { engine } = harness({ pinsMaxPerKind: 2 });
    expect(engine.pins.add({ kind: 'mission', targetId: 'msn_1', label: 'The leak' }).ok).toBe(true);
    expect(engine.pins.add({ kind: 'mission', targetId: 'msn_1' }).ok).toBe(false);
    expect(engine.pins.add({ kind: 'agent', targetId: 'agt_1' }).ok).toBe(true);
    expect(engine.pins.add({ kind: 'mission', targetId: 'msn_2' }).ok).toBe(true);
    expect(engine.pins.add({ kind: 'mission', targetId: 'msn_3' }).ok).toBe(false);
    expect(engine.pins.counts()).toEqual({ mission: 2, agent: 1, artifact: 0 });
    expect(engine.pins.removeByTarget('mission', 'msn_1').ok).toBe(true);
    expect(engine.pins.removeByTarget('mission', 'msn_1').ok).toBe(false);
  });

  it('orders pins by descending order', () => {
    const { engine } = harness();
    engine.pins.add({ kind: 'artifact', targetId: 'art_a', order: 1 });
    engine.pins.add({ kind: 'artifact', targetId: 'art_b', order: 9 });
    expect(engine.pins.list('artifact').map((pin) => pin.targetId)).toEqual(['art_b', 'art_a']);
  });

  it('round-trips notes through create, update, search, pin and remove', () => {
    const { engine } = harness();
    const created = engine.notes.create({
      title: 'Runbook idea',
      body: 'check the fuse box first',
      tags: ['ops', 'idea'],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(engine.notes.update(created.value.id, { pinned: true, body: 'check the fuse box, then the main' }).ok).toBe(true);
    const found = engine.notes.search({ query: 'fuse' });
    expect(found).toHaveLength(1);
    expect(found[0]?.pinned).toBe(true);
    expect(engine.notes.search({ tag: 'ops' })).toHaveLength(1);
    expect(engine.notes.remove(created.value.id).ok).toBe(true);
  });

  it('fails oversized note bodies instead of truncating', () => {
    const { engine } = harness({ noteMaxBodyBytes: 1024 });
    const created = engine.notes.create({ title: 'Big', body: 'x'.repeat(2000) });
    expect(created.ok).toBe(false);
    expect(engine.notes.count()).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Timeline                                                                   */
/* -------------------------------------------------------------------------- */

describe('atlas timeline', () => {
  it('dedupes by envelope id and skips trace rows', () => {
    const { engine } = harness();
    engine.ingest(envelope(1, { type: 'mission.created', payload: { data: { text: 'Find the leak' } } }));
    expect(engine.ingest(envelope(2, { type: 'metric.sample', level: 'trace' }))).toBe(false);
    expect(engine.ingest(envelope(1, { type: 'mission.created', payload: { data: { text: 'Find the leak' } } }))).toBe(false);
    const page = engine.timeline.page();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.summary).toBe('Find the leak');
    expect(page.headSeq).toBe(1);
  });

  it('paginates newest-first with an opaque cursor', () => {
    const { engine } = harness();
    for (let seq = 1; seq <= 5; seq += 1) {
      engine.ingest(envelope(seq, { type: 'step.completed', payload: { data: { text: `step ${seq}` } } }));
    }
    const first = engine.timeline.page({ limit: 2 });
    expect(first.items.map((entry) => entry.seq)).toEqual([5, 4]);
    expect(first.hasMore).toBe(true);
    const second = engine.timeline.page({ limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.items.map((entry) => entry.seq)).toEqual([3, 2]);
    expect(() => engine.timeline.page({ cursor: 'garbage' })).toThrow(/cursor/);
  });

  it('filters by type prefix, mission, minimum level and free text', () => {
    const { engine } = harness();
    engine.ingest(envelope(1, { type: 'mission.created', missionId: 'msn_a', payload: { data: { text: 'ship it' } } }));
    engine.ingest(envelope(2, { type: 'approval.requested', missionId: 'msn_a', level: 'warning', payload: { data: { text: 'risky tool' } } }));
    engine.ingest(envelope(3, { type: 'agent.state_changed', agentId: 'agt_1', payload: { data: { text: 'working' } } }));
    expect(engine.timeline.page({ filter: { typePrefixes: ['mission.', 'approval.'] } }).items).toHaveLength(2);
    expect(engine.timeline.page({ filter: { missionId: 'msn_a' } }).items).toHaveLength(2);
    const byLevel = engine.timeline.page({ filter: { minLevel: 'warning' } });
    expect(byLevel.items).toHaveLength(1);
    expect(byLevel.items[0]?.type).toBe('approval.requested');
    expect(engine.timeline.page({ filter: { search: 'ship' } }).items).toHaveLength(1);
  });

  it('backfills from an injected history seam', () => {
    const { engine } = harness();
    const history = {
      since: () => [
        envelope(1, { type: 'system.boot', payload: { data: { engineVersion: '2.0.0' } } }),
        envelope(2, { type: 'mission.created', payload: { data: { text: 'pre-boot' } } }),
      ],
    };
    expect(engine.backfill(history)).toBe(2);
    expect(engine.timeline.page().items).toHaveLength(2);
    expect(engine.backfill(history)).toBe(0);
  });

  it('extracts readable summaries and round-trips cursors', () => {
    expect(extractSummary('x.y', { data: { text: 'hello' } })).toBe('hello');
    expect(extractSummary('x.y', { message: 'oops', other: 1 })).toBe('oops');
    expect(extractSummary('x.y', { a: 1, b: 2 })).toBe('x.y (a, b)');
    const encoded = encodeTimelineCursor(42);
    expect(decodeTimelineCursor(encoded)).toEqual({ ok: true, seq: 42 });
    expect(decodeTimelineCursor('bad').ok).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Dashboard and config                                                       */
/* -------------------------------------------------------------------------- */

describe('atlas dashboard and config', () => {
  it('degrades honestly with no facades while keeping the timeline section', () => {
    const { engine, now } = harness();
    const snapshot = engine.dashboard.snapshot(now());
    expect(snapshot.missions.available).toBe(false);
    expect(snapshot.missions.reason).toBe('missions_facade_absent');
    expect(snapshot.missions.data).toBeNull();
    expect(snapshot.agent.available).toBe(false);
    expect(snapshot.timeline.available).toBe(true);
  });

  it('aggregates real numbers when facades are wired', () => {
    const facades: AtlasOptions = {
      missions: {
        list: () => [
          { id: 'msn_1', status: 'executing', goal: { text: 'a' }, createdAt: 1 },
          { id: 'msn_2', status: 'queued', goal: { text: 'b' }, createdAt: 2 },
          { id: 'msn_3', status: 'completed', goal: { text: 'c' }, createdAt: 3 },
        ],
      },
      agent: { status: () => ({ state: 'working', queueDepth: 2 }) },
      approvals: {
        list: () => [{ id: 'apr_1', status: 'pending', createdAt: 1 }],
        stats: () => ({ pending: 1, approved24h: 2, denied24h: 0, expired24h: 0 }),
      },
      spend: { totalUsd: () => 1.25, todayUsd: () => 0.5 },
      isolation: () => ({
        platform: 'linux',
        kind: 'bubblewrap',
        kernelEnforced: true,
        limitations: [],
        probedAt: 1,
      }),
    };
    const { engine, now } = harness(undefined, facades);
    const snapshot = engine.dashboard.snapshot(now());
    expect(snapshot.missions.data?.active).toBe(2);
    expect(snapshot.missions.data?.total).toBe(3);
    expect(snapshot.agent.data?.queueDepth).toBe(2);
    expect(snapshot.approvals.data?.pending).toBe(1);
    expect(snapshot.spend.data?.totalUsd).toBe(1.25);
    expect(snapshot.isolation.data?.kernelEnforced).toBe(true);
  });

  it('keeps a throwing facade from blanking other sections', () => {
    const facades: AtlasOptions = {
      missions: {
        list: () => {
          throw new Error('simulated facade crash');
        },
      },
    };
    const { engine, now } = harness(undefined, facades);
    const snapshot = engine.dashboard.snapshot(now());
    expect(snapshot.missions.available).toBe(false);
    expect(snapshot.missions.reason?.startsWith('error:')).toBe(true);
    expect(snapshot.timeline.available).toBe(true);
  });

  it('clamps configuration overrides into safe ranges', () => {
    const config = resolveAtlasConfig({ timelinePageLimit: 0, paletteMaxResults: 999, notesMaxRows: -5 });
    expect(config.timelinePageLimit).toBe(1);
    expect(config.paletteMaxResults).toBe(100);
    expect(config.notesMaxRows).toBe(10);
    expect(config.maxTimelinePageLimit).toBe(200);
  });
});
