// Spec: VariantExpander — cartesian enumeration of small parameter spaces,
// deterministic sampling of continuous ones, content-hash dedupe across
// parameter paths, variant-bound enforcement and provenance stamping.

import { describe, expect, it } from 'vitest';
import { DatasetGenerationError, TrainingModuleError } from '../../src/training/errors.js';
import { expandTemplate, draftContentHash } from '../../src/training/generator/variant-expander.js';
import type { TemplateSpec } from '../../src/training/generator/template.js';
import { makeTemplate, validRender } from './helpers.js';

const OPTS = { seed: 12345, moduleId: 'spec.module' };

describe('enumerated expansion', () => {
  it('fully enumerates small finite parameter spaces in declaration order', () => {
    const template: TemplateSpec = makeTemplate({
      params: [
        { kind: 'enum', name: 'a', values: [1, 2] },
        { kind: 'enum', name: 'b', values: ['x', 'y'] },
      ],
      variants: { min: 4, max: 4 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `a=${String(ctx.params.a)} b=${String(ctx.params.b)}` }),
    });
    const result = expandTemplate(template, OPTS);
    expect(result.exhausted).toBe(true);
    expect(result.duplicates).toBe(0);
    expect(result.attempts).toBe(4);
    expect(result.variants.map((v) => v.params)).toEqual([
      { a: 1, b: 'x' },
      { a: 1, b: 'y' },
      { a: 2, b: 'x' },
      { a: 2, b: 'y' },
    ]);
  });

  it('enumerates integer ranges like enums', () => {
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'range', name: 'n', min: 1, max: 3, integer: true }],
      variants: { min: 3, max: 3 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `n=${String(ctx.params.n)}` }),
    });
    const result = expandTemplate(template, OPTS);
    expect(result.exhausted).toBe(true);
    expect(result.variants.map((v) => v.params.n)).toEqual([1, 2, 3]);
  });

  it('enumerates weighted options like enums', () => {
    const template: TemplateSpec = makeTemplate({
      params: [
        {
          kind: 'weighted',
          name: 'pressure',
          options: [
            { value: 'low', weight: 3 },
            { value: 'high', weight: 1 },
          ],
        },
      ],
      variants: { min: 2, max: 2 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `p=${String(ctx.params.pressure)}` }),
    });
    const result = expandTemplate(template, OPTS);
    expect(result.exhausted).toBe(true);
    expect(result.variants.map((v) => v.params.pressure).sort()).toEqual(['high', 'low']);
  });

  it('caps the variant count below the space size via sampling', () => {
    // 6 combos > target 3 → sampling; the cap limits the produced variants.
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'enum', name: 'a', values: [1, 2, 3, 4, 5, 6] }],
      variants: { min: 2, max: 6 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `a=${String(ctx.params.a)}` }),
    });
    const result = expandTemplate(template, { ...OPTS, maxVariants: 3 });
    expect(result.variants).toHaveLength(3);
    expect(result.exhausted).toBe(false);
    expect(new Set(result.variants.map((v) => v.params.a)).size).toBe(3);
    for (const v of result.variants) expect([1, 2, 3, 4, 5, 6]).toContain(v.params.a);
    // The cap also relaxes the minimum to the target.
    expect(result.variants.length).toBeGreaterThanOrEqual(Math.min(template.variants.min, 3));
  });

  it('enumerates the full space when the cap equals or exceeds it', () => {
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'enum', name: 'a', values: [1, 2, 3, 4] }],
      variants: { min: 2, max: 6 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `a=${String(ctx.params.a)}` }),
    });
    const result = expandTemplate(template, { ...OPTS, maxVariants: 4 });
    expect(result.exhausted).toBe(true);
    expect(result.variants.map((v) => v.params.a)).toEqual([1, 2, 3, 4]);
    expect(result.duplicates).toBe(0);
  });

  it('stops enumeration early when the space exceeds the target (sampling instead)', () => {
    // 12 combos > target 4 → the expander samples instead of enumerating.
    const template: TemplateSpec = makeTemplate({
      params: [
        { kind: 'enum', name: 'a', values: [1, 2, 3, 4] },
        { kind: 'enum', name: 'b', values: ['p', 'q', 'r'] },
      ],
      variants: { min: 4, max: 4 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `a=${String(ctx.params.a)} b=${String(ctx.params.b)}` }),
    });
    const first = expandTemplate(template, OPTS);
    const second = expandTemplate(template, OPTS);
    expect(first.exhausted).toBe(false);
    expect(first.variants).toHaveLength(4);
    expect(first.duplicates).toBe(0);
    // Sampled expansion is deterministic for a fixed seed.
    expect(first.variants.map((v) => v.params)).toEqual(second.variants.map((v) => v.params));
    // Sampled params still come from the declared spaces.
    for (const v of first.variants) {
      expect([1, 2, 3, 4]).toContain(v.params.a);
      expect(['p', 'q', 'r']).toContain(v.params.b);
    }
  });
});

describe('sampled expansion', () => {
  it('samples continuous parameter spaces deterministically', () => {
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'range', name: 'r', min: 0, max: 100, integer: false }],
      variants: { min: 5, max: 5 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `r=${String(ctx.params.r)}` }),
    });
    const a = expandTemplate(template, OPTS);
    const b = expandTemplate(template, OPTS);
    expect(a.exhausted).toBe(false);
    expect(a.variants).toHaveLength(5);
    expect(a.duplicates).toBe(0);
    expect(a.variants.map((v) => v.params.r)).toEqual(b.variants.map((v) => v.params.r));
    expect(a.variants.map((v) => v.contentHash)).toEqual(b.variants.map((v) => v.contentHash));
    // Different seed → different sampled values.
    const c = expandTemplate(template, { ...OPTS, seed: 999 });
    expect(c.variants.map((v) => v.params.r)).not.toEqual(a.variants.map((v) => v.params.r));
  });

  it('honours a custom attempt cap', () => {
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'range', name: 'r', min: 0, max: 1, integer: false }],
      variants: { min: 2, max: 4 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `r=${String(ctx.params.r)}` }),
    });
    const result = expandTemplate(template, { ...OPTS, maxAttempts: 2 });
    expect(result.attempts).toBeLessThanOrEqual(2);
    expect(result.variants).toHaveLength(2);
  });
});

describe('content-hash dedupe', () => {
  it('collapses renders with identical content (provenance excluded)', () => {
    // The render ignores its parameters: every attempt yields the same
    // content, so expansion keeps exactly one variant and counts the rest.
    // 8 combos > target 4 → sampling until the attempt cap.
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'enum', name: 'a', values: [1, 2, 3, 4, 5, 6, 7, 8] }],
      variants: { min: 1, max: 4 },
      render: () => validRender('behavior-persona'),
    });
    const result = expandTemplate(template, OPTS);
    expect(result.variants).toHaveLength(1);
    // attemptsCap = max(target * 4, min + 8) = max(16, 9) = 16.
    expect(result.attempts).toBe(16);
    expect(result.duplicates).toBe(15);
    expect(result.exhausted).toBe(false);
  });

  it('throws DatasetGenerationError when the minimum cannot be reached', () => {
    const template: TemplateSpec = makeTemplate({
      params: [{ kind: 'enum', name: 'a', values: [1, 2] }],
      variants: { min: 3, max: 4 },
      render: () => validRender('behavior-persona'),
    });
    expect(() => expandTemplate(template, OPTS)).toThrow(DatasetGenerationError);
    try {
      expandTemplate(template, OPTS);
      expect.unreachable('must throw');
    } catch (err) {
      const e = err as DatasetGenerationError;
      expect(e).toBeInstanceOf(DatasetGenerationError);
      expect(e.message).toContain('cannot satisfy variant minimum');
      expect(e.details.templateId).toBe(template.id);
      expect(e.details.produced).toBe(1);
    }
  });

  it('draftContentHash ignores sourceTemplate but tracks content', () => {
    const base = validRender('behavior-persona');
    const h = draftContentHash(base);
    expect(draftContentHash(validRender('behavior-persona'))).toBe(h);
    expect(draftContentHash(validRender('behavior-persona', { final: 'a different answer' }))).not.toBe(h);
    expect(h).toMatch(/^[0-9a-f]{24}$/); // 12-byte short hash
  });
});

describe('provenance + contract enforcement', () => {
  it('stamps template id, module id, variant seed and variant id', () => {
    const template: TemplateSpec = makeTemplate({
      variants: { min: 2, max: 2 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `variant ${ctx.index}` }),
    });
    const result = expandTemplate(template, OPTS);
    expect(result.variants).toHaveLength(2);
    for (const [i, variant] of result.variants.entries()) {
      expect(variant.draft.sourceTemplate.templateId).toBe(template.id);
      expect(variant.draft.sourceTemplate.moduleId).toBe('spec.module');
      expect(variant.draft.sourceTemplate.variantSeed).toBe(OPTS.seed);
      expect(variant.draft.sourceTemplate.variantId).toBe(variant.variantId);
      expect(variant.variantSeed).toBe(OPTS.seed);
      expect(variant.index).toBe(i);
      expect(variant.variantId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('rejects renders with the wrong category', () => {
    const template: TemplateSpec = makeTemplate({
      render: () => validRender('channel-etiquette'), // template declares behavior-persona
    });
    try {
      expandTemplate(template, OPTS);
      expect.unreachable('must throw');
    } catch (err) {
      expect(err).toBeInstanceOf(TrainingModuleError);
      expect((err as TrainingModuleError).message).toContain("renders category 'channel-etiquette'");
    }
  });

  it('rejects renders outside the declared difficulty band', () => {
    const template: TemplateSpec = makeTemplate({
      difficulty: { min: 1, max: 2 },
      render: () => validRender('behavior-persona', { difficulty: 5 }),
    });
    expect(() => expandTemplate(template, OPTS)).toThrow(TrainingModuleError);
  });

  it('rejects renders with a mode the template does not declare', () => {
    const template: TemplateSpec = makeTemplate({
      modes: ['personal'],
      render: () => validRender('behavior-persona', { mode: 'enterprise' }),
    });
    expect(() => expandTemplate(template, OPTS)).toThrow(TrainingModuleError);
  });

  it("rejects 'both' renders when the template covers only one mode", () => {
    const template: TemplateSpec = makeTemplate({
      modes: ['personal'],
      render: () => validRender('behavior-persona', { mode: 'both' }),
    });
    expect(() => expandTemplate(template, OPTS)).toThrow(TrainingModuleError);
  });

  it("accepts 'both' renders when the template covers personal and enterprise", () => {
    const template: TemplateSpec = makeTemplate({
      modes: ['personal', 'enterprise'],
      render: (ctx) => validRender('behavior-persona', { mode: 'both', userTurn: `both-modes ${ctx.index}` }),
    });
    const result = expandTemplate(template, { ...OPTS, maxVariants: 2 });
    expect(result.variants.length).toBeGreaterThan(0);
    expect(result.variants[0]!.draft.mode).toBe('both');
  });

  it('accepts concrete-mode renders when the template declares both', () => {
    const template: TemplateSpec = makeTemplate({
      modes: ['both'],
      render: (ctx) => validRender('behavior-persona', { mode: 'personal', userTurn: `from-both ${ctx.index}` }),
    });
    const result = expandTemplate(template, { ...OPTS, maxVariants: 1 });
    expect(result.variants[0]!.draft.mode).toBe('personal');
  });
});
