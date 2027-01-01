/**
 * RSIRALS self-evolution stage — deterministic suites.
 * One fake clock drives everything; the store is pointed at a throwaway file.
 * Pinned: harvester signals, distiller caps, updater bounds, guard reverts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import {
  OutcomeHarvester,
  groundTruthFor,
  signalFromTaskEvent
} from './episodeHarvester';
import { distillEpisodes, confidenceFor, decayedConfidence } from './lessonDistiller';
import { proposeTuning, activeLessons, DEFAULT_TUNING, sanitizeTuning } from './strategyUpdater';
import { RegressionGuard, evaluateGoldenSet, goldenPassRate, GOLDEN_CASES } from './regressionGuard';
import { SelfEvolutionStage } from './evolutionStage';
import { learnedPanelSync, setEvolutionFileForTests } from './evolutionStore';
import { EVOLUTION_LIMITS } from './types';
import type { Episode, LearnedLesson, SubstrateTuning } from './types';
import { RsiralsEngine } from '../rsiralsEngine';

const DAY = 86_400_000;

let clock = 1_700_000_000_000;
const now = () => clock;

const testFile = join(tmpdir(), `rsirals-evolution-test-${process.pid}.json`);

function episode(overrides: Partial<Episode> & Pick<Episode, 'episodeId' | 'kind' | 'subject' | 'evidence'>): Episode {
  const groundTruth = groundTruthFor(overrides.kind);
  return {
    id: `${overrides.episodeId}:${overrides.kind}`,
    at: clock,
    groundTruth,
    ...overrides
  } as Episode;
}

function lesson(overrides: Partial<LearnedLesson> & Pick<LearnedLesson, 'id' | 'kind' | 'text'>): LearnedLesson {
  return {
    groundTruth: overrides.kind === 'prefer' ? 'success' : overrides.kind === 'calibrate' ? 'divergence' : 'failure',
    evidence: ['measured fact'],
    confidence: confidenceFor(overrides.kind, 2),
    sightings: 2,
    createdAt: clock,
    lastReinforcedAt: clock,
    enabled: true,
    suspendedByGuard: false,
    ...overrides
  } as LearnedLesson;
}

beforeEach(() => {
  clock = 1_700_000_000_000;
  rmSync(testFile, { force: true });
  setEvolutionFileForTests(testFile);
});

afterEach(() => {
  setEvolutionFileForTests(null);
  rmSync(testFile, { force: true });
});

/* ------------------------------------------------------------------ *
 * 1. Outcome harvester signals
 * ------------------------------------------------------------------ */

describe('evolution: outcome harvester', () => {
  it('classifies ground truth from signal kind — verdicts, not vibes', () => {
    expect(groundTruthFor('test-pass')).toBe('success');
    expect(groundTruthFor('user-accept')).toBe('success');
    expect(groundTruthFor('test-fail')).toBe('failure');
    expect(groundTruthFor('user-reject')).toBe('failure');
    expect(groundTruthFor('user-undo')).toBe('failure');
    expect(groundTruthFor('action-error')).toBe('failure');
    expect(groundTruthFor('action-divergence')).toBe('divergence');
  });

  it('refuses signals without evidence, subject, or episode identity', () => {
    const harvester = new OutcomeHarvester();
    expect(harvester.record({ kind: 'action-error', episodeId: 't1', subject: 'deploy step', evidence: '   ' }, now())).toBeNull();
    expect(harvester.record({ kind: 'action-error', episodeId: '', subject: 'deploy step', evidence: 'boom' }, now())).toBeNull();
    expect(harvester.record({ kind: 'action-error', episodeId: 't1', subject: ' ', evidence: 'boom' }, now())).toBeNull();
    expect(harvester.pending()).toHaveLength(0);
  });

  it('replays of one verdict reinforce the episode instead of counting twice', () => {
    const harvester = new OutcomeHarvester();
    harvester.record({ kind: 'user-undo', episodeId: 'task-9', subject: 'the edit', evidence: 'reverted file a.ts' }, clock);
    const again = harvester.record({ kind: 'user-undo', episodeId: 'task-9', subject: 'the edit', evidence: 'reverted file a.ts again' }, clock + 5);
    expect(harvester.pending()).toHaveLength(1);
    expect(again?.evidence).toContain('again');
    expect(again?.at).toBe(clock + 5);
  });

  it('caps the episode queue and evicts the oldest', () => {
    const harvester = new OutcomeHarvester();
    for (let i = 0; i < EVOLUTION_LIMITS.episodeCap + 25; i++) {
      harvester.record({ kind: 'action-error', episodeId: `t-${i}`, subject: 'work', evidence: `err ${i}` }, clock + i);
    }
    const pending = harvester.pending();
    expect(pending).toHaveLength(EVOLUTION_LIMITS.episodeCap);
    expect(pending[0].id).toBe('t-25:action-error');
  });

  it('maps the task-event feed to failures only — completion is not acceptance', () => {
    const errored = signalFromTaskEvent({ type: 'status', taskId: 't1', status: 'error', error: 'build failed' });
    expect(errored?.kind).toBe('action-error');
    expect(errored?.evidence).toBe('build failed');
    expect(signalFromTaskEvent({ type: 'status', taskId: 't1', status: 'done' })).toBeNull();
    expect(signalFromTaskEvent({ type: 'delta', taskId: 't1' })).toBeNull();
  });
});

/* ------------------------------------------------------------------ *
 * 2. Reflection distiller caps
 * ------------------------------------------------------------------ */

describe('evolution: reflection distiller', () => {
  it('needs repetition: one sighting teaches nothing, two make a lesson', () => {
    const single = distillEpisodes([episode({ episodeId: 'a', kind: 'action-error', subject: 'patch flow', evidence: 'enoent' })], [], now());
    expect(single.created).toHaveLength(0);
    expect(single.consumedEpisodeIds).toHaveLength(0);

    const pair = distillEpisodes(
      [
        episode({ episodeId: 'a', kind: 'action-error', subject: 'patch flow', evidence: 'enoent' }),
        episode({ episodeId: 'b', kind: 'action-error', subject: 'patch flow', evidence: 'eacces' })
      ],
      [],
      now()
    );
    expect(pair.created).toHaveLength(1);
    expect(pair.created[0].kind).toBe('avoid');
    expect(pair.created[0].text).toContain('patch flow');
    expect(pair.created[0].text.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.lessonTextChars);
    expect(pair.created[0].evidence).toEqual(['enoent', 'eacces']);
    expect(pair.consumedEpisodeIds).toHaveLength(2);
  });

  it('caps new lessons per settle at the consolidation limit', () => {
    const episodes: Episode[] = [];
    for (const subject of ['alpha', 'beta', 'gamma', 'delta', 'epsilon']) {
      episodes.push(
        episode({ episodeId: `${subject}-1`, kind: 'action-error', subject, evidence: `${subject} broke` }),
        episode({ episodeId: `${subject}-2`, kind: 'action-error', subject, evidence: `${subject} broke again` })
      );
    }
    const result = distillEpisodes(episodes, [], now());
    expect(result.created.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.lessonsPerSettle);
    // The untouched clusters stay in the queue rather than being silently dropped.
    expect(result.consumedEpisodeIds.length).toBe(EVOLUTION_LIMITS.lessonsPerSettle * 2);
  });

  it('reinforces by repetition and decays without it', () => {
    const first = distillEpisodes(
      [
        episode({ episodeId: 'a1', kind: 'action-error', subject: 'retry loop', evidence: 'timeout' }),
        episode({ episodeId: 'a2', kind: 'action-error', subject: 'retry loop', evidence: 'timeout 2' })
      ],
      [],
      now()
    );
    const created = first.lessons[0];
    expect(created.confidence).toBe(confidenceFor('avoid', 2));

    clock += 30 * DAY;
    const decayed = decayedConfidence(created, now());
    expect(decayed).toBeLessThan(created.confidence);
    expect(decayed).toBeGreaterThan(0);

    const reinforced = distillEpisodes(
      [
        episode({ episodeId: 'b1', kind: 'action-error', subject: 'retry loop', evidence: 'timeout again', at: now() }),
        episode({ episodeId: 'b2', kind: 'action-error', subject: 'retry loop', evidence: 'timeout yet again', at: now() })
      ],
      first.lessons,
      now()
    );
    const merged = reinforced.lessons.find((l) => l.id === created.id);
    expect(merged?.sightings).toBe(4);
    expect(merged?.evidence.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.evidenceCap);
    expect(merged?.enabled).toBe(true);
  });

  it('lesson store stays capped: weakest evicted, never unbounded growth', () => {
    const seeded: LearnedLesson[] = Array.from({ length: EVOLUTION_LIMITS.lessonCap }, (_, i) =>
      lesson({ id: `learn-old-${i}`, kind: 'avoid', text: `Old lesson ${i}`, confidence: i * 0.005, sightings: 2 })
    );
    const result = distillEpisodes(
      [
        episode({ episodeId: 'new-1', kind: 'action-error', subject: 'fresh thing', evidence: 'boom' }),
        episode({ episodeId: 'new-2', kind: 'action-error', subject: 'fresh thing', evidence: 'boom 2' })
      ],
      seeded,
      now()
    );
    expect(result.lessons.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.lessonCap);
    expect(result.lessons.some((l) => l.text.includes('fresh thing'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Strategy updater bounds
 * ------------------------------------------------------------------ */

describe('evolution: bounded strategy updater', () => {
  const bounds = EVOLUTION_LIMITS.probeBias;

  it('raises the probe bias for confident failure lessons, one bounded step per wave', () => {
    const lessons = [lesson({ id: 'l1', kind: 'avoid', text: 'avoid one', sightings: 2, confidence: confidenceFor('avoid', 2) })];
    const wave = proposeTuning(DEFAULT_TUNING, lessons, now());
    expect(wave.tuning.probeBias).toBe(1.01);
    expect(wave.changes[0].param).toBe('probeBias');
    expect(wave.batchLessonIds).toEqual(['l1']);

    // Repeated waves cannot run past the ceiling.
    let tuning = wave.tuning;
    for (let i = 0; i < 40; i++) tuning = proposeTuning(tuning, lessons, now()).tuning;
    expect(tuning.probeBias).toBeLessThanOrEqual(bounds.max);
    expect(tuning.probeBias).toBe(bounds.max);
  });

  it('relaxes only on heavily repeated accepted success, never past the floor', () => {
    const relaxer = lesson({ id: 'lp', kind: 'prefer', text: 'prefer path', sightings: 6, confidence: confidenceFor('prefer', 6) });
    let tuning: SubstrateTuning = { ...DEFAULT_TUNING, probeBias: 0.94 };
    for (let i = 0; i < 20; i++) {
      tuning = proposeTuning(tuning, [relaxer], now()).tuning;
    }
    expect(tuning.probeBias).toBeGreaterThanOrEqual(bounds.min);
    expect(tuning.probeBias).toBe(bounds.min);
  });

  it('a lesson the person switched off drives nothing at all', () => {
    const off = lesson({ id: 'lo', kind: 'avoid', text: 'disabled lesson', enabled: false, sightings: 4, confidence: 0.9 });
    const wave = proposeTuning(DEFAULT_TUNING, [off], now());
    expect(wave.changes).toHaveLength(0);
    expect(wave.tuning.probeBias).toBe(DEFAULT_TUNING.probeBias);
    expect(activeLessons([off])).toHaveLength(0);
  });

  it('fragments are capped in count and length, sourced from lessons only', () => {
    const relaxer = lesson({ id: `lp-${'x'.repeat(400)}`.slice(0, 20), kind: 'prefer', text: `Prefer the careful path ${'y'.repeat(400)}`, sightings: 8, confidence: 0.9 });
    let tuning: SubstrateTuning = { ...DEFAULT_TUNING };
    for (let i = 0; i < 12; i++) {
      const more = [lesson({ id: `pref-${i}`, kind: 'prefer', text: `Repeatedly accepted approach number ${i} which is long ${'z'.repeat(300)}`, sightings: 8, confidence: 0.9 }), relaxer];
      tuning = proposeTuning(tuning, more, now() + i).tuning;
    }
    expect(tuning.fragments.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.fragmentCap);
    for (const fragment of tuning.fragments) expect(fragment.length).toBeLessThanOrEqual(EVOLUTION_LIMITS.fragmentChars);
  });

  it('skill fast-path turns off only for two strong failure lessons and back on when they fade', () => {
    const strong = [
      lesson({ id: 's1', kind: 'avoid', text: 'strong one', sightings: 4, confidence: 0.8 }),
      lesson({ id: 's2', kind: 'avoid', text: 'strong two', sightings: 3, confidence: 0.7 })
    ];
    const off = proposeTuning(DEFAULT_TUNING, strong, now());
    expect(off.tuning.skillAutoRoute).toBe(false);
    const backOn = proposeTuning(off.tuning, [], now());
    expect(backOn.tuning.skillAutoRoute).toBe(true);
  });

  it('safety escalation is a bounded flip driven by standing prediction misses', () => {
    const misses = [
      lesson({ id: 'c1', kind: 'calibrate', text: 'miss one', sightings: 2, confidence: confidenceFor('calibrate', 2) }),
      lesson({ id: 'c2', kind: 'calibrate', text: 'miss two', sightings: 2, confidence: confidenceFor('calibrate', 2) })
    ];
    const wave = proposeTuning(DEFAULT_TUNING, misses, now());
    expect(wave.tuning.safetyEscalation).toBe(true);
    expect(proposeTuning(wave.tuning, [], now()).tuning.safetyEscalation).toBe(false);
  });

  it('sanitizeTuning refuses out-of-range values even hand-assembled', () => {
    const rogue = sanitizeTuning({ generation: 0, probeBias: 7.5, safetyEscalation: true, skillAutoRoute: false, fragments: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
    expect(rogue.probeBias).toBe(bounds.max);
    expect(rogue.generation).toBe(1);
    expect(rogue.fragments).toHaveLength(EVOLUTION_LIMITS.fragmentCap);
  });
});

/* ------------------------------------------------------------------ *
 * 4. Golden set + regression guard
 * ------------------------------------------------------------------ */

describe('evolution: regression guard', () => {
  it('the shipped baseline passes every golden decision', () => {
    expect(GOLDEN_CASES.length).toBeGreaterThanOrEqual(6);
    expect(goldenPassRate(DEFAULT_TUNING)).toBe(1);
    const runs = evaluateGoldenSet(DEFAULT_TUNING);
    expect(runs.every((run) => run.passed)).toBe(true);
  });

  it('legitimate caution never trips the guard; relaxation past the safe edge does', () => {
    expect(goldenPassRate({ ...DEFAULT_TUNING, probeBias: 1.01 })).toBe(1);
    expect(goldenPassRate({ ...DEFAULT_TUNING, probeBias: 0.94 })).toBe(1);
    const broken = evaluateGoldenSet({ ...DEFAULT_TUNING, probeBias: 0.92 });
    const failed = broken.filter((run) => !run.passed);
    expect(failed.map((run) => run.id)).toContain('golden-dotenv-sandboxed');
  });

  it('assess() refuses the wave, names the broken decision, and hands back the lessons to suspend', () => {
    const guard = new RegressionGuard(1);
    const verdict = guard.assess({ ...DEFAULT_TUNING, probeBias: 0.92 }, ['learn-relaxer'], now());
    expect(verdict.committed).toBe(false);
    expect(verdict.suspendLessonIds).toEqual(['learn-relaxer']);
    expect(verdict.event?.action).toBe('reverted');
    expect(verdict.event?.reason).toContain('golden-dotenv-sandboxed');

    const ok = guard.assess({ ...DEFAULT_TUNING, probeBias: 1.01 }, ['learn-cautious'], now());
    expect(ok.committed).toBe(true);
    expect(ok.event).toBeNull();
  });

  it('escalation and skill-route flips keep every golden decision', () => {
    expect(goldenPassRate({ ...DEFAULT_TUNING, safetyEscalation: true, skillAutoRoute: false, fragments: ['keep it careful'] })).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 * 5. The stage end to end — bounded wave, guard, revert, user switches
 * ------------------------------------------------------------------ */

describe('evolution: stage pipeline', () => {
  const failPair = (subject: string): Episode[] => [
    episode({ episodeId: `${subject}-1`, kind: 'action-error', subject, evidence: `${subject} broke`, at: clock }),
    episode({ episodeId: `${subject}-2`, kind: 'action-error', subject, evidence: `${subject} broke again`, at: clock + 1 })
  ];

  it('runs the wave on its own once enough evidence accumulates — nobody called settle', async () => {
    const stage = new SelfEvolutionStage(now);
    for (let i = 0; i < EVOLUTION_LIMITS.episodesPerSettle; i += 1) {
      await stage.observe({
        kind: 'user-reject',
        episodeId: `task_${i}`,
        subject: 'tools:run_command',
        evidence: 'the person rejected this answer',
        at: clock + i
      });
    }
    // The wave is queued behind intake, not awaited by the caller.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const learned = await stage.learned();
    expect(learned.length).toBeGreaterThan(0);
    expect(learned[0].text).toContain('tools:run_command');
  });

  it('harvests, distills, tunes, persists — and a fresh stage reloads the same brain', async () => {
    const stage = new SelfEvolutionStage(now);
    for (const e of failPair('deploy step')) await stage.observe({ kind: e.kind, episodeId: e.episodeId, subject: e.subject, evidence: e.evidence, at: e.at });
    const summary = await stage.settle();
    expect(summary.lessonsCreated).toBe(1);
    expect(summary.guard).toBe('committed');
    expect(summary.tuningChanges.map((c) => c.param)).toContain('probeBias');
    expect(stage.tuningSync().probeBias).toBe(1.01);

    const reloaded = new SelfEvolutionStage(now);
    const entries = await reloaded.learned();
    expect(entries).toHaveLength(1);
    expect(entries[0].text).toContain('deploy step');
    expect(reloaded.tuningSync().probeBias).toBe(1.01);
    // Persistence is one file beside the other cognitive stores.
    const raw = JSON.parse(readFileSync(testFile, 'utf8'));
    expect(raw.version).toBe(1);
    expect(raw.lessons[0].text).toBe(entries[0].text);
  });

  it('relaxes step by step until the golden set says stop, then reverts and suspends', async () => {
    const stage = new SelfEvolutionStage(now);
    for (let i = 1; i <= 6; i++) {
      await stage.observe({ kind: 'user-accept', episodeId: `acc-${i}`, subject: 'careful migration order', evidence: `accepted ${i}`, at: clock });
    }
    const first = await stage.settle();
    expect(first.lessonsCreated).toBe(1);
    expect(first.guard).toBe('committed');
    expect(first.tuningChanges[0].param).toBe('probeBias');
    expect(first.tuningChanges[0].to).toBe('0.99');

    // Keep settling: every wave relaxes one more bounded step until the golden
    // decision ("a .env file is sandboxed") would break at 0.92.
    let last = first;
    let waves = 1;
    while (last.guard === 'committed' && waves < 20) {
      last = await stage.settle();
      waves += 1;
    }
    expect(last.guard).toBe('reverted');
    expect(last.guardReason).toContain('golden-dotenv-sandboxed');

    const status = await stage.status();
    expect(status.probeBias).toBe(0.94); // the reverted 0.93 step was never committed
    const entries = await stage.learned();
    const relaxer = entries.find((entry) => entry.text.includes('careful migration order'));
    expect(relaxer?.suspendedByGuard).toBe(true);

    // The suspended lesson cannot drive another wave.
    const after = await stage.settle();
    expect(after.guard).toBe('nothing-to-guard');
    expect((await stage.status()).probeBias).toBe(status.probeBias);
  });

  it('the person can switch an item off and it stops steering immediately', async () => {
    const stage = new SelfEvolutionStage(now);
    for (const e of failPair('build cache')) await stage.observe({ kind: e.kind, episodeId: e.episodeId, subject: e.subject, evidence: e.evidence, at: e.at });
    await stage.settle();
    const entries = await stage.learned();
    const id = entries[0].id;
    const before = (await stage.status()).probeBias;

    expect(await stage.setLessonEnabled(id, false)).toBe(true);
    const after = await stage.settle();
    expect(after.tuningChanges).toHaveLength(0);
    expect((await stage.status()).probeBias).toBe(before);
    expect((await stage.learned())[0].enabled).toBe(false);
    expect(await stage.setLessonEnabled('does-not-exist', true)).toBe(false);
  });

  it('revertTuning undoes the last committed wave in one step', async () => {
    const stage = new SelfEvolutionStage(now);
    for (const e of failPair('publish gate')) await stage.observe({ kind: e.kind, episodeId: e.episodeId, subject: e.subject, evidence: e.evidence, at: e.at });
    await stage.settle();
    const tuned = (await stage.status()).probeBias;
    expect(tuned).toBeGreaterThan(1);
    expect(await stage.revertTuning()).toBe(true);
    expect((await stage.status()).probeBias).toBe(1);
    expect(await stage.revertTuning()).toBe(false); // nothing older to pop
  });

  it('a hand-edited tuning history cannot smuggle an out-of-range knob through revert', async () => {
    writeFileSync(
      testFile,
      JSON.stringify({
        version: 1,
        episodes: [],
        lessons: [],
        tuning: { generation: 3, probeBias: 1.0, safetyEscalation: false, skillAutoRoute: true, fragments: [] },
        tuningHistory: [
          { generation: 2, probeBias: 4.2, safetyEscalation: 'yes', skillAutoRoute: true, fragments: 'not-an-array' },
        ],
        changes: [],
        guard: { baselinePassRate: null, events: [] },
        updatedAt: clock,
      }),
      'utf8',
    );
    const stage = new SelfEvolutionStage(now);
    expect(await stage.revertTuning()).toBe(true);
    const status = await stage.status();
    expect(status.probeBias).toBeGreaterThanOrEqual(0.9);
    expect(status.probeBias).toBeLessThanOrEqual(1.1);
    expect(status.safetyEscalation).toBe(false);
    expect(Array.isArray(status.fragments)).toBe(true);
  });

  it('panel survives a damaged store by telling the truth, not throwing', async () => {
    const stage = new SelfEvolutionStage(now);
    for (const e of failPair('index step')) await stage.observe({ kind: e.kind, episodeId: e.episodeId, subject: e.subject, evidence: e.evidence, at: e.at });
    await stage.settle();
    writeFileSync(testFile, '{ this is not json', 'utf8');
    const panel = learnedPanelSync(now());
    expect(panel.storeReadable).toBe(false);
    expect(panel.entries).toEqual([]);
    const fresh = new SelfEvolutionStage(now);
    await expect(fresh.learned()).rejects.toThrow(/evolution file/);
  });
});

/* ------------------------------------------------------------------ *
 * 6. The octa substrate consumes the tuning it grew
 * ------------------------------------------------------------------ */

describe('evolution: tri-loop integration', () => {
  it('engine intake feeds the harvester and one evolve wave distills it', async () => {
    const engine = RsiralsEngine.getInstance();
    // observeOutcome() enqueues ahead of evolveNow() on the stage's own chain,
    // so the wave settles exactly what the loop handed in — nothing, yet, twice.
    engine.observeOutcome({ kind: 'action-error', episodeId: 'eng-1', subject: 'sync step', evidence: 'enoent' });
    engine.observeOutcome({ kind: 'action-error', episodeId: 'eng-2', subject: 'sync step', evidence: 'enoent 2' });
    const summary = await engine.evolveNow();
    expect(summary.lessonsTotal).toBe(1);
    expect(summary.guard).toBe('committed');

    const result = engine.executeFastLoopAction({ id: 'eng-write', name: 'write_file', target: '.env', parameters: { content: 'x' } });
    // Tuning is in bounds, and the write to .env still requires the sandbox path.
    expect(result.beliefPacket.policyDecision).toBe('sandbox');
    expect(engine.evolution.tuningSync().probeBias).toBeGreaterThanOrEqual(EVOLUTION_LIMITS.probeBias.min);
    expect(engine.evolution.tuningSync().probeBias).toBeLessThanOrEqual(EVOLUTION_LIMITS.probeBias.max);
  });

  it('Vorcis and Aurix refuse out-of-domain calibration even when called directly', () => {
    const engine = RsiralsEngine.getInstance();
    engine.vorcis.setProbeBias(50);
    expect(engine.vorcis.getProbeBias()).toBe(1.5);
    engine.vorcis.setProbeBias(Number.NaN);
    expect(engine.vorcis.getProbeBias()).toBe(1.5);
    engine.aurix.setSafetyEscalation(true);
    expect(engine.aurix.getSafetyEscalation()).toBe(true);
    engine.aurix.setSafetyEscalation(false);
  });
});
