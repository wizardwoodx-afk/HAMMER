import { describe, expect, it } from 'vitest';
import {
  EventBus,
  EventRecorder,
  matchesPattern,
  EngineClock,
  ScriptedTimeSource,
  frozenTimeSource,
  Kernel,
  KernelState,
  DEFAULT_ENGINE_CONFIG,
  loadEngineConfig,
  validateEngineConfig,
  describeEngineConfig,
  DiagnosticsHub,
  LogLevel,
  formatLogLine,
} from '@co-think/kernel';

describe('event bus', () => {
  it('matches exact, prefix and wildcard patterns', () => {
    expect(matchesPattern('*', 'anything')).toBe(true);
    expect(matchesPattern('memory.*', 'memory.written')).toBe(true);
    expect(matchesPattern('memory.*', 'goal.added')).toBe(false);
    expect(matchesPattern('memory.written', 'memory.written')).toBe(true);
  });

  it('delivers in FIFO order, isolates handler errors, and unsubscribes', () => {
    const errors: string[] = [];
    const bus = new EventBus((label) => errors.push(label));
    const seen: number[] = [];
    bus.subscribe('tick', (e) => { seen.push(e.payload as number); }, 'first');
    bus.subscribe('tick', () => { throw new Error('boom'); }, 'broken');
    const sub = bus.subscribe('tick', () => { seen.push(99); }, 'last');

    bus.publish('tick', 1, 'test');
    bus.publish('tick', 2, 'test');
    expect(seen).toEqual([1, 99, 2, 99]);
    expect(errors).toEqual(['broken', 'broken']);
    expect(bus.diagnostics().handlerErrors).toBe(2);
    sub.unsubscribe();
    expect(bus.subscriptionCount).toBe(2);
    sub.unsubscribe();
    expect(bus.subscriptionCount).toBe(2);
    bus.close();
    expect(bus.subscriptionCount).toBe(0);
  });

  it('unsubscribes after once and retains a bounded ring in the recorder', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.once('ping', () => { seen.push('once'); });
    bus.publish('ping', {}, 'test');
    bus.publish('ping', {}, 'test');
    expect(seen).toEqual(['once']);

    const recorder = new EventRecorder(16);
    for (let i = 0; i < 20; i++) recorder.record(bus.publish('ping', { i }, 'test'));
    expect(recorder.events()).toHaveLength(16);
    expect(recorder.matching('ping')).toHaveLength(16);
    expect(recorder.since(Number.MAX_SAFE_INTEGER)).toHaveLength(0);
    recorder.clear();
    expect(recorder.events()).toHaveLength(0);
  });
});

describe('clock', () => {
  it('fires due timers only when the scripted source advances', () => {
    const source = new ScriptedTimeSource(1_000);
    const clock = new EngineClock(source);
    let fired = 0;
    clock.scheduleIn(50, () => { fired++; });
    expect(clock.pendingTimers()).toBe(1);
    expect(clock.fireDue()).toBe(0);
    source.advanceBy(50);
    expect(clock.fireDue()).toBe(1);
    expect(fired).toBe(1);
    expect(clock.pendingTimers()).toBe(0);
    expect(clock.now()).toBe(1_050);
    source.setTo(2_000);
    expect(clock.inWindow(EngineClock.dayWindow(1_000))).toBe(true);
    expect(clock.inWindow({ start: 3_000, end: 4_000 })).toBe(false);
    expect(new EngineClock(frozenTimeSource(7)).now()).toBe(7);
  });
});

describe('config and diagnostics', () => {
  it('merges partial config, validates it, and redacts gateway keys', () => {
    const config = loadEngineConfig({ debug: true, quietHours: { start: 23 } as never });
    expect(config.debug).toBe(true);
    expect(config.quietHours.start).toBe(23);
    expect(config.quietHours.end).toBe(DEFAULT_ENGINE_CONFIG.quietHours.end);
    expect(validateEngineConfig(DEFAULT_ENGINE_CONFIG).valid).toBe(true);
    const bad = validateEngineConfig(loadEngineConfig({ maxConcurrentAgents: 0 }));
    expect(bad.valid).toBe(false);
    expect(bad.issues.join(' ')).toContain('maxConcurrentAgents');

    const described = describeEngineConfig(
      loadEngineConfig({
        modelGateways: [{ id: 'gw', kind: 'openai-compatible', baseUrl: 'https://x', model: 'm', apiKey: 'secret' }],
      }),
    );
    expect(described).toContain('key-set');
    expect(described).not.toContain('secret');
  });

  it('filters log lines by level and formats them safely', () => {
    const hub = new DiagnosticsHub(false);
    const logger = hub.logger('test');
    logger.debug('hidden');
    logger.warn('visible', { n: 1 });
    expect(hub.recentLines().map((l) => l.message)).toEqual(['visible']);
    expect(hub.linesAtOrAbove(LogLevel.Error)).toEqual([]);
    expect(formatLogLine(hub.recentLines()[0]!)).toContain('WARN');
    hub.counters.increment('work', 2);
    expect(hub.snapshot().counters.work).toBe(2);
    hub.setMinLevel(LogLevel.Debug);
    logger.debug('now visible');
    expect(hub.recentLines()).toHaveLength(2);
  });
});

describe('kernel lifecycle', () => {
  it('boots and shuts subsystems down in reverse order', async () => {
    const order: string[] = [];
    const kernel = new Kernel({ recorderCapacity: 32 });
    kernel.register({
      name: 'a',
      description: 'first',
      start: () => { order.push('start:a'); },
      stop: () => { order.push('stop:a'); },
    });
    kernel.register({
      name: 'b',
      description: 'second',
      start: async () => { order.push('start:b'); },
      stop: () => { order.push('stop:b'); },
    });
    expect(kernel.currentState).toBe(KernelState.Created);
    await kernel.boot();
    expect(kernel.currentState).toBe(KernelState.Running);
    expect(order).toEqual(['start:a', 'start:b']);
    expect(kernel.recorder.events().some((e) => e.name === 'kernel.booted')).toBe(true);
    expect(kernel.status().subsystems.map((s) => s.name)).toEqual(['a', 'b']);
    await kernel.shutdown();
    expect(order).toEqual(['start:a', 'start:b', 'stop:b', 'stop:a']);
    expect(kernel.currentState).toBe(KernelState.Stopped);
    expect(kernel.running).toBe(false);
  });

  it('records a failed subsystem and reports health', async () => {
    const kernel = new Kernel();
    kernel.register({
      name: 'broken',
      description: 'fails on boot',
      start: () => { throw new Error('nope'); },
      health: () => ({ healthy: false, detail: 'bad' }),
    });
    await expect(kernel.boot()).rejects.toThrow('nope');
    expect(kernel.currentState).toBe(KernelState.Failed);
    expect(kernel.status().failures[0]?.stage).toBe('start');
  });
});
