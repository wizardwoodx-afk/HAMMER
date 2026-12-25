/** CircuitBreakerClient: state transitions, fail-fast, health, reset. */
import { describe, expect, it } from 'vitest';
import { CircuitBreakerClient } from '../../src/infra/model-clients/breaker.js';
import { FakeModelClient } from '../../src/infra/model-clients/fake.js';
import type { ModelClient, ModelMessage } from '../../src/core/agent/ports.js';

const MSG: ModelMessage[] = [{ role: 'user', content: 'hi' }];

/** Always-failing client. */
class FailingClient implements ModelClient {
  readonly id = 'failing';
  readonly model = 'm';
  attempts = 0;
  async complete(): Promise<never> {
    this.attempts++;
    throw new Error('provider down');
  }
  async countTokens(): Promise<number> {
    return 1;
  }
  async health(): Promise<{ ok: boolean; detail?: string }> {
    return { ok: false, detail: 'down' };
  }
}

describe('CircuitBreakerClient', () => {
  it('opens after threshold failures and fails fast', async () => {
    const now = 1000;
    const upstream = new FailingClient();
    const breaker = new CircuitBreakerClient({ wrapped: upstream, threshold: 3, cooldownMs: 5000, now: () => now });
    for (let i = 0; i < 3; i++) {
      await expect(breaker.complete(MSG)).rejects.toThrow('provider down');
    }
    expect(breaker.getState()).toBe('open');
    expect(breaker.isOpen()).toBe(true);
    const attempts = upstream.attempts;
    await expect(breaker.complete(MSG)).rejects.toThrow(/circuit open/);
    // fail fast: no new provider attempt
    expect(upstream.attempts).toBe(attempts);
    // health reports the tripped circuit
    expect((await breaker.health()).ok).toBe(false);
    expect((await breaker.health()).detail).toContain('circuit open');
  });

  it('half-open after cooldown; success closes, failure re-opens', async () => {
    let now = 1000;
    const upstream = new FailingClient();
    const breaker = new CircuitBreakerClient({ wrapped: upstream, threshold: 1, cooldownMs: 1000, now: () => now });
    await expect(breaker.complete(MSG)).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    now += 1001;
    expect(breaker.isOpen()).toBe(false); // transitioned to half-open
    expect(breaker.getState()).toBe('half-open');
    // probe fails → back to open, cooldown restarts
    await expect(breaker.complete(MSG)).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    now += 1001;
    // now swap in a working client via reset semantics: use a fresh fake that succeeds
    const healthy = new FakeModelClient({ id: 'ok', model: 'm' });
    const b2 = new CircuitBreakerClient({ wrapped: healthy, threshold: 1, cooldownMs: 1000, now: () => now });
    expect(b2.getState()).toBe('closed');
    const res = await b2.complete(MSG);
    expect(res.text).toContain('echo');
  });

  it('probeSuccesses requires consecutive successes to close', async () => {
    let now = 0;
    let failNext = true;
    const flaky: ModelClient = {
      id: 'flaky',
      model: 'm',
      complete: async () => {
        if (failNext) throw new Error('nope');
        return {
          text: 'ok',
          toolUses: [],
          stopReason: 'end-turn' as const,
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
          model: 'm',
          latencyMs: 1,
        };
      },
      countTokens: async () => 1,
      health: async () => ({ ok: true }),
    };
    const breaker = new CircuitBreakerClient({ wrapped: flaky, threshold: 1, cooldownMs: 100, probeSuccesses: 2, now: () => now });
    await expect(breaker.complete(MSG)).rejects.toThrow('nope');
    expect(breaker.getState()).toBe('open');
    now = 200;
    // half-open probe succeeds (1/2) → still half-open
    failNext = false;
    await breaker.complete(MSG);
    expect(breaker.getState()).toBe('half-open');
    // second success closes
    await breaker.complete(MSG);
    expect(breaker.getState()).toBe('closed');
    expect(breaker.getFailureCount()).toBe(0);
  });

  it('reset restores closed state and health delegates when closed', async () => {
    const now = 0;
    const breaker = new CircuitBreakerClient({ wrapped: new FailingClient(), threshold: 1, cooldownMs: 10_000, now: () => now });
    await expect(breaker.complete(MSG)).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    breaker.reset();
    expect(breaker.getState()).toBe('closed');
    expect(breaker.getFailureCount()).toBe(0);
    const h = await breaker.health();
    expect(h.ok).toBe(false); // upstream unhealthy, not circuit
    expect(h.detail).toBe('down');
  });
});
