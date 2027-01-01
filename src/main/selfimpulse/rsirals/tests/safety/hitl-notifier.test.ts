/** HITL notification fan-out: retries, receipts, escalation schedule. */
import { describe, expect, it, vi } from 'vitest';
import { FanoutNotifier, logChannel, webhookChannel, escalationSchedule } from '../../src/safety/hitl/notifier.js';
import type { NotificationChannel } from '../../src/safety/hitl/notifier.js';

const request = {
  approvalId: 'a-1',
  traceId: 'tr-1',
  summary: 'patch apply',
  risk: 'high' as const,
  reason: 'L4 harness patch',
  expiresAt: Date.now() + 60_000,
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

describe('FanoutNotifier', () => {
  it('fans out to all eligible channels', async () => {
    const calls: string[] = [];
    const n = new FanoutNotifier([
      { name: 'a', send: async () => void calls.push('a') },
      { name: 'b', send: async () => void calls.push('b') },
    ]);
    await n.notify(request);
    expect(calls.sort()).toEqual(['a', 'b']);
    expect(n.getDeliveryReceipts().every((r) => r.delivered)).toBe(true);
  });

  it('filters channels by risk level', async () => {
    const calls: string[] = [];
    const n = new FanoutNotifier([
      { name: 'escalation-only', risks: ['critical'], send: async () => void calls.push('crit') },
      { name: 'general', send: async () => void calls.push('any') },
    ]);
    await n.notify({ ...request, risk: 'high' });
    expect(calls).toEqual(['any']);
    await n.notify({ ...request, risk: 'critical', approvalId: 'a-2' });
    expect(calls).toContain('crit');
  });

  it('retries transient failures with backoff then succeeds', async () => {
    let attempts = 0;
    const ch: NotificationChannel = {
      name: 'flaky',
      send: async () => {
        attempts++;
        if (attempts < 3) throw new Error('503');
      },
    };
    const n = new FanoutNotifier([ch], { maxAttempts: 3, backoffMs: 5 });
    await n.notify(request);
    expect(attempts).toBe(3);
    expect(n.getDeliveryReceipts()[0]).toMatchObject({ delivered: true, attempts: 3 });
  }, 10_000);

  it('records failure receipts and never throws', async () => {
    const ch: NotificationChannel = { name: 'dead', send: async () => { throw new Error('nope'); } };
    const n = new FanoutNotifier([ch], { maxAttempts: 2, backoffMs: 5 });
    await expect(n.notify(request)).resolves.toBeUndefined();
    const receipts = n.getDeliveryReceipts();
    expect(receipts[0]).toMatchObject({ delivered: false, attempts: 2 });
    expect(receipts[0]!.error).toBe('nope');
  }, 10_000);

  it('records a loud escalation marker when ALL channels fail on critical', async () => {
    const ch: NotificationChannel = { name: 'dead', send: async () => { throw new Error('down'); } };
    const n = new FanoutNotifier([ch], { maxAttempts: 1, backoffMs: 1 });
    await n.notify({ ...request, risk: 'critical' });
    expect(n.getDeliveryReceipts().some((r) => r.channel === '(escalation)')).toBe(true);
  });

  it('records a receipt when no channel is eligible', async () => {
    const n = new FanoutNotifier([{ name: 'crit-only', risks: ['critical'], send: async () => undefined }]);
    await n.notify({ ...request, risk: 'low' });
    expect(n.getDeliveryReceipts()[0]).toMatchObject({ delivered: false, error: /no eligible channel/ });
  });

  it('delivers resolutions only to supporting channels', async () => {
    const resolved: string[] = [];
    const n = new FanoutNotifier([
      logChannel((l) => resolved.push(l)),
      { name: 'req-only', send: async () => undefined },
    ]);
    await n.notify(request);
    await n.notifyResolved({ approvalId: 'a-1', status: 'approved', decidedBy: 'alice' });
    expect(resolved.some((l) => l.includes('approval-resolved') && l.includes('alice'))).toBe(true);
  });

  it('webhook channel throws on non-2xx (retryable)', async () => {
    const fake = vi.fn().mockResolvedValue(new Response('', { status: 500 }));
    const ch = webhookChannel('ops', 'https://hooks.internal/x', fake as unknown as typeof fetch);
    await expect(ch.send(request)).rejects.toThrow(/500/);
    expect(fake).toHaveBeenCalledTimes(1);
  });
});

describe('escalationSchedule', () => {
  it('critical gets two checkpoints, high one, low none', () => {
    const t0 = 1_000_000;
    const expires = t0 + 10_000;
    expect(escalationSchedule({ requestedAt: t0, expiresAt: expires, risk: 'critical' }).reminders).toEqual([
      { at: t0 + 2500, level: 'reminder' },
      { at: t0 + 5000, level: 'escalate' },
    ]);
    expect(escalationSchedule({ requestedAt: t0, expiresAt: expires, risk: 'high' }).reminders).toEqual([
      { at: t0 + 5000, level: 'escalate' },
    ]);
    expect(escalationSchedule({ requestedAt: t0, expiresAt: expires, risk: 'low' }).reminders).toEqual([]);
    expect(escalationSchedule({ requestedAt: t0, expiresAt: expires, risk: 'medium' }).expiresAt).toBe(expires);
  });

  it('integration: slow channel retries do not block the notify caller indefinitely (bounded attempts)', async () => {
    let attempts = 0;
    const ch: NotificationChannel = { name: 'slow', send: async () => { attempts++; await sleep(30); throw new Error('timeout'); } };
    const n = new FanoutNotifier([ch], { maxAttempts: 2, backoffMs: 2 });
    const started = Date.now();
    await n.notify(request);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(attempts).toBe(2);
  }, 10_000);
});
