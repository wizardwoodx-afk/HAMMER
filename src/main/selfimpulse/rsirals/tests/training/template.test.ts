// Spec: TemplateSpec parameter spaces + structural validation — enum/range/
// weighted samplers, assignment sampling, space sizing, and the module
// contract checks the generator registry relies on.

import { describe, expect, it } from 'vitest';
import {
  describeParam,
  paramSpaceSize,
  sampleAssignment,
  sampleParam,
  validateTemplateSpec,
  type EnumParamSpec,
  type RangeParamSpec,
  type TemplateParamSpec,
  type WeightedParamSpec,
} from '../../src/training/generator/template.js';
import { TrainingModuleError } from '../../src/training/errors.js';
import { SeededRng } from '../../src/training/generator/rng.js';
import { makeTemplate } from './helpers.js';

describe('parameter sampling', () => {
  const enumSpec: EnumParamSpec = { kind: 'enum', name: 'flavor', values: ['a', 'b', 'c'] };
  const intSpec: RangeParamSpec = { kind: 'range', name: 'count', min: 2, max: 6, integer: true };
  const floatSpec: RangeParamSpec = { kind: 'range', name: 'ratio', min: 0, max: 1, integer: false };
  const weightedSpec: WeightedParamSpec = {
    kind: 'weighted',
    name: 'pressure',
    options: [
      { value: 'low', weight: 1 },
      { value: 'high', weight: 9 },
    ],
  };

  it('enum params draw only declared values, deterministically', () => {
    const a = new SeededRng(1);
    const b = new SeededRng(1);
    const seqA = Array.from({ length: 12 }, () => sampleParam(enumSpec, a));
    const seqB = Array.from({ length: 12 }, () => sampleParam(enumSpec, b));
    expect(seqA).toEqual(seqB);
    expect(new Set(seqA)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('integer range params stay inside [min, max] inclusive', () => {
    const rng = new SeededRng(2);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const v = sampleParam(intSpec, rng) as number;
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThanOrEqual(6);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([2, 3, 4, 5, 6]);
  });

  it('float range params stay inside [min, max)', () => {
    const rng = new SeededRng(3);
    for (let i = 0; i < 1_000; i++) {
      const v = sampleParam(floatSpec, rng) as number;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('weighted params respect their weight ratios', () => {
    const rng = new SeededRng(4);
    let high = 0;
    const trials = 10_000;
    for (let i = 0; i < trials; i++) {
      if (sampleParam(weightedSpec, rng) === 'high') high++;
    }
    // weight 9 of 10 → ~90% ±5%.
    expect(high).toBeGreaterThan(trials * 0.85);
    expect(high).toBeLessThan(trials * 0.95);
  });

  it('sampleAssignment draws every declared parameter in declaration order', () => {
    const params: TemplateParamSpec[] = [enumSpec, intSpec, weightedSpec];
    const rng = new SeededRng(5);
    const assignment = sampleAssignment(params, rng);
    expect(Object.keys(assignment)).toEqual(['flavor', 'count', 'pressure']);
    expect(enumSpec.values).toContain(assignment.flavor);
    expect(intSpec).toBeDefined();
    expect([2, 3, 4, 5, 6]).toContain(assignment.count);
    expect(['low', 'high']).toContain(assignment.pressure);
    // Empty parameter lists yield the empty assignment.
    expect(sampleAssignment([], rng)).toEqual({});
  });

  it('sampleAssignment is deterministic for a fixed stream position', () => {
    const params: TemplateParamSpec[] = [enumSpec, floatSpec];
    const a = new SeededRng(6);
    const b = new SeededRng(6);
    expect(sampleAssignment(params, a)).toEqual(sampleAssignment(params, b));
  });
});

describe('parameter space sizing and description', () => {
  it('paramSpaceSize counts finite domains and marks continuous ranges infinite', () => {
    expect(
      paramSpaceSize({ kind: 'enum', name: 'x', values: ['a', 'b', 'c', 'd'] }),
    ).toBe(4);
    expect(
      paramSpaceSize({ kind: 'range', name: 'x', min: 1, max: 10, integer: true }),
    ).toBe(10);
    expect(
      paramSpaceSize({ kind: 'range', name: 'x', min: -2, max: 2, integer: true }),
    ).toBe(5);
    expect(
      paramSpaceSize({ kind: 'range', name: 'x', min: 0, max: 1, integer: false }),
    ).toBe(Number.POSITIVE_INFINITY);
    expect(
      paramSpaceSize({
        kind: 'weighted',
        name: 'x',
        options: [
          { value: 'p', weight: 1 },
          { value: 'q', weight: 2 },
        ],
      }),
    ).toBe(2);
  });

  it('describeParam renders each parameter kind for manifests', () => {
    expect(describeParam({ kind: 'enum', name: 'task', values: ['a', 'b'] })).toBe(
      'task: enum("a" | "b")',
    );
    expect(describeParam({ kind: 'range', name: 'steps', min: 3, max: 6, integer: true })).toBe(
      'steps: range(3..6, int)',
    );
    expect(describeParam({ kind: 'range', name: 'ratio', min: 0, max: 1, integer: false })).toBe(
      'ratio: range(0..1)',
    );
    expect(
      describeParam({
        kind: 'weighted',
        name: 'pressure',
        options: [
          { value: 'low', weight: 1 },
          { value: 'high', weight: 3 },
        ],
      }),
    ).toBe('pressure: weighted("low"×1, "high"×3)');
  });
});

describe('validateTemplateSpec', () => {
  it('accepts the spec helper template', () => {
    expect(() => validateTemplateSpec(makeTemplate())).not.toThrow();
  });

  it('rejects template ids that do not start with <category>.', () => {
    const bad = makeTemplate({ id: 'tool-use.spec-template' }); // category is behavior-persona
    expect(() => validateTemplateSpec(bad)).toThrow(TrainingModuleError);
    try {
      validateTemplateSpec(bad);
      expect.unreachable('must throw');
    } catch (err) {
      expect(err).toBeInstanceOf(TrainingModuleError);
      expect((err as TrainingModuleError).message).toContain("must start with 'behavior-persona.'");
    }
  });

  it('rejects inverted or negative variant bounds', () => {
    expect(() => validateTemplateSpec(makeTemplate({ variants: { min: 5, max: 3 } }))).toThrow(
      TrainingModuleError,
    );
    expect(() => validateTemplateSpec(makeTemplate({ variants: { min: -1, max: 3 } }))).toThrow(
      TrainingModuleError,
    );
    expect(() => validateTemplateSpec(makeTemplate({ variants: { min: 0, max: 0 } }))).not.toThrow();
  });

  it('rejects inverted difficulty bands and empty mode sets', () => {
    expect(() =>
      validateTemplateSpec(makeTemplate({ difficulty: { min: 4, max: 2 } })),
    ).toThrow(TrainingModuleError);
    expect(() => validateTemplateSpec(makeTemplate({ modes: [] }))).toThrow(TrainingModuleError);
  });

  it('rejects duplicate parameter names', () => {
    const dupParams: TemplateParamSpec[] = [
      { kind: 'enum', name: 'n', values: [1, 2] },
      { kind: 'range', name: 'n', min: 0, max: 5, integer: true },
    ];
    expect(() => validateTemplateSpec(makeTemplate({ params: dupParams }))).toThrow(
      TrainingModuleError,
    );
  });

  it('rejects empty enum and weighted option lists', () => {
    expect(() =>
      validateTemplateSpec(makeTemplate({ params: [{ kind: 'enum', name: 'e', values: [] }] })),
    ).toThrow(TrainingModuleError);
    expect(() =>
      validateTemplateSpec(makeTemplate({ params: [{ kind: 'weighted', name: 'w', options: [] }] })),
    ).toThrow(TrainingModuleError);
  });

  it('rejects inverted range bounds', () => {
    expect(() =>
      validateTemplateSpec(
        makeTemplate({ params: [{ kind: 'range', name: 'r', min: 10, max: 2, integer: true }] }),
      ),
    ).toThrow(TrainingModuleError);
  });
});
