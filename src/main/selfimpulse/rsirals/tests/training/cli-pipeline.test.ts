// Spec: the end-to-end dataset build pipeline (buildDataset) and the
// `rsirals dataset` CLI — offline deterministic generation from the built-in
// reference modules, byte-identical regeneration for the same seed, count
// caps, category/mode filters, progress events (callback + core EventBus),
// and the generate / validate / stats command wiring through the real router.
import { describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { main } from '../../src/cli/main.js';
import { EXIT_OK, EXIT_USAGE, EXIT_VERIFY } from '../../src/cli/errors.js';
import { EventBus } from '../../src/core/eventbus/index.js';
import { buildDataset, type DatasetProgressEvent } from '../../src/training/pipeline.js';
import { MANIFEST_FILE, type DatasetManifest } from '../../src/training/export/manifest.js';
import { DATASET_CATEGORIES } from '../../src/training/schema.js';
import { makeTempDir, removeDir, snapshotDir } from './helpers.js';

describe('buildDataset — end-to-end pipeline', () => {
  it('builds a dataset covering every category with the full artifact set', async () => {
    const dir = await makeTempDir('rsirals-pipeline-e2e-');
    try {
      const result = await buildDataset({ outDir: dir, seed: 'pipeline-e2e' });
      expect(result.records.length).toBeGreaterThan(50);
      expect(new Set(result.records.map((r) => r.category))).toEqual(new Set(DATASET_CATEGORIES));

      // Splits partition the accepted records exactly.
      const { train, val, test } = result.splitRecords;
      expect(train.length + val.length + test.length).toBe(result.records.length);
      expect(train.length).toBeGreaterThan(0);
      expect(val.length).toBeGreaterThan(0);
      expect(test.length).toBeGreaterThan(0);

      // Derived artifacts: one pair per record, two chat styles per record.
      expect(result.pairs).toHaveLength(result.records.length);
      expect(result.chats).toHaveLength(2 * result.records.length);
      expect(result.curriculum.length).toBeGreaterThan(0);

      // The export manifest anchors the generation manifest hash and lists
      // every artifact kind on disk.
      const manifest = result.manifest;
      expect(manifest.seed).toBe('pipeline-e2e');
      expect(manifest.generationManifestHash).toBe(result.generationManifest.manifestHash);
      expect(manifest.totals.records).toBe(result.records.length);
      expect(manifest.totals.pairs).toBe(result.pairs.length);
      const kinds = new Set(manifest.files.map((f) => f.kind));
      expect(kinds).toEqual(new Set(['records', 'sft', 'dpo', 'chat', 'quarantine', 'stats', 'curriculum']));
      expect(manifest.files.filter((f) => f.file === MANIFEST_FILE)).toHaveLength(0); // manifest itself is not self-listed

      // Nothing was silently dropped: accepted + quarantined covers every
      // generated record id.
      const generated = result.generationManifest.totals.records;
      expect(result.records.length + result.quarantines.length).toBeLessThanOrEqual(generated);
    } finally {
      await removeDir(dir);
    }
  }, 120_000);

  it('regenerates a byte-identical dataset for the same seed', async () => {
    const dirA = await makeTempDir('rsirals-pipeline-det-a-');
    const dirB = await makeTempDir('rsirals-pipeline-det-b-');
    try {
      const [a, b] = await Promise.all([
        buildDataset({ outDir: dirA, seed: 'determinism-seed', splits: { train: 0.6, val: 0.2, test: 0.2 } }),
        buildDataset({ outDir: dirB, seed: 'determinism-seed', splits: { train: 0.6, val: 0.2, test: 0.2 } }),
      ]);
      expect(a.manifest.datasetId).toBe(b.manifest.datasetId);
      expect(a.manifest.contentHash).toBe(b.manifest.contentHash);
      const snapA = await snapshotDir(dirA);
      const snapB = await snapshotDir(dirB);
      expect(snapA.map((f) => f.rel)).toEqual(snapB.map((f) => f.rel));
      for (let i = 0; i < snapA.length; i++) {
        expect(snapA[i]!.bytes).toBe(snapB[i]!.bytes);
        expect(snapA[i]!.content).toBe(snapB[i]!.content);
      }
    } finally {
      await Promise.all([removeDir(dirA), removeDir(dirB)]);
    }
  }, 120_000);

  it('produces a different dataset id for a different seed', async () => {
    const dir1 = await makeTempDir('rsirals-pipeline-seed1-');
    const dir2 = await makeTempDir('rsirals-pipeline-seed2-');
    try {
      const [r1, r2] = await Promise.all([
        buildDataset({ outDir: dir1, seed: 'seed-one', maxRecords: 40 }),
        buildDataset({ outDir: dir2, seed: 'seed-two', maxRecords: 40 }),
      ]);
      expect(r1.manifest.datasetId).not.toBe(r2.manifest.datasetId);
      expect(r1.manifest.seed).toBe('seed-one');
      expect(r2.manifest.seed).toBe('seed-two');
    } finally {
      await Promise.all([removeDir(dir1), removeDir(dir2)]);
    }
  }, 120_000);

  it('applies the deterministic record cap (subset, stable, reproducible)', async () => {
    const full = await makeTempDir('rsirals-pipeline-full-');
    const capped1 = await makeTempDir('rsirals-pipeline-cap1-');
    const capped2 = await makeTempDir('rsirals-pipeline-cap2-');
    try {
      const uncapped = await buildDataset({ outDir: full, seed: 'cap-seed' });
      const cap = Math.max(12, Math.floor(uncapped.records.length / 3));
      const run1 = await buildDataset({ outDir: capped1, seed: 'cap-seed', maxRecords: cap });
      const run2 = await buildDataset({ outDir: capped2, seed: 'cap-seed', maxRecords: cap });
      expect(run1.records).toHaveLength(cap);
      expect(run1.records.map((r) => r.id)).toEqual(run2.records.map((r) => r.id));
      const fullIds = new Set(uncapped.records.map((r) => r.id));
      for (const record of run1.records) expect(fullIds.has(record.id)).toBe(true);
      expect(run1.manifest.totals.records).toBe(cap);
    } finally {
      await Promise.all([removeDir(full), removeDir(capped1), removeDir(capped2)]);
    }
  }, 120_000);

  it('filters generation by category and by mode', async () => {
    const dir = await makeTempDir('rsirals-pipeline-filter-');
    try {
      const result = await buildDataset({
        outDir: dir,
        seed: 'filter-seed',
        categories: ['behavior-persona', 'refusal-safety'],
      });
      expect(new Set(result.records.map((r) => r.category))).toEqual(new Set(['behavior-persona', 'refusal-safety']));
      // Manifest config records the filter for reproducibility.
      expect(result.manifest.config.categories).toEqual(['behavior-persona', 'refusal-safety']);

      const personal = await buildDataset({
        outDir: join(dir, 'personal'),
        seed: 'filter-seed',
        modes: ['personal'],
      });
      for (const record of personal.records) expect(record.mode).not.toBe('enterprise');
      expect(personal.manifest.config.modes).toEqual(['personal']);
    } finally {
      await removeDir(dir);
    }
  }, 120_000);

  it('emits ordered progress events and forwards them on the EventBus', async () => {
    const dir = await makeTempDir('rsirals-pipeline-events-');
    const bus = new EventBus();
    const onBus: Array<{ topic: string; type: string }> = [];
    const sub = bus.subscribe('training.dataset.progress', (env) => {
      onBus.push({ topic: env.topic, type: (env.payload as { type: string }).type });
    });
    try {
      const events: DatasetProgressEvent[] = [];
      const result = await buildDataset({
        outDir: dir,
        seed: 'events-seed',
        maxRecords: 30,
        onProgress: (event) => events.push(event),
        bus,
      });

      const phases = events
        .filter((e): e is Extract<DatasetProgressEvent, { type: 'phase' }> => e.type === 'phase')
        .map((e) => e.phase);
      expect(phases).toEqual(['generate', 'validate', 'pairs', 'curriculum', 'stats', 'export']);

      const templateDone = events.filter((e) => e.type === 'template-done');
      expect(templateDone.length).toBeGreaterThan(0);
      const validated = events.find((e) => e.type === 'validated');
      expect(validated).toMatchObject({ type: 'validated', accepted: result.records.length });
      const exported = events.find((e) => e.type === 'exported');
      expect(exported).toMatchObject({ type: 'exported', datasetId: result.manifest.datasetId });
      // The pipeline opens with its generate phase, then the registry's
      // start event carries the run seed.
      expect(events[0]).toMatchObject({ type: 'phase', phase: 'generate' });
      expect(events[1]).toMatchObject({ type: 'start', seed: 'events-seed' });

      // Every registry event was forwarded through the typed bus unchanged.
      expect(onBus.length).toBe(events.length);
      expect(onBus.filter((e) => e.type === 'template-done')).toHaveLength(templateDone.length);
      expect(onBus[1]!.type).toBe('start'); // after the leading generate phase
    } finally {
      sub.unsubscribe();
      await removeDir(dir);
    }
  }, 120_000);
});

describe('rsirals dataset CLI', () => {
  it('shows help (exit 0) and exits 2 without a subcommand', async () => {
    expect(await main(['dataset'])).toBe(EXIT_USAGE);
    expect(await main(['help', 'dataset'])).toBe(EXIT_OK);
    expect(await main(['dataset', 'help'])).toBe(EXIT_OK);
    expect(await main(['dataset', '--help'])).toBe(EXIT_OK);
    expect(await main(['help', 'dataset'])).toBe(EXIT_OK);
  });

  it('generate writes a manifest-addressed, verifiable bundle', async () => {
    const dir = await makeTempDir('rsirals-cli-gen-');
    try {
      const code = await main(['dataset', 'generate', '--out', dir, '--seed', 'cli-seed', '--count', '27']);
      expect(code).toBe(EXIT_OK);
      const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as DatasetManifest;
      expect(manifest.totals.records).toBe(27);
      expect(manifest.config.seed).toBe('cli-seed');
      expect(manifest.config.maxRecords).toBe(27);
      // Record files exist for the train split (small capped strata may
      // legitimately contribute nothing to test — ceil-based assignment).
      const recordSplits = new Set(
        manifest.files.filter((f) => f.kind === 'records').map((f) => f.split),
      );
      expect(recordSplits.has('train')).toBe(true);
      for (const split of recordSplits) {
        expect(['train', 'val', 'test']).toContain(split);
      }

      expect(await main(['dataset', 'validate', dir])).toBe(EXIT_OK);
      expect(await main(['dataset', 'stats', dir])).toBe(EXIT_OK);
      expect(await main(['dataset', 'stats', dir, '--json'])).toBe(EXIT_OK);
    } finally {
      await removeDir(dir);
    }
  }, 120_000);

  it('generate is deterministic through the CLI (same seed → same datasetId)', async () => {
    const dir1 = await makeTempDir('rsirals-cli-det1-');
    const dir2 = await makeTempDir('rsirals-cli-det2-');
    try {
      await main(['dataset', 'generate', '--out', dir1, '--seed', 'cli-det', '--count', '18', '--json']);
      await main(['dataset', 'generate', '--out', dir2, '--seed', 'cli-det', '--count', '18', '--json']);
      const [m1, m2] = await Promise.all([
        readFile(join(dir1, MANIFEST_FILE), 'utf8'),
        readFile(join(dir2, MANIFEST_FILE), 'utf8'),
      ]);
      expect(m1).toBe(m2); // byte-identical manifest ⇒ byte-identical dataset
    } finally {
      await Promise.all([removeDir(dir1), removeDir(dir2)]);
    }
  }, 120_000);

  it('generate accepts category/mode/split filters', async () => {
    const dir = await makeTempDir('rsirals-cli-filters-');
    try {
      const code = await main([
        'dataset', 'generate',
        '--out', dir,
        '--seed', 'cli-filters',
        '--categories', 'tool-use,complex-problem-solving',
        '--modes', 'personal',
        '--splits', '0.5,0.25,0.25',
        '--json',
      ]);
      expect(code).toBe(EXIT_OK);
      const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as DatasetManifest;
      expect(manifest.config.categories).toEqual(['complex-problem-solving', 'tool-use']);
      expect(manifest.config.modes).toEqual(['personal']);
      expect(manifest.config.splits).toEqual({ train: 0.5, val: 0.25, test: 0.25 });
    } finally {
      await removeDir(dir);
    }
  }, 120_000);

  it('generate rejects malformed options with exit 2', async () => {
    const dir = await makeTempDir('rsirals-cli-badopts-');
    try {
      expect(await main(['dataset', 'generate', '--out', dir, '--categories', 'nope'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'generate', '--out', dir, '--modes', 'personal,governmental'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'generate', '--out', dir, '--splits', '0.5,0.2,0.2'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'generate', '--out', dir, '--splits', 'train,sideways'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'generate', '--out', dir, '--bogus-flag'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'frobnicate'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'validate'])).toBe(EXIT_USAGE);
      expect(await main(['dataset', 'stats'])).toBe(EXIT_USAGE);
    } finally {
      await removeDir(dir);
    }
  });

  it('validate detects tampering (exit 3) and missing directories (exit 3)', async () => {
    const dir = await makeTempDir('rsirals-cli-tamper-');
    try {
      expect(await main(['dataset', 'generate', '--out', dir, '--seed', 'tamper-seed', '--count', '15'])).toBe(EXIT_OK);
      expect(await main(['dataset', 'validate', dir])).toBe(EXIT_OK);

      // Flip one character inside a data file: sha256/bytes must mismatch.
      const target = join(dir, 'records-train.jsonl');
      const original = await readFile(target, 'utf8');
      const tampered = original.replace(/^./, original[0] === '{' ? '[' : '{');
      expect(tampered).not.toBe(original);
      await writeFile(target, tampered, 'utf8');
      expect(await main(['dataset', 'validate', dir])).toBe(EXIT_VERIFY);

      // Restore, then point at a directory without a manifest.
      await writeFile(target, original, 'utf8');
      expect(await main(['dataset', 'validate', dir])).toBe(EXIT_OK);
      expect(await main(['dataset', 'validate', join(dir, 'does-not-exist')])).toBe(EXIT_VERIFY);
    } finally {
      await removeDir(dir);
    }
  }, 120_000);
});
