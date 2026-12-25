// Spec: GeneratorRegistry — module registration contracts, seeded batch
// generation with typed progress events + AbortSignal, category/mode filters,
// and the deterministic generation manifest (content hashes, totals).

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry, expandModes, type GenerationProgressEvent } from '../../src/training/generator/registry.js';
import {
  buildGenerationManifest,
  buildTemplateEntry,
  serializeGenerationManifest,
} from '../../src/training/generator/manifest.js';
import { templateVariantSeed } from '../../src/training/generator/rng.js';
import { validateTrainingContentModule, type TrainingContentModule } from '../../src/training/module.js';
import { TrainingModuleError } from '../../src/training/errors.js';
import { sha256 } from '../../src/core/utils/crypto.js';
import { canonicalize } from '../../src/core/utils/canonical.js';
import { makeTemplate, validRender } from './helpers.js';

function makeModule(
  id: string,
  templates: TrainingContentModule['templates'],
  categories?: TrainingContentModule['categories'],
): TrainingContentModule {
  return { id, categories: categories ?? [...new Set(templates.map((t) => t.category))], templates };
}

/** Two-template module: 3 behavior-persona variants + 2 tool-use variants. */
function specModule(): TrainingContentModule {
  return makeModule('spec.module', [
    makeTemplate({
      id: 'behavior-persona.spec-a',
      params: [{ kind: 'enum', name: 'n', values: [1, 2, 3] }],
      variants: { min: 3, max: 3 },
      render: (ctx) => validRender('behavior-persona', { userTurn: `spec a n=${String(ctx.params.n)}` }),
    }),
    makeTemplate({
      id: 'tool-use.spec-b',
      category: 'tool-use',
      params: [{ kind: 'enum', name: 'n', values: [1, 2] }],
      variants: { min: 2, max: 2 },
      render: (ctx) => validRender('tool-use', { userTurn: `spec b n=${String(ctx.params.n)}` }),
    }),
  ]);
}

describe('module registration', () => {
  it('registers modules and lists their templates in order', () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    expect(registry.size).toBe(2);
    expect(registry.listTemplates().map((t) => t.id)).toEqual(['behavior-persona.spec-a', 'tool-use.spec-b']);
    expect(registry.listTemplates('behavior-persona').map((t) => t.id)).toEqual(['behavior-persona.spec-a']);
    const descriptor = registry.listTemplates('tool-use')[0]!;
    expect(descriptor.moduleId).toBe('spec.module');
    expect(descriptor.params).toEqual(['n']);
    expect(descriptor.variants).toEqual({ min: 2, max: 2 });
  });

  it('rejects duplicate module and template ids', () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    expect(() => registry.registerModule(specModule())).toThrow(TrainingModuleError);
    const other = makeModule('spec.module-b', [
      makeTemplate({ id: 'behavior-persona.spec-a', variants: { min: 1, max: 1 } }),
    ]);
    expect(() => registry.registerModule(other)).toThrow(TrainingModuleError);
  });

  it('rejects templates whose category the module does not list', () => {
    const module = makeModule('spec.module-c', [makeTemplate({ id: 'behavior-persona.spec-c' })], ['tool-use']);
    const registry = new GeneratorRegistry();
    expect(() => registry.registerModule(module)).toThrow(TrainingModuleError);
  });

  it('rejects structurally invalid templates before mutating the registry', () => {
    const registry = new GeneratorRegistry();
    const before = registry.size;
    const bad = makeModule('spec.module-d', [
      makeTemplate({ id: 'tool-use.wrong-prefix', category: 'behavior-persona' }),
    ]);
    expect(() => registry.registerModule(bad)).toThrow(TrainingModuleError);
    expect(registry.size).toBe(before);
  });
});

describe('validateTrainingContentModule', () => {
  it('accepts well-formed modules', () => {
    expect(() => validateTrainingContentModule(specModule())).not.toThrow();
    expect(() => validateTrainingContentModule(makeModule('a.b.c', specModule().templates))).not.toThrow();
  });

  it('rejects bad ids, empty declarations and unknown categories', () => {
    expect(() => validateTrainingContentModule(makeModule('Bad Id', []))).toThrow(TrainingModuleError);
    expect(() => validateTrainingContentModule(makeModule('', []))).toThrow(TrainingModuleError);
    expect(() =>
      validateTrainingContentModule({ ...specModule(), categories: [] }),
    ).toThrow(TrainingModuleError);
    expect(() =>
      validateTrainingContentModule({ ...specModule(), templates: [] }),
    ).toThrow(TrainingModuleError);
    expect(() =>
      validateTrainingContentModule({ ...specModule(), categories: ['not-a-category'] as never }),
    ).toThrow(TrainingModuleError);
  });

  it('rejects duplicate template ids inside one module', () => {
    const t = specModule().templates[0]!;
    expect(() => validateTrainingContentModule(makeModule('spec.dup', [t, t]))).toThrow(TrainingModuleError);
  });
});

describe('GeneratorRegistry.generate', () => {
  it('expands every template deterministically from the seed', async () => {
    const a = new GeneratorRegistry();
    a.registerModule(specModule());
    const b = new GeneratorRegistry();
    b.registerModule(specModule());

    const outA = await a.generate({ seed: 'spec-seed' });
    const outB = await b.generate({ seed: 'spec-seed' });

    expect(outA.records.map((r) => r.recordId)).toEqual(outB.records.map((r) => r.recordId));
    expect(outA.records.map((r) => r.contentHash)).toEqual(outB.records.map((r) => r.contentHash));
    expect(outA.manifest.manifestHash).toBe(outB.manifest.manifestHash);
    expect(outA.records).toHaveLength(5);
    // Record ids are the content hash of the draft (cross-template dedupe key).
    for (const record of outA.records) {
      expect(record.recordId).toMatch(/^rec_[0-9a-f]{16}$/);
      expect(record.draft.sourceTemplate.moduleId).toBe('spec.module');
    }
    // Generation order: template registration order.
    expect(outA.records[0]!.templateId).toBe('behavior-persona.spec-a');
    expect(outA.records[3]!.templateId).toBe('tool-use.spec-b');
  });

  it('emits typed progress events in order with correct counts', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const events: GenerationProgressEvent[] = [];
    const out = await registry.generate({ seed: 7, batchSize: 1, onProgress: (e) => events.push(e) });

    expect(events[0]).toEqual({ type: 'start', seed: '7', templates: 2 });
    const batchStarts = events.filter((e) => e.type === 'batch-start');
    expect(batchStarts).toHaveLength(2); // batchSize 1 → one batch per template
    const dones = events.filter((e) => e.type === 'template-done');
    expect(dones).toHaveLength(2);
    expect(dones.map((e) => (e.type === 'template-done' ? e.templateId : ''))).toEqual([
      'behavior-persona.spec-a',
      'tool-use.spec-b',
    ]);
    const last = events[events.length - 1]!;
    expect(last).toEqual({ type: 'done', records: out.records.length, duplicates: 0 });
    const sumTemplateRecords = dones.reduce((a, e) => a + (e.type === 'template-done' ? e.records : 0), 0);
    expect(sumTemplateRecords).toBe(out.records.length);
  });

  it('filters generation by category', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const out = await registry.generate({ seed: 'cat', categories: ['tool-use'] });
    expect(out.records).toHaveLength(2);
    expect(out.records.every((r) => r.templateId === 'tool-use.spec-b')).toBe(true);
    expect(out.manifest.totals.templates).toBe(1);
    expect(out.manifest.templates[0]!.templateId).toBe('tool-use.spec-b');
  });

  it('filters generation by mode (both-mode records are always applicable)', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(
      makeModule('spec.modes', [
        makeTemplate({
          id: 'behavior-persona.spec-personal',
          modes: ['personal'],
          variants: { min: 1, max: 1 },
          render: () => validRender('behavior-persona', { mode: 'personal', userTurn: 'personal only' }),
        }),
        makeTemplate({
          id: 'tool-use.spec-ent',
          category: 'tool-use',
          modes: ['enterprise'],
          variants: { min: 1, max: 1 },
          render: () => validRender('tool-use', { mode: 'enterprise', userTurn: 'enterprise only' }),
        }),
      ]),
    );
    const personal = await registry.generate({ seed: 'm', modes: ['personal'] });
    expect(personal.records.map((r) => r.templateId)).toEqual(['behavior-persona.spec-personal']);

    const enterprise = await registry.generate({ seed: 'm', modes: ['enterprise'] });
    expect(enterprise.records.map((r) => r.templateId)).toEqual(['tool-use.spec-ent']);

    // 'both'-mode records pass any concrete-mode filter.
    const registryBoth = new GeneratorRegistry();
    registryBoth.registerModule(
      makeModule('spec.both', [
        makeTemplate({
          variants: { min: 1, max: 1 },
          render: () => validRender('behavior-persona', { mode: 'both', userTurn: 'both mode record' }),
        }),
      ]),
    );
    const bothPersonal = await registryBoth.generate({ seed: 'm', modes: ['personal'] });
    expect(bothPersonal.records).toHaveLength(1);
  });

  it('caps variants per template', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const out = await registry.generate({ seed: 'cap', maxVariantsPerTemplate: 2 });
    expect(out.records).toHaveLength(4); // 2 per template
    const perTemplate = new Map<string, number>();
    for (const r of out.records) perTemplate.set(r.templateId, (perTemplate.get(r.templateId) ?? 0) + 1);
    expect([...perTemplate.values()].every((n) => n <= 2)).toBe(true);
  });

  it('rejects when the abort signal is already aborted', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const controller = new AbortController();
    controller.abort();
    await expect(registry.generate({ seed: 'x', signal: controller.signal })).rejects.toThrow();
  });

  it('surfaces expansion failures as typed errors', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(
      makeModule('spec.failing', [
        makeTemplate({
          id: 'behavior-persona.spec-fail',
          variants: { min: 5, max: 5 },
          params: [{ kind: 'enum', name: 'a', values: [1] }],
          render: () => validRender('behavior-persona'), // identical content each time
        }),
      ]),
    );
    await expect(registry.generate({ seed: 'x' })).rejects.toThrow(
      'cannot satisfy variant minimum',
    );
  });
});

describe('generation manifest', () => {
  it('builds per-template entries with stable content hashes', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const out = await registry.generate({ seed: 'manifest-seed' });

    expect(out.manifest.seed).toBe('manifest-seed');
    expect(out.manifest.totals).toEqual({ templates: 2, records: 5, duplicates: 0 });
    for (const entry of out.manifest.templates) {
      expect(entry.variantSeed).toBe(templateVariantSeed('manifest-seed', entry.templateId));
      expect(entry.records).toBeGreaterThan(0);
      const expectedIds = out.records
        .filter((r) => r.templateId === entry.templateId)
        .map((r) => r.recordId)
        .sort();
      expect(sha256(canonicalize(expectedIds))).toBe(entry.contentHash);
      expect(entry.params.length).toBe(1); // one parameter descriptor each
    }
  });

  it('serializes deterministically (stableStringify, no wall-clock)', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const a = await registry.generate({ seed: 'ser' });
    const b = await registry.generate({ seed: 'ser' });
    expect(serializeGenerationManifest(a.manifest)).toBe(serializeGenerationManifest(b.manifest));
    expect(JSON.parse(serializeGenerationManifest(a.manifest))).toEqual(
      JSON.parse(JSON.stringify(a.manifest)),
    );
    expect(serializeGenerationManifest(a.manifest)).not.toContain('timestamp');
  });

  it('computes the manifest hash over the canonical body', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(specModule());
    const { manifest } = await registry.generate({ seed: 'hash' });
    const rebuilt = buildGenerationManifest(manifest.seed, manifest.templates);
    expect(rebuilt.manifestHash).toBe(manifest.manifestHash);
    expect(rebuilt.totals).toEqual(manifest.totals);
  });

  it('buildTemplateEntry hashes the sorted record id list', () => {
    const entry = buildTemplateEntry(
      {
        id: 'behavior-persona.spec-x',
        moduleId: 'spec.module',
        category: 'behavior-persona',
        description: 'x',
        modes: ['personal'],
        difficulty: { min: 1, max: 3 },
        params: ['n: enum(1 | 2)'],
        variants: { min: 2, max: 2 },
      },
      99,
      ['n: enum(1 | 2)'],
      3,
      1,
      ['rec_bbbbbbbbbbbbbbbb', 'rec_aaaaaaaaaaaaaaaa'],
    );
    expect(entry.records).toBe(2);
    expect(entry.duplicates).toBe(1);
    expect(entry.variantsAttempted).toBe(3);
    expect(entry.contentHash).toBe(sha256(canonicalize(['rec_aaaaaaaaaaaaaaaa', 'rec_bbbbbbbbbbbbbbbb'])));
  });
});

describe('expandModes', () => {
  it('expands both into personal + enterprise and keeps concrete modes', () => {
    expect(expandModes('both')).toEqual(['personal', 'enterprise']);
    expect(expandModes('personal')).toEqual(['personal']);
    expect(expandModes('enterprise')).toEqual(['enterprise']);
  });
});
