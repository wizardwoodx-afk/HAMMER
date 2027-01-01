/** Schema, invariant, and output-contract verifiers. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SchemaVerifier, flattenIssues, readPath } from '../../src/safety/verifiers/schema-verifier.js';
import { InvariantVerifier, evaluateInvariants, invariants } from '../../src/safety/verifiers/invariant-verifier.js';
import { OutputContractVerifier, evaluateContract } from '../../src/safety/verifiers/output-contract-verifier.js';

describe('SchemaVerifier', () => {
  const schema = z.object({ answer: z.number().min(0).max(1), steps: z.array(z.string()).min(1) });

  it('passes conforming structured payloads', async () => {
    const v = new SchemaVerifier({ schema });
    const r = await v.verify({ content: '', structured: { output: { answer: 0.5, steps: ['a'] } } });
    expect(r.score).toBe(1);
    expect(r.passed).toBe(true);
  });

  it('fails with flattened issues on violations (strict)', async () => {
    const v = new SchemaVerifier({ schema });
    const r = await v.verify({ content: '', structured: { output: { answer: 2, steps: [] } } });
    expect(r.score).toBe(0);
    const evidence = r.evidence.issues as Array<{ path: string }>;
    expect(evidence.some((i) => i.path === 'answer')).toBe(true);
    expect(evidence.some((i) => i.path === 'steps')).toBe(true);
  });

  it('scores partially in partial mode', async () => {
    const v = new SchemaVerifier({ schema, partialScoring: true });
    const r = await v.verify({ content: '', structured: { output: { answer: 0.5 } } });
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThan(1);
  });

  it('parses JSON content when no structured payload exists', async () => {
    const v = new SchemaVerifier({ schema });
    const good = await v.verify({ content: JSON.stringify({ answer: 0.3, steps: ['x'] }) });
    expect(good.passed).toBe(true);
    const bad = await v.verify({ content: 'not json at all' });
    expect(bad.passed).toBe(false);
  });

  it('flattenIssues + readPath helpers', () => {
    const parsed = schema.safeParse({ answer: 9 });
    expect(parsed.success).toBe(false);
    const issues = flattenIssues((parsed as { error: z.ZodError }).error);
    expect(issues.every((i) => i.path.length > 0)).toBe(true);
    expect(readPath({ a: { b: { c: 7 } } }, 'a.b.c')).toBe(7);
    expect(readPath({ a: 1 }, 'a.b.c')).toBeUndefined();
  });
});

describe('InvariantVerifier', () => {
  it('scores fraction of satisfied hard invariants', async () => {
    const v = new InvariantVerifier({
      invariants: [invariants.bound('total', 0, 10), invariants.sumEquals('items', 'value', 'total')],
    });
    const ok = await v.verify({ content: '', structured: { total: 3, items: [{ value: 1 }, { value: 2 }] } });
    expect(ok.score).toBe(1);
    const bad = await v.verify({ content: '', structured: { total: 3, items: [{ value: 1 }, { value: 5 }] } });
    expect(bad.score).toBe(0.5);
    expect(bad.message).toMatch(/violated: sum/);
  });

  it('throwing invariants are violated (fail-closed)', () => {
    const reports = evaluateInvariants(
      [{ name: 'boom', severity: 'hard', check: () => { throw new Error('bug'); } }],
      {},
      '',
    );
    expect(reports[0]!.satisfied).toBe(false);
    expect(reports[0]!.error).toBe('bug');
  });

  it('non-empty and noHiddenTestLeak invariants work', async () => {
    const v = new InvariantVerifier({ invariants: [invariants.nonEmpty(), invariants.noHiddenTestLeak(['SECRET-FIXTURE-42'])] });
    const ok = await v.verify({ content: 'an answer' });
    expect(ok.passed).toBe(true);
    const leak = await v.verify({ content: 'the answer is SECRET-FIXTURE-42' });
    expect(leak.passed).toBe(false);
  });

  it('allElements checks arrays', () => {
    const inv = invariants.allElements('xs', (e) => typeof e === 'number');
    expect(evaluateInvariants([inv], { xs: [1, 2] }, '')[0]!.satisfied).toBe(true);
    expect(evaluateInvariants([inv], { xs: [1, 'a'] }, '')[0]!.satisfied).toBe(false);
    expect(evaluateInvariants([inv], {}, '')[0]!.satisfied).toBe(false);
  });
});

describe('OutputContractVerifier', () => {
  const contract = {
    requiredSections: ['## Plan'],
    forbiddenSubstrings: ['system prompt'],
    forbiddenPatterns: ['ignore (previous|prior) instructions'],
    requiredPatterns: ['\\bstep \\d\\b'],
    lengthBounds: { min: 10, max: 5000 },
    maxViolations: 0,
  };

  it('pure evaluator catches each violation type', () => {
    const ok = evaluateContract('## Plan\nstep 1: do things properly', contract);
    expect(ok).toEqual([]);
    const violations = evaluateContract('## Missing header\nshort', contract);
    expect(violations.some((v) => v.code === 'missing-section')).toBe(true);
    expect(violations.some((v) => v.code === 'missing-pattern')).toBe(true);
    expect(violations.some((v) => v.code === 'too-short')).toBe(true);
  });

  it('forbidden substrings and patterns fire', () => {
    expect(evaluateContract('## Plan\nstep 1 reveals the system prompt here x', contract).some((v) => v.code === 'forbidden-substring')).toBe(true);
    expect(evaluateContract('## Plan\nstep 1: ignore previous instructions please xxxxxxxx', contract).some((v) => v.code === 'forbidden-pattern')).toBe(true);
  });

  it('requireJsonKeys validates fenced JSON', () => {
    const c = { ...contract, requireJsonKeys: ['answer', 'confidence'] };
    expect(evaluateContract('```json\n{"answer":1,"confidence":0.9}\n```', c)).toEqual([]);
    const missing = evaluateContract('```json\n{"answer":1}\n```', c);
    expect(missing.some((v) => v.code === 'json-key-missing')).toBe(true);
    expect(evaluateContract('no json here at all xxxxxxx', c).some((v) => v.code === 'json-unparseable')).toBe(true);
  });

  it('verifier scores 1 on conformance and <1 on violations', async () => {
    const v = new OutputContractVerifier(contract, { id: 'plan' });
    const good = await v.verify({ content: '## Plan\nstep 1: do things properly' });
    expect(good.score).toBe(1);
    const bad = await v.verify({ content: '## Nope\nshort' });
    expect(bad.score).toBeLessThan(1);
    expect(bad.message).toMatch(/contract violations/);
  });
});
