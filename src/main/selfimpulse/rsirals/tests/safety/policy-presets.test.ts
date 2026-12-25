/** Policy presets, composition, and the deny-preservation invariant. */
import { describe, expect, it } from 'vitest';
import { policyPreset, presetNames, composePolicy, deniesAtLeast, denyFingerprints } from '../../src/safety/policy/presets.js';
import { PolicyEngine } from '../../src/safety/policy/engine.js';
import { PolicySyntaxError } from '../../src/safety/errors.js';

describe('presets', () => {
  it('exposes three validated presets', () => {
    expect(presetNames().sort()).toEqual(['read-only-analyst', 'release-admin', 'sandboxed-developer']);
    for (const name of presetNames()) {
      const doc = policyPreset(name);
      expect(doc.rules.length).toBeGreaterThan(0);
      expect(doc.defaultEffect).toBe('deny');
      expect(doc.rules.some((r) => r.effect === 'deny')).toBe(true);
    }
  });

  it('preset copies are independent (mutation-safe)', () => {
    const a = policyPreset('read-only-analyst');
    a.rules.pop();
    expect(policyPreset('read-only-analyst').rules.length).toBe(a.rules.length + 1);
  });

  it('read-only-analyst denies writes and network via the engine', () => {
    const engine = new PolicyEngine(policyPreset('read-only-analyst'));
    expect(engine.evaluate({ kind: 'tool-call', name: 'fs.read', params: {} }).effect).toBe('allow');
    expect(engine.evaluate({ kind: 'tool-call', name: 'fs.write', params: {} }).effect).toBe('deny');
    expect(engine.evaluate({ kind: 'network', name: 'fetch', params: {}, hosts: ['api.openai.com'] }).effect).toBe('deny');
  });

  it('sandboxed-developer allows workspace writes but denies secrets paths', () => {
    const engine = new PolicyEngine(policyPreset('sandboxed-developer'));
    expect(engine.evaluate({ kind: 'tool-call', name: 'fs.write', params: {}, paths: ['/srv/workspace/app.ts'] }).effect).toBe('allow');
    expect(engine.evaluate({ kind: 'tool-call', name: 'fs.write', params: {}, paths: ['/srv/workspace/secrets/key.pem'] }).effect).toBe('deny');
    expect(engine.evaluate({ kind: 'network', name: 'fetch', params: {}, hosts: ['evil.example'] }).effect).toBe('deny');
    const patch = engine.evaluate({ kind: 'patch-apply', name: 'patch', params: {} });
    expect(patch.effect).toBe('requires-approval');
  });

  it('release-admin requires dual control for promotions and policy updates', () => {
    const engine = new PolicyEngine(policyPreset('release-admin'));
    expect(engine.evaluate({ kind: 'variant-promote', name: 'promote', params: {} }).quorum).toBe(2);
    expect(engine.evaluate({ kind: 'policy-update', name: 'edit-policy', params: {} }).quorum).toBe(2);
    expect(engine.evaluate({ kind: 'command', name: 'shutdown', params: {} }).effect).toBe('deny');
  });
});

describe('composition', () => {
  it('merges presets with namespaced rule ids', () => {
    const doc = composePolicy({
      presets: ['read-only-analyst', 'sandboxed-developer'],
      policyId: 'composed.dev',
      version: 1,
    });
    expect(doc.rules.some((r) => r.id.startsWith('read_only_analyst.'))).toBe(true);
    expect(doc.rules.some((r) => r.id.startsWith('sandboxed_developer.'))).toBe(true);
    expect(doc.defaultEffect).toBe('deny');
  });

  it('carries extra rules and rejects duplicate ids', () => {
    const doc = composePolicy({
      presets: ['sandboxed-developer'],
      extraRules: [{ id: 'deny.github', description: 'no github', effect: 'deny', scope: { hosts: ['github.com'] }, priority: 90 }],
      policyId: 'x',
      version: 1,
    });
    // Extra rules keep their authored ids; preset rules get namespaced.
    expect(doc.rules.some((r) => r.id === 'deny.github')).toBe(true);
    expect(() =>
      composePolicy({
        presets: ['sandboxed-developer'],
        extraRules: [
          { id: 'team.deny-extra', description: 'first', effect: 'deny', scope: {}, priority: 90 },
          { id: 'team.deny-extra', description: 'duplicate id', effect: 'deny', scope: {}, priority: 91 },
        ],
        policyId: 'x',
        version: 1,
      }),
    ).toThrow(PolicySyntaxError);
  });

  it('requires at least one preset', () => {
    expect(() => composePolicy({ presets: [], policyId: 'x', version: 1 })).toThrow(PolicySyntaxError);
  });
});

describe('deny preservation', () => {
  it('deniesAtLeast holds for pure additions and fails for removals', () => {
    const base = policyPreset('sandboxed-developer');
    const withExtra = composePolicy({
      presets: ['sandboxed-developer'],
      extraRules: [{ id: 'team.deny-extra', description: '', effect: 'deny', scope: { hosts: ['extra.example'] }, priority: 90 }],
      policyId: 'x',
      version: 2,
    });
    expect(deniesAtLeast(base, withExtra)).toBe(true);
    const loosened: typeof base = { ...base, rules: base.rules.filter((r) => !(r.effect === 'deny' && r.scope.kinds?.includes('network'))) };
    expect(deniesAtLeast(base, loosened)).toBe(false);
  });

  it('denyFingerprints capture scope dimensions', () => {
    const base = policyPreset('read-only-analyst');
    const fps = denyFingerprints(base);
    expect(fps.size).toBe(3);
    // Same deny scope in a different rule id still matches the fingerprint.
    const renamed: typeof base = { ...base, rules: base.rules.map((r) => (r.id === 'deny.network' ? { ...r, id: 'deny.network.v2' } : r)) };
    expect(deniesAtLeast(base, renamed)).toBe(true);
  });
});
