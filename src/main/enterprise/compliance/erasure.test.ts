import { describe, expect, it } from 'vitest';

import { ErasureLedger } from './erasure';
import { ComplianceError } from './errors';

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

describe('ErasureLedger', () => {
  it('files pending requests with unique ids even within one millisecond', () => {
    const ledger = new ErasureLedger(() => 1000);
    const first = ledger.file('subj-a1', ['conversation', 'telemetry']);
    const second = ledger.file('subj-a1', ['quarantine'], { note: 'uploaded by mistake' });
    expect(first.status).toBe('pending');
    expect(first.requestedAt).toBe(1000);
    expect(first.scope).toEqual(['conversation', 'telemetry']);
    expect(second.note).toBe('uploaded by mistake');
    expect(first.id).not.toBe(second.id);
    expect(ledger.pending()).toHaveLength(2);
  });

  it('does not alias the caller scope array', () => {
    const ledger = new ErasureLedger(() => 0);
    const scope: Array<'telemetry'> = ['telemetry'];
    const request = ledger.file('subj-a1', scope);
    scope.push('telemetry');
    expect(request.scope).toEqual(['telemetry']);
  });

  it('resolves a request once and treats a repeated outcome as an idempotent retry', () => {
    const ledger = new ErasureLedger(() => 10);
    const filed = ledger.file('subj-a1', ['conversation']);
    const done = ledger.complete(filed.id, 'completed', { now: 20, resolution: 'transcripts purged' });
    expect(done.status).toBe('completed');
    expect(done.completedAt).toBe(20);
    expect(done.resolution).toBe('transcripts purged');
    expect(ledger.complete(filed.id, 'completed')).toBe(done);
  });

  it('refuses to rewrite a terminal outcome', () => {
    const ledger = new ErasureLedger(() => 0);
    const filed = ledger.file('subj-a1', ['conversation']);
    ledger.complete(filed.id, 'partial');
    expectCode(() => ledger.complete(filed.id, 'completed'), 'erasure-already-terminal');
  });

  it('rejects unknown ids and invalid transitions', () => {
    const ledger = new ErasureLedger(() => 0);
    expectCode(() => ledger.complete('erasure-missing', 'completed'), 'erasure-not-found');
    const filed = ledger.file('subj-a1', ['conversation']);
    expectCode(() => ledger.complete(filed.id, 'pending' as never), 'erasure-invalid-request');
  });

  it('lists by subject and reports per-status stats', () => {
    const ledger = new ErasureLedger(() => 0);
    const a = ledger.file('subj-a1', ['conversation']);
    ledger.file('subj-b2', ['telemetry']);
    ledger.file('subj-a1', ['quarantine']);
    ledger.complete(a.id, 'completed');
    expect(ledger.listForSubject('subj-a1')).toHaveLength(2);
    expect(ledger.listForSubject('subj-zz')).toHaveLength(0);
    expect(ledger.stats()).toEqual({ total: 3, pending: 2, completed: 1, partial: 0 });
    expect(ledger.get(a.id)?.status).toBe('completed');
  });

  it('returns immutable snapshots: resolving never mutates an earlier record', () => {
    const ledger = new ErasureLedger(() => 0);
    const filed = ledger.file('subj-a1', ['conversation']);
    const snapshot = { ...filed };
    ledger.complete(filed.id, 'completed');
    expect(filed).toEqual(snapshot);
    expect(Object.isFrozen(filed)).toBe(true);
    expect(Object.isFrozen(filed.scope)).toBe(true);
  });

  it('rejects malformed requests', () => {
    const ledger = new ErasureLedger(() => 0);
    expectCode(() => ledger.file('', ['conversation']), 'erasure-invalid-request');
    expectCode(() => ledger.file('   ', ['conversation']), 'erasure-invalid-request');
    expectCode(() => ledger.file('subj-a1', []), 'erasure-invalid-request');
    expectCode(() => ledger.file('subj-a1', ['nope' as never]), 'erasure-invalid-request');
    expectCode(() => ledger.file('subj-a1', ['telemetry', 'telemetry']), 'erasure-invalid-request');
    expectCode(() => ledger.file('subj-a1', ['telemetry'], { now: -1 }), 'erasure-invalid-request');
    expectCode(() => ledger.file('subj-a1', ['telemetry'], { note: 5 as never }), 'erasure-invalid-request');
  });
});
