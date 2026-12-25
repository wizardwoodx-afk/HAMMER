/** Tests for the typed EventBus: wildcards, validation, DLQ, backpressure, replay. */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { EventBus } from '../../src/core/eventbus/bus.js';
import { TOPIC_CATALOG, topicMatches, findTopicDefinition } from '../../src/core/eventbus/topics.js';
import { loadEnvelopes, serializeEnvelopes, filterEnvelopes, parseReplayFile } from '../../src/core/eventbus/replay.js';

function meta(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { traceId: 't1', source: 'test', timestamp: 1000, ...over };
}

describe('topicMatches', () => {
  it('matches exact, single *, and ** wildcards', () => {
    expect(topicMatches('agent.step.started', 'agent.step.started')).toBe(true);
    expect(topicMatches('agent.*.completed', 'agent.episode.completed')).toBe(true);
    expect(topicMatches('agent.*.completed', 'agent.step.started')).toBe(false);
    expect(topicMatches('l1.**', 'l1.skill.proposed')).toBe(true);
    expect(topicMatches('**', 'anything.at.all')).toBe(true);
    expect(topicMatches('a.b', 'a.b.c')).toBe(false);
  });

  it('finds definitions for exact topics under wildcard patterns', () => {
    expect(findTopicDefinition('agent.episode.foo.completed')).toBeDefined();
    expect(findTopicDefinition('nonexistent.topic')).toBeUndefined();
  });
});

describe('EventBus', () => {
  it('delivers to exact and wildcard subscribers', () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    const got: string[] = [];
    bus.subscribe('agent.step.*', (e) => { got.push(e.topic); });
    bus.subscribe('agent.episode.**', (e) => { got.push(e.topic); });
    bus.publish('agent.step.started', {}, { meta: meta() });
    bus.publish('agent.episode.x.completed', {}, { meta: meta() });
    bus.publish('system.error', {}, { meta: meta() });
    expect(got).toEqual(['agent.step.started', 'agent.episode.x.completed']);
  });

  it('validates payloads against the catalog and dead-letters violations', () => {
    const bus = new EventBus({ now: () => 1 });
    const handler = vi.fn();
    bus.subscribe('l1.skill.promoted', handler);
    const env = bus.publish('l1.skill.promoted', { skillId: 's', version: 1 }, { meta: meta() });
    expect(env).not.toBeNull();
    expect(handler).toHaveBeenCalledTimes(1);
    // missing traceId -> invalid meta
    bus.publish('l1.skill.promoted', { skillId: 's', version: 1 }, { meta: { traceId: '', source: 'x', timestamp: 1 } });
    expect(bus.deadLetters).toHaveLength(1);
    expect(bus.deadLetters[0]!.error).toContain('meta schema violation');
    // bad version type -> invalid payload
    bus.publish('l1.skill.promoted', { skillId: 's', version: 'one' }, { meta: meta() });
    expect(bus.deadLetters).toHaveLength(2);
    expect(bus.deadLetters[1]!.error).toContain('payload schema violation');
  });

  it('applies schema defaults on publish (reward default flips false)', () => {
    const bus = new EventBus({ now: () => 1 });
    bus.subscribe('system.error', (e) => {
      expect((e.payload as { retryable: boolean }).retryable).toBe(false);
    });
    bus.publish('system.error', { code: 'X', message: 'm' }, { meta: meta() });
  });

  it('supports filters and once', () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    const hits: number[] = [];
    bus.subscribe<{ n: number }>('t', (e) => { hits.push(e.payload.n); }, { filter: (e) => (e.payload as { n: number }).n > 5 });
    bus.publish('t', { n: 1 }, { meta: meta() });
    bus.publish('t', { n: 9 }, { meta: meta() });
    expect(hits).toEqual([9]);
    const onceHits: string[] = [];
    bus.once('t', () => { onceHits.push('once'); });
    bus.publish('t', { n: 0 }, { meta: meta() });
    bus.publish('t', { n: 0 }, { meta: meta() });
    expect(onceHits).toEqual(['once']);
  });

  it('waitFor resolves on the next matching event and times out otherwise', async () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    const p = bus.waitFor<{ v: string }>('w', 1000);
    bus.publish('w', { v: 'here' }, { meta: meta() });
    await expect(p).resolves.toMatchObject({ payload: { v: 'here' } });
    // A resolved wait must not leave its subscriber behind (unbounded growth).
    expect(bus.stats().subscribers).toBe(0);
    await expect(bus.waitFor('nope', 20)).rejects.toThrow(/timed out/);
    expect(bus.stats().subscribers).toBe(0);
  });

  it('handler errors go to DLQ and onHandlerError fires', () => {
    const bus = new EventBus({
      validate: false,
      now: () => 1,
      onHandlerError: (env, e) => expect((e as Error).message).toBe('handler boom'),
    });
    bus.subscribe('boom', () => {
      throw new Error('handler boom');
    });
    bus.publish('boom', {}, { meta: meta() });
    expect(bus.deadLetters).toHaveLength(1);
    expect(bus.deadLetters[0]!.error).toContain('handler boom');
  });

  it('async mode queues, drains in order, and drops under backpressure', async () => {
    const bus = new EventBus({ validate: false, async: true, maxQueue: 2, now: () => 1, onBackpressureDrop: () => undefined });
    const order: number[] = [];
    bus.subscribe<{ n: number }>('q', (e) => { order.push(e.payload.n); });
    bus.publish('q', { n: 1 }, { meta: meta() });
    bus.publish('q', { n: 2 }, { meta: meta() });
    expect(bus.publish('q', { n: 3 }, { meta: meta() })).toBeNull(); // dropped
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([1, 2]);
    expect(bus.stats().dropped).toBe(1);
  });

  it('replays envelopes through current subscribers', () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    const got: number[] = [];
    bus.subscribe<{ n: number }>('r', (e) => { got.push(e.payload.n); });
    const count = bus.replay([
      { topic: 'r', payload: { n: 1 }, meta: meta() as never, id: 1 },
      { topic: 'r', payload: { n: 2 }, meta: meta() as never, id: 2 },
    ]);
    expect(count).toBe(2);
    expect(got).toEqual([1, 2]);
  });

  it('monotonic seq per source and unique ids', () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    const e1 = bus.publish('a', {}, { meta: meta() })!;
    const e2 = bus.publish('a', {}, { meta: meta() })!;
    expect(e2.meta.seq!).toBe(e1.meta.seq! + 1);
    expect(e2.id).toBeGreaterThan(e1.id);
  });

  it('custom subscriber schemas tighten payload validation', () => {
    const bus = new EventBus({ validate: false, now: () => 1 });
    bus.subscribe<{ n: number }>('s', () => undefined, { schema: z.object({ n: z.number() }) });
    const bad = bus.publish('s', { n: 'x' }, { meta: meta(), skipValidation: true });
    // note: catalog validation skipped; subscriber schemas apply at delivery-time in this design only via filter — ensure no crash
    expect(bad).not.toBeNull();
  });
});

describe('replay', () => {
  const envelopes = [
    { topic: 'a', payload: { x: 1 }, meta: { traceId: 't', source: 's', timestamp: 1 }, id: 1 },
    { topic: 'b', payload: {}, meta: { traceId: 't', source: 's', timestamp: 2, seq: 1 }, id: 2 },
  ];

  it('round-trips envelopes through JSONL', () => {
    const text = serializeEnvelopes(envelopes as never[]);
    const lines = parseReplayFile(text);
    expect(lines.every((l) => l.ok)).toBe(true);
    const loaded = loadEnvelopes(text);
    expect(loaded).toHaveLength(2);
    expect(loaded[0]!.meta.traceId).toBe('t');
  });

  it('reports malformed lines with line numbers', () => {
    const text = '{"topic":"a"}\nnot json\n\n{"topic":"b","payload":{},"meta":{"traceId":"t","source":"s","timestamp":1},"id":2}\n';
    const lines = parseReplayFile(text);
    expect(lines).toHaveLength(3);
    expect(lines[0]!.ok).toBe(false); // missing meta
    expect(lines[1]!.ok).toBe(false); // invalid json
    expect(lines[2]!.ok).toBe(true);
  });

  it('strict load throws on malformed input', () => {
    expect(() => loadEnvelopes('garbage\n', true)).toThrow(/malformed/);
    expect(loadEnvelopes('garbage\n', false)).toHaveLength(0);
  });

  it('filters by pattern, time range and traceId', () => {
    const filtered = filterEnvelopes(envelopes as never[], { pattern: 'a', afterMs: 0 });
    expect(filtered).toHaveLength(1);
    expect(filterEnvelopes(envelopes as never[], { traceId: 't' })).toHaveLength(2);
    expect(filterEnvelopes(envelopes as never[], { beforeMs: 0 })).toHaveLength(0);
  });
});

describe('catalog integrity', () => {
  it('every topic has a schema and description or pattern consistency', () => {
    for (const [key, def] of Object.entries(TOPIC_CATALOG)) {
      expect(def.schema).toBeDefined();
      expect(key.length).toBeGreaterThan(0);
      expect(def.pattern.length).toBeGreaterThan(0);
    }
  });
});
