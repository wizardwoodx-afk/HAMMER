import { describe, expect, it } from 'vitest';
import { unwrap } from '../shared/result';
import {
  canonicalEffectArgs,
  computeEffectKey,
  createInMemoryStepEffectsStore,
  createReplayEffectsLookup,
  createStepEffectsJournal,
  type EffectDigest,
  type StepEffectInput,
  type StepEffectsStore,
} from './stepEffects';

const digest: EffectDigest = { sha256: (text) => `sha:${text}` };

let now = '2026-01-01T00:00:00.000Z';
function harness(store: StepEffectsStore = createInMemoryStepEffectsStore()) {
  const journal = createStepEffectsJournal({ store, digest, clock: () => now });
  return { store, journal };
}

const input: StepEffectInput = {
  missionId: 'mission-1',
  stepId: 'step-1',
  tool: 'message.send',
  args: { to: 'user', body: 'hello' },
};

describe('canonical arguments and effect keys', () => {
  it('canonicalizes object keys deterministically without reordering arrays', () => {
    expect(canonicalEffectArgs({ b: 2, a: 1 })).toBe(canonicalEffectArgs({ a: 1, b: 2 }));
    expect(canonicalEffectArgs({ a: [1, 2] })).not.toBe(canonicalEffectArgs({ a: [2, 1] }));
    expect(canonicalEffectArgs({ nested: { z: 1, y: 2 } })).toBe('{"nested":{"y":2,"z":1}}');
  });

  it('hashes the mission|step|tool|canonical-args envelope', () => {
    const key = computeEffectKey(input, digest);
    expect(key).toBe('sha:mission-1|step-1|message.send|{"body":"hello","to":"user"}');
    expect(computeEffectKey({ ...input, args: { body: 'hello', to: 'user' } }, digest)).toBe(key);
    expect(computeEffectKey({ ...input, stepId: 'step-2' }, digest)).not.toBe(key);
  });
});

describe('step effects journal', () => {
  it('journals only successful effects and supports byKey lookup', async () => {
    const { journal } = harness();
    const key = journal.keyFor(input);
    const recorded = await journal.record(input, { ok: true, summary: 'sent', outputJson: { id: 7 } });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) return;
    expect(recorded.value?.effectKey).toBe(key);
    expect(recorded.value?.summary).toBe('sent');
    expect(recorded.value?.argsCanonical).toBe('{"body":"hello","to":"user"}');
    expect(recorded.value?.completedAt).toBe(now);

    const found = await journal.byKey(key);
    expect(found.ok && found.value?.summary).toBe('sent');
  });

  it('keeps the first row for a duplicate key', async () => {
    const { journal } = harness();
    const first = await journal.record(input, { ok: true, summary: 'first' });
    now = '2026-01-02T00:00:00.000Z';
    const second = await journal.record(input, { ok: true, summary: 'second' });
    expect(first.ok && first.value?.summary).toBe('first');
    expect(second.ok && second.value?.summary).toBe('first');
    expect(unwrap(await journal.byMission('mission-1'))).toHaveLength(1);
  });

  it('does not journal a failed outcome', async () => {
    const { journal, store } = harness();
    const failed = await journal.record(input, { ok: false, reason: 'tool unavailable' });
    expect(failed.ok && failed.value).toBeNull();
    expect(unwrap(await journal.byKey(journal.keyFor(input)))).toBeNull();
    expect(await store.listByMission('mission-1', 10)).toEqual([]);
  });

  it('lists a mission newest first with a bounded limit', async () => {
    const { journal } = harness();
    const a = { ...input, stepId: 'a' };
    const b = { ...input, stepId: 'b' };
    const c = { ...input, stepId: 'c' };
    now = '2026-01-01T00:00:00.000Z';
    await journal.record(a, { ok: true, summary: 'a' });
    now = '2026-01-03T00:00:00.000Z';
    await journal.record(b, { ok: true, summary: 'b' });
    now = '2026-01-02T00:00:00.000Z';
    await journal.record(c, { ok: true, summary: 'c' });
    await journal.record({ ...input, missionId: 'other' }, { ok: true, summary: 'other' });

    const all = await journal.byMission('mission-1');
    expect(all.ok && all.value.map((row) => row.summary)).toEqual(['b', 'c', 'a']);
    const limited = await journal.byMission('mission-1', 2);
    expect(limited.ok && limited.value.map((row) => row.summary)).toEqual(['b', 'c']);
  });

  it('exposes a read-only replay lookup backed by byMission', async () => {
    const { journal } = harness();
    await journal.record(input, { ok: true, summary: 'replay me' });
    const lookup = createReplayEffectsLookup(journal);
    const effects = await lookup.byMission('mission-1');
    expect(effects.ok && effects.value[0]?.summary).toBe('replay me');
  });

  it('returns a domain error when the store throws', async () => {
    const failing: StepEffectsStore = {
      insertIfAbsent: async () => { throw new Error('disk gone'); },
      getByKey: async () => null,
      listByMission: async () => [],
    };
    const { journal } = harness(failing);
    const result = await journal.record(input, { ok: true, summary: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INTERNAL');
  });
});
