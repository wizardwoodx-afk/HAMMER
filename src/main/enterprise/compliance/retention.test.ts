import { describe, expect, it } from 'vitest';

import { ComplianceError } from './errors';
import { RETENTION_DEFAULTS_MS, RetentionPolicy, type RetentionItem } from './retention';

const DAY = 24 * 60 * 60 * 1000;

function expectCode(fn: () => unknown, code: ComplianceError['code']): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ComplianceError);
    expect((error as ComplianceError).code).toBe(code);
    return;
  }
  throw new Error(`expected a ComplianceError with code ${code}`);
}

describe('RetentionPolicy', () => {
  it('ships honest defaults, with "until deleted" represented as null', () => {
    const policy = new RetentionPolicy();
    expect(policy.ttlFor('conversation')).toBe(RETENTION_DEFAULTS_MS.conversation);
    expect(policy.ttlFor('file-record')).toBeNull();
    expect(policy.ttlFor('ephemeral')).toBe(0);
    expect(policy.ttlFor('security-audit')).toBeGreaterThan(policy.ttlFor('telemetry')!);
  });

  it('applies, overrides and clears per-class TTLs', () => {
    const policy = new RetentionPolicy();
    policy.setTtl('conversation', 1000);
    expect(policy.ttlFor('conversation')).toBe(1000);
    policy.setTtl('conversation', null);
    expect(policy.ttlFor('conversation')).toBeNull();
    policy.clearTtl('conversation');
    expect(policy.ttlFor('conversation')).toBe(RETENTION_DEFAULTS_MS.conversation);
  });

  it('rejects unknown classes and invalid TTLs at write time', () => {
    const policy = new RetentionPolicy();
    expectCode(() => policy.setTtl('no-such-class' as never, 1), 'retention-unknown-class');
    expectCode(() => policy.setTtl('conversation', -1), 'retention-invalid-ttl');
    expectCode(() => policy.setTtl('conversation', 1.5), 'retention-invalid-ttl');
    expectCode(() => policy.setTtl('conversation', Number.NaN), 'retention-invalid-ttl');
    expectCode(() => policy.ttlFor('no-such-class' as never), 'retention-unknown-class');
  });

  it('decides keep before the deadline and purge at it', () => {
    const createdAt = 1_000_000;
    let now = createdAt + RETENTION_DEFAULTS_MS.conversation! - 1;
    const policy = new RetentionPolicy(() => now);
    const item: RetentionItem = { id: 'sealed-1', klass: 'conversation', createdAt };
    const before = policy.decide(item);
    expect(before.action).toBe('keep');
    expect(before.purgeAt).toBe(createdAt + RETENTION_DEFAULTS_MS.conversation!);
    now = createdAt + RETENTION_DEFAULTS_MS.conversation!;
    expect(policy.decide(item).action).toBe('purge');
  });

  it('purges ephemeral records immediately and never purges indefinite ones', () => {
    const createdAt = 5_000;
    const policy = new RetentionPolicy(() => createdAt);
    expect(policy.decide({ id: 'mem', klass: 'ephemeral', createdAt }).action).toBe('purge');

    const later = new RetentionPolicy(() => Number.MAX_SAFE_INTEGER);
    const file = later.decide({ id: 'file', klass: 'file-record', createdAt });
    expect(file.action).toBe('keep');
    expect(file.purgeAt).toBeNull();
  });

  it('lets an explicit deletion accelerate the purge, with grace still applied', () => {
    const now = 10 * DAY;
    const policy = new RetentionPolicy(() => now);
    const deleted: RetentionItem = { id: 'chat', klass: 'conversation', createdAt: 0, deletedAt: now - 1 };
    expect(policy.decide(deleted).action).toBe('purge');

    const held: RetentionItem = { id: 'chat-2', klass: 'conversation', createdAt: 0, deletedAt: now };
    const heldDecision = policy.decide(held, { graceMs: 1000 });
    expect(heldDecision.action).toBe('keep');
    expect(heldDecision.purgeAt).toBe(now + 1000);

    // Deletion also ends an otherwise indefinite class.
    expect(policy.decide({ id: 'file', klass: 'file-record', createdAt: 0, deletedAt: now }).action).toBe('purge');
  });

  it('sweeps a batch and reports the next scheduled purge', () => {
    const now = 100 * DAY;
    const policy = new RetentionPolicy(() => now);
    const items: RetentionItem[] = [
      { id: 'old', klass: 'telemetry', createdAt: 0 },
      { id: 'fresh', klass: 'telemetry', createdAt: now },
      { id: 'kept', klass: 'file-record', createdAt: 0 },
      { id: 'gone', klass: 'ephemeral', createdAt: now },
    ];
    const sweep = policy.sweep(items);
    expect(sweep.purge.map((item) => item.id)).toEqual(['old', 'gone']);
    expect(sweep.keep.map((item) => item.id)).toEqual(['fresh', 'kept']);
    expect(sweep.nextPurgeAt).toBe(now + RETENTION_DEFAULTS_MS.telemetry!);
  });

  it('reports no next purge when every kept record is indefinite', () => {
    const policy = new RetentionPolicy(() => 0);
    const sweep = policy.sweep([{ id: 'file', klass: 'file-record', createdAt: 0 }]);
    expect(sweep.nextPurgeAt).toBeNull();
  });

  it('rejects malformed items instead of guessing', () => {
    const policy = new RetentionPolicy(() => 0);
    expectCode(() => policy.decide({ id: '', klass: 'telemetry', createdAt: 0 }), 'retention-invalid-item');
    expectCode(() => policy.decide({ id: 'x', klass: 'nope' as never, createdAt: 0 }), 'retention-unknown-class');
    expectCode(() => policy.decide({ id: 'x', klass: 'telemetry', createdAt: -1 }), 'retention-invalid-item');
    expectCode(() => policy.decide({ id: 'x', klass: 'telemetry', createdAt: 1.25 }), 'retention-invalid-item');
    expectCode(
      () => policy.decide({ id: 'x', klass: 'telemetry', createdAt: 0, deletedAt: -5 }),
      'retention-invalid-item',
    );
    expectCode(() => policy.decide({ id: 'x', klass: 'telemetry', createdAt: 0 }, { graceMs: -1 }), 'retention-invalid-item');
  });
});
