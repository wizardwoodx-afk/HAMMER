/** Policy DSL: YAML/JSON parsing, scoping, engine decisions with explanations, versioning. */
import { describe, expect, it } from 'vitest';
import { parsePolicyDocument, globMatch, scopeApplies, riskExceeds, RISK_ORDER, type PolicyDocument } from '../../src/safety/policy/dsl.js';
import { PolicyEngine } from '../../src/safety/policy/engine.js';
import { PolicyVersionLedger, policyContentHash } from '../../src/safety/policy/versions.js';
import { parseYaml } from '../../src/safety/policy/yaml.js';
import { PolicySyntaxError } from '../../src/safety/errors.js';
import { PolicyViolationError } from '../../src/core/index.js';
import { MemorySafetyKvStore } from '../../src/safety/ports.js';

const YAML_DOC = `
# RSIRALS core policy
policyId: core
version: 1
defaultEffect: deny
rules:
  - id: allow-read-tools
    description: read-only tools always allowed
    effect: allow
    scope:
      kinds: [tool-call]
      names: ["fs.read", "search.*"]
    priority: 10
  - id: deny-shell
    description: no shell commands
    effect: deny
    scope:
      kinds: [command]
    priority: 20
  - id: approve-patches
    description: patches need a human
    effect: requires-approval
    scope:
      kinds: [patch-apply]
    priority: 15
    quorum: 2
  - id: spend-governed
    description: model calls rate-limited and budgeted
    effect: allow
    scope:
      kinds: [network]
      names: ["model.complete"]
    priority: 5
    rate: { maxCalls: 3, windowMs: 1000 }
    budget: { maxSpend: 10, windowMs: 1000 }
`;

function engine(): PolicyEngine {
  return new PolicyEngine(parsePolicyDocument(YAML_DOC));
}

describe('YAML subset parser + DSL validation', () => {
  it('parses the policy document', () => {
    const doc = parsePolicyDocument(YAML_DOC);
    expect(doc.policyId).toBe('core');
    expect(doc.defaultEffect).toBe('deny');
    expect(doc.rules).toHaveLength(4);
    expect(doc.rules[3]!.rate).toEqual({ maxCalls: 3, windowMs: 1000 });
  });

  it('parses JSON documents too', () => {
    const doc = parsePolicyDocument(JSON.stringify({ policyId: 'j', version: 1, rules: [{ id: 'r1', effect: 'allow', scope: {} }] }));
    expect(doc.policyId).toBe('j');
  });

  it('handles scalars, comments, and inline lists', () => {
    expect(parseYaml('a: 1 # comment\nb: "quoted # hash"\nc: [1, two, true]\nd: null')).toEqual({ a: 1, b: 'quoted # hash', c: [1, 'two', true], d: null });
  });

  it('rejects invalid documents with precise errors', () => {
    expect(() => parsePolicyDocument('policyId: x\nversion: 1\nrules: []')).toThrow(PolicySyntaxError);
    expect(() => parsePolicyDocument('policyId: x\nversion: 1\nrules:\n  - id: r1\n    effect: maybe\n    scope: {}')).toThrow(PolicySyntaxError);
  });

  it('duplicate rule ids are rejected', () => {
    expect(() => parsePolicyDocument(JSON.stringify({ policyId: 'x', version: 1, rules: [
      { id: 'dup', effect: 'allow', scope: {} },
      { id: 'dup', effect: 'deny', scope: {} },
    ] }))).toThrow(/duplicate rule id/);
  });
});

describe('scoping predicates', () => {
  it('glob matching', () => {
    expect(globMatch('fs.*', 'fs.read')).toBe(true);
    expect(globMatch('fs.*', 'net.read')).toBe(false);
    expect(globMatch('a+b', 'aab')).toBe(false);
  });

  it('scopeApplies checks all dimensions', () => {
    const scope = { kinds: ['tool-call' as const], names: ['fs.*'], paths: ['workspace/'], maxSpendPerCall: 5 };
    expect(scopeApplies(scope, { kind: 'tool-call', name: 'fs.read', paths: ['workspace/a.txt'] })).toBe(true);
    expect(scopeApplies(scope, { kind: 'command', name: 'fs.read', paths: ['workspace/a.txt'] })).toBe(false);
    expect(scopeApplies(scope, { kind: 'tool-call', name: 'net.call', paths: ['workspace/'] })).toBe(false);
    expect(scopeApplies(scope, { kind: 'tool-call', name: 'fs.read', paths: ['outside/a.txt'] })).toBe(false);
    expect(scopeApplies(scope, { kind: 'tool-call', name: 'fs.read', paths: ['workspace/'], spend: 9 })).toBe(false);
    expect(scopeApplies(scope, { kind: 'tool-call', name: 'fs.read', paths: ['workspace/'], spend: 4 })).toBe(true);
  });

  it('risk ordering', () => {
    expect(riskExceeds('high', 'medium')).toBe(true);
    expect(riskExceeds('low', 'medium')).toBe(false);
    expect(riskExceeds('critical', undefined)).toBe(false);
    expect(RISK_ORDER.critical).toBeGreaterThan(RISK_ORDER.low);
  });
});

describe('PolicyEngine decisions', () => {
  it('allows scoped tool calls with an explanation', () => {
    const d = engine().evaluate({ kind: 'tool-call', name: 'fs.read', params: {} }, 1000);
    expect(d.effect).toBe('allow');
    expect(d.matchedRule).toBe('allow-read-tools');
    expect(d.explanation.some((e) => e.ruleId === 'allow-read-tools' && e.matched)).toBe(true);
  });

  it('deny wins over lower-priority allow (shell commands denied)', () => {
    const d = engine().evaluate({ kind: 'command', name: 'rm', params: {} }, 1000);
    expect(d.effect).toBe('deny');
    expect(d.matchedRule).toBe('deny-shell');
  });

  it('patch-apply requires approval with quorum 2', () => {
    const d = engine().evaluate({ kind: 'patch-apply', name: 'patch.apply', params: {} }, 1000);
    expect(d.effect).toBe('requires-approval');
    expect(d.quorum).toBe(2);
  });

  it('deny-by-default when nothing matches', () => {
    const d = engine().evaluate({ kind: 'network', name: 'unknown.call', params: {} }, 1000);
    expect(d.effect).toBe('deny');
    expect(d.matchedRule).toBe('default');
  });

  it('rate limits deny after maxCalls within the window', () => {
    const e = engine();
    for (let i = 0; i < 3; i++) {
      expect(e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'agent-1' }, 1000 + i).effect).toBe('allow');
    }
    const denied = e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'agent-1' }, 1800);
    expect(denied.effect).toBe('deny');
    expect(denied.matchedRule).toBe('spend-governed');
    expect(denied.explanation.at(-1)!.detail).toMatch(/rate limit/);
    // window slides: calls after windowMs reset
    expect(e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'agent-1' }, 2200).effect).toBe('allow');
  });

  it('budget exhaustion denies spend-heavy calls', () => {
    const e = engine();
    expect(e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'a', spend: 6 }, 1000).effect).toBe('allow');
    expect(e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'a', spend: 6 }, 1100).effect).toBe('deny');
  });

  it('subjects have independent counters', () => {
    const e = engine();
    for (let i = 0; i < 3; i++) e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'a' }, 1000 + i);
    expect(e.evaluate({ kind: 'network', name: 'model.complete', params: {}, subject: 'b' }, 1400).effect).toBe('allow');
  });

  it('risk escalation promotes allow → requires-approval', () => {
    const doc: PolicyDocument = {
      policyId: 'risk', version: 1, defaultEffect: 'deny',
      rules: [{ id: 'allow-medium', description: '', effect: 'allow', scope: { kinds: ['tool-call'] }, priority: 1, maxRisk: 'medium' }],
    };
    const e = new PolicyEngine(doc);
    expect(e.evaluate({ kind: 'tool-call', name: 'x', params: {}, risk: 'low' }, 1).effect).toBe('allow');
    expect(e.evaluate({ kind: 'tool-call', name: 'x', params: {}, risk: 'high' }, 1).effect).toBe('requires-approval');
  });

  it('enforceOrThrow throws PolicyViolationError on deny', () => {
    expect(() => engine().enforceOrThrow({ kind: 'command', name: 'rm -rf /', params: {} }, 1)).toThrow(PolicyViolationError);
    expect(() => engine().enforceOrThrow({ kind: 'tool-call', name: 'fs.read', params: {} }, 1)).not.toThrow();
  });
});

describe('PolicyVersionLedger', () => {
  function doc(version: number, rule = 'r1'): PolicyDocument {
    return { policyId: 'core', version, defaultEffect: 'deny', rules: [{ id: rule, description: '', effect: 'allow', scope: { names: ['x'] }, priority: 0 }] };
  }

  it('registers initial then activates chained versions', async () => {
    const ledger = new PolicyVersionLedger(new MemorySafetyKvStore());
    const v1 = await ledger.registerInitial(doc(1), 'human:a', 100);
    expect(v1.parentHash).toBeNull();
    const v2 = await ledger.activate(doc(2, 'r2'), 'human:b', 200);
    expect(v2.parentHash).toBe(v1.contentHash);
    expect(await ledger.active('core')).toMatchObject({ version: 2 });
    expect(await ledger.list('core')).toHaveLength(2);
  });

  it('verifyChain detects document mutation', async () => {
    const ledger = new PolicyVersionLedger(new MemorySafetyKvStore());
    await ledger.registerInitial(doc(1), 'human:a', 100);
    await ledger.activate({ ...doc(2, 'r2'), rules: [{ id: 'r2', description: '', effect: 'deny', scope: {}, priority: 0 }] }, 'human:b', 200);
    const v2 = (await ledger.active('core'))!;
    // mutate the stored document without updating the hash
    const mutated = { ...v2, document: { ...v2.document, defaultEffect: 'allow' as const } };
    const broken = new PolicyVersionLedger(new MemorySafetyKvStore());
    await broken.registerInitial(doc(1), 'human:a', 100);
    await (broken as unknown as { store: { put(k: string, v: string): Promise<void> } }).store.put('policy-version:core:2', JSON.stringify(mutated));
    expect((await broken.verifyChain('core')).ok).toBe(false);
  });

  it('policyContentHash is canonical-stable', () => {
    const a = doc(1);
    const reordered = { rules: a.rules, defaultEffect: a.defaultEffect, version: a.version, policyId: a.policyId };
    expect(policyContentHash(a)).toBe(policyContentHash(reordered as PolicyDocument));
  });
});
