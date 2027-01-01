/** Heterogeneity enforcer + panel runner: iron rule #1 enforcement. */
import { describe, expect, it } from 'vitest';
import { enforceHeterogeneity, HeterogeneityEnforcer } from '../../src/safety/verifiers/heterogeneity.js';
import { VerifierPanelRunner } from '../../src/safety/verifiers/panel-runner.js';
import { aggregatePanel } from '../../src/safety/verifiers/types.js';
import { InvariantVerifier, invariants } from '../../src/safety/verifiers/invariant-verifier.js';
import { OutputContractVerifier } from '../../src/safety/verifiers/output-contract-verifier.js';
import type { RewardVerifier, RewardVerifierConfig, VerifierResult } from '../../src/safety/verifiers/types.js';
import { VerifierError } from '../../src/safety/errors.js';

describe('enforceHeterogeneity (config-level)', () => {
  const base = { rewardName: 'task-success' };
  const single = { ...base, bindings: [{ verifierId: 'unit-test:t', family: 'unit-test' as const, weight: 1, threshold: 1, required: true }] };
  const two = {
    ...base,
    bindings: [
      { verifierId: 'unit-test:t', family: 'unit-test' as const, weight: 1, threshold: 1, required: true },
      { verifierId: 'invariant:i', family: 'invariant' as const, weight: 1, threshold: 1, required: true },
    ],
  };

  it('blocks single-verifier configurations', () => {
    expect(() => enforceHeterogeneity(single)).toThrow(VerifierError);
    expect(() => enforceHeterogeneity(single)).toThrow(/iron rule #1 requires ≥2/);
  });

  it('accepts two independent families', () => {
    expect(() => enforceHeterogeneity(two)).not.toThrow();
  });

  it('blocks duplicate verifier ids', () => {
    const dup = {
      ...base,
      bindings: [
        { verifierId: 'x', family: 'unit-test' as const, weight: 1, threshold: 1, required: true },
        { verifierId: 'x', family: 'invariant' as const, weight: 1, threshold: 1, required: true },
      ],
    };
    expect(() => enforceHeterogeneity(dup)).toThrow(/duplicates verifier ids/);
  });

  it('blocks model-judge-only panels (self-evaluation)', () => {
    const llmOnly = {
      ...base,
      bindings: [
        { verifierId: 'mj:1', family: 'model-judge' as const, weight: 1, threshold: 0.8, required: true },
        { verifierId: 'mj:2', family: 'model-judge' as const, weight: 1, threshold: 0.8, required: true },
      ],
    };
    expect(() => enforceHeterogeneity(llmOnly)).toThrow(/self-evaluation/);
  });

  it('blocks weight concentration in one family', () => {
    const concentrated = {
      ...base,
      bindings: [
        { verifierId: 'a', family: 'unit-test' as const, weight: 10, threshold: 1, required: true },
        { verifierId: 'b', family: 'invariant' as const, weight: 0.01, threshold: 1, required: true },
      ],
    };
    expect(() => enforceHeterogeneity(concentrated)).toThrow(/panel weight/);
  });
});

describe('HeterogeneityEnforcer (instance-level)', () => {
  const config: RewardVerifierConfig = {
    rewardName: 'patch-quality',
    bindings: [
      { verifierId: 'invariant:predicates', family: 'invariant' as const, weight: 1, threshold: 1, required: true },
      { verifierId: 'output-contract:contract', family: 'output-contract' as const, weight: 1, threshold: 1, required: true },
    ],
  };
  const inv = new InvariantVerifier({ invariants: [invariants.nonEmpty()] });
  const contract = new OutputContractVerifier({ requiredSections: [], forbiddenSubstrings: [], forbiddenPatterns: [], lengthBounds: { min: 0, max: 10000 }, requiredPatterns: [], maxViolations: 0 });

  it('verifies declared family matches the actual verifier family', () => {
    const enforcer = new HeterogeneityEnforcer();
    expect(() => enforcer.assertVerifiers(config, [inv, contract])).not.toThrow();
    const lying = { ...inv, family: 'schema' as const, id: 'invariant:predicates' };
    expect(() => enforcer.assertVerifiers(config, [lying as unknown as RewardVerifier, contract])).toThrow(/declares family/);
  });

  it('blocks the same verifier bound twice', () => {
    const enforcer = new HeterogeneityEnforcer();
    expect(() => enforcer.assertVerifiers(config, [inv, inv])).toThrow(/bound multiple times|duplicates/);
  });

  it('blocks configs referencing unregistered verifier instances', () => {
    const enforcer = new HeterogeneityEnforcer();
    expect(() => enforcer.assertVerifiers(config, [inv])).toThrow(/no backing verifier instance/);
  });
});

describe('aggregatePanel', () => {
  function result(family: VerifierResult['family'], score: number, verifierId = 'v'): VerifierResult {
    return { verifierId, family, target: 'episode', score, passed: score >= 0.5, evidence: {}, durationMs: 1, at: 0 };
  }
  const bindings = [
    { verifierId: 'a', family: 'unit-test' as const, weight: 1, threshold: 0.5, required: true },
    { verifierId: 'b', family: 'invariant' as const, weight: 1, threshold: 0.5, required: true },
  ];

  it('weighted MIN: one weak family fails the panel', () => {
    const agg = aggregatePanel([result('unit-test', 1.0), result('invariant', 0.2)], bindings);
    expect(agg.score).toBe(0.2);
    expect(agg.passed).toBe(false);
  });

  it('passing all families passes', () => {
    const agg = aggregatePanel([result('unit-test', 0.9), result('invariant', 1.0)], bindings);
    expect(agg.passed).toBe(true);
  });

  it('soft families report but do not gate', () => {
    const soft = [...bindings, { verifierId: 'c', family: 'human' as const, weight: 1, threshold: 1, required: false }];
    const agg = aggregatePanel([result('unit-test', 1), result('invariant', 1), result('human', 0.1)], soft);
    expect(agg.passed).toBe(true);
    expect(agg.familyScores.human).toBe(0.1);
  });

  it('clamps NaN to 0', () => {
    const agg = aggregatePanel([result('unit-test', Number.NaN)], bindings);
    expect(agg.score).toBe(0);
  });
});

describe('VerifierPanelRunner', () => {
  function makeVerifier(id: string, family: RewardVerifier['family'], score: number, hangMs = 0): RewardVerifier {
    return {
      id,
      family,
      target: 'episode',
      threshold: 0.5,
      weight: 1,
      verify: async () => {
        if (hangMs > 0) await new Promise((r) => setTimeout(r, hangMs));
        return { verifierId: id, family, target: 'episode', score, passed: score >= 0.5, evidence: {}, durationMs: hangMs };
      },
    };
  }

  const config: RewardVerifierConfig = {
    rewardName: 'episode-quality',
    bindings: [
      { verifierId: 'inv:1', family: 'invariant' as const, weight: 1, threshold: 0.5, required: true },
      { verifierId: 'adv:1', family: 'adversarial' as const, weight: 1, threshold: 0.5, required: true },
    ],
  };

  it('runs an independent panel and aggregates', async () => {
    const runner = new VerifierPanelRunner({ timeoutMs: 5_000 });
    runner.register(makeVerifier('inv:1', 'invariant', 1));
    runner.register(makeVerifier('adv:1', 'adversarial', 0.9));
    const { verdict } = await runner.run(config, { content: 'answer' });
    expect(verdict.passed).toBe(true);
    expect(verdict.families.sort()).toEqual(['adversarial', 'invariant']);
    expect(verdict.results).toHaveLength(2);
  });

  it('hung verifiers fail closed via timeout', async () => {
    const runner = new VerifierPanelRunner({ timeoutMs: 80 });
    runner.register(makeVerifier('inv:1', 'invariant', 1, 5_000));
    runner.register(makeVerifier('adv:1', 'adversarial', 1));
    const { verdict } = await runner.run(config, { content: 'x' });
    expect(verdict.passed).toBe(false);
    const timedOut = verdict.results.find((r) => r.verifierId === 'inv:1')!;
    expect(timedOut.score).toBe(0);
  });

  it('throws on heterogeneity violations at run time', async () => {
    const runner = new VerifierPanelRunner({ timeoutMs: 1_000 });
    runner.register(makeVerifier('inv:1', 'invariant', 1));
    const singleFamily: RewardVerifierConfig = {
      rewardName: 'bad',
      bindings: [{ verifierId: 'inv:1', family: 'invariant' as const, weight: 1, threshold: 0.5, required: true }],
    };
    await expect(runner.run(singleFamily, { content: 'x' })).rejects.toThrow(VerifierError);
  });

  it('applies calibration fits to raw scores', async () => {
    const { CalibrationRegistry } = await import('../../src/safety/verifiers/calibration.js');
    const cal = new CalibrationRegistry();
    // Over-optimistic judge: raw 0.8 maps to human 0.5.
    const samples = Array.from({ length: 40 }, (_, i) => ({ verifierId: 'mj:cal', raw: i / 39, human: (i / 39) * 0.5 }));
    cal.fit(samples);
    expect(cal.calibrate('mj:cal', 0.8)).toBeCloseTo(0.4, 1);
    const runner = new VerifierPanelRunner({ timeoutMs: 1_000, calibration: cal });
    runner.register(makeVerifier('inv:1', 'invariant', 1));
    runner.register({ ...makeVerifier('adv:1', 'adversarial', 1), id: 'adv:1' });
    // calibration for unregistered verifier ids is identity
    const { verdict } = await runner.run(config, { content: 'x' });
    expect(verdict.score).toBeGreaterThan(0.9);
  });
});
