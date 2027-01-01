/**
 * Harness definition + serialization spec: validation, versioning, template
 * rendering, fingerprinting, and round-tripping through the L4 file-tree form.
 */
import { describe, expect, it } from 'vitest';
import {
  defaultHarness,
  validateHarness,
  renderSystemPrompt,
  harnessFingerprint,
  harnessDescriptor,
  diffHarnesses,
  harnessToFiles,
  filesToHarness,
  harnessFromVariantFiles,
  CANONICAL_STAGES,
} from '../../src/agent/index.js';
import { parseDiff } from '../../src/core/utils/diff.js';

describe('harness definition', () => {
  it('default harness covers all canonical stages in order', () => {
    const h = defaultHarness();
    expect(h.id).toBe('rsirals-default');
    expect(h.workflow.map((n) => n.kind)).toEqual([...CANONICAL_STAGES]);
    expect(h.version).toBe(1);
  });

  it('rejects a harness missing the observe stage (cannot self-improve)', () => {
    const h = defaultHarness();
    const broken = { ...h, workflow: h.workflow.filter((n) => n.kind !== 'observe') };
    expect(() => validateHarness(broken)).toThrow(/missing stage 'observe'/);
  });

  it('rejects invalid temperature and empty prompts', () => {
    expect(() => validateHarness({ ...defaultHarness(), temperature: 5 })).toThrow();
    expect(() => validateHarness({ ...defaultHarness(), systemPrompt: 'short' })).toThrow();
  });

  it('renderSystemPrompt substitutes guidance and tools slots', () => {
    const out = renderSystemPrompt(defaultHarness(), { guidance: 'SKILL: retry twice', tools: 'alpha, beta' });
    expect(out).toContain('SKILL: retry twice');
    expect(out).toContain('alpha, beta');
    expect(out).not.toContain('{guidance}');
    expect(out).not.toContain('{tools}');
  });

  it('fingerprint is stable and descriptor varies with tools', () => {
    const h = defaultHarness();
    expect(harnessFingerprint(h)).toBe(harnessFingerprint({ ...h }));
    expect(harnessFingerprint({ ...h, maxTurns: h.maxTurns + 1 })).not.toBe(harnessFingerprint(h));
    expect(harnessDescriptor(h)).toContain(`turns=${h.maxTurns}`);
  });

  it('diffHarnesses emits parseable unified diffs only for changed sections', () => {
    const a = defaultHarness();
    const b = { ...a, version: a.version + 1, systemPrompt: a.systemPrompt + '\nBe terse.' };
    const diff = diffHarnesses(a, b);
    expect(diff).toContain('a/harness/system-prompt.md');
    const parsed = parseDiff(diff);
    expect(parsed.hunks.length).toBeGreaterThan(0);
    // identical harnesses → empty diff
    expect(diffHarnesses(a, a)).toBe('');
  });
});

describe('harness serialization (variant file-tree round trip)', () => {
  it('round-trips harnessToFiles → filesToHarness', () => {
    const h = defaultHarness();
    const files = harnessToFiles(h);
    expect(Object.keys(files).sort()).toEqual(['harness/manifest.json', 'harness/system-prompt.md', 'harness/tools.json', 'harness/workflow.json']);
    const restored = filesToHarness(files);
    expect(restored).toEqual(h);
  });

  it('throws when a harness file is missing from the variant tree', () => {
    const files = harnessToFiles(defaultHarness());
    delete files['harness/system-prompt.md'];
    expect(() => filesToHarness(files)).toThrow(/missing from variant tree/);
  });

  it('harnessFromVariantFiles rejects non-monotonic versions for changed prompts', () => {
    const h = defaultHarness();
    const files = harnessToFiles({ ...h, systemPrompt: h.systemPrompt + '\nchanged' });
    expect(() => harnessFromVariantFiles(h, files)).toThrow(/must exceed/);
  });

  it('accepts an evolved variant with a changed prompt (same version guard passes on equal)', () => {
    const h = defaultHarness();
    const evolved = { ...h, version: h.version + 1, systemPrompt: h.systemPrompt + '\nchanged' };
    const next = harnessFromVariantFiles(h, harnessToFiles(evolved));
    expect(next.version).toBe(2);
    expect(next.systemPrompt).toBe(evolved.systemPrompt);
  });
});
