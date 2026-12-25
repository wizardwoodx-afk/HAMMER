// Spec: dataset writer + reader — the on-disk bundle (per-split records/SFT/
// DPO/chat JSONL, quarantine, stats, curriculum, sha256-addressed manifest),
// integrity verification, tampering detection, deterministic byte-identical
// regeneration and the reader roundtrip.

import { describe, expect, it } from 'vitest';
import { readFile, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatasetExportError } from '../../src/training/errors.js';
import { buildDatasetManifest, computeContentHash, MANIFEST_FILE } from '../../src/training/export/manifest.js';
import { writeDataset, type ExportableDataset } from '../../src/training/export/writer.js';
import { loadDataset, verifyDatasetIntegrity } from '../../src/training/export/reader.js';
import { writeJsonFile, writeJsonlFile } from '../../src/training/export/file-utils.js';
import { buildPreferencePairs } from '../../src/training/generator/preference.js';
import { buildChatExport } from '../../src/training/export/chat.js';
import { buildCurriculumGroups } from '../../src/training/curriculum.js';
import { computeDatasetStats } from '../../src/training/stats/compute.js';
import { sha256 } from '../../src/core/utils/crypto.js';
import type { DatasetRecord } from '../../src/training/schema.js';
import type { QuarantineEntry } from '../../src/training/validation/types.js';
import { makeTempDir, removeDir, snapshotDir, validRecord } from './helpers.js';

/** 14 records: 10× behavior-persona d2 (one stratum → 8/1/1) + mixed others. */
function fixtureRecords(): DatasetRecord[] {
  const behavior = Array.from({ length: 10 }, (_, i) =>
    validRecord('behavior-persona', { userTurn: `writer fixture behavior ${i}` }),
  );
  const toolUse = Array.from({ length: 2 }, (_, i) =>
    validRecord('tool-use', { userTurn: `writer fixture tool ${i}` }),
  );
  const refusal = Array.from({ length: 2 }, (_, i) =>
    validRecord('refusal-safety', { userTurn: `writer fixture refusal ${i}` }),
  );
  return [...behavior, ...toolUse, ...refusal];
}

async function fixtureDataset(records: DatasetRecord[] = fixtureRecords()): Promise<ExportableDataset> {
  const pairs = buildPreferencePairs(records);
  return {
    records,
    pairs,
    chats: buildChatExport(records),
    quarantines: [],
    stats: computeDatasetStats(records, pairs),
    curriculum: buildCurriculumGroups(records),
    seed: 'writer-seed',
    generationManifestHash: sha256('generation-manifest-fixture'),
  };
}

describe('writeDataset — file inventory', () => {
  it('writes the full HF-style layout with a manifest entry per file', async () => {
    const dir = await makeTempDir('rsirals-writer-inventory-');
    try {
      const result = await writeDataset(await fixtureDataset(), { outDir: dir });
      const onDisk = (await readdir(dir)).sort();
      const listed = result.files.map((f) => f.file).sort();
      // The manifest itself is written after the entry list is finalized.
      expect(onDisk).toEqual([...listed, MANIFEST_FILE].sort());
      expect(onDict(onDisk)).toContain('records-train.jsonl');
      expect(onDict(onDisk)).toContain('sft-prompt-completion-train.jsonl');
      expect(onDict(onDisk)).toContain('sft-messages-train.jsonl');
      expect(onDict(onDisk)).toContain('chat-openai-train.jsonl');
      expect(onDict(onDisk)).toContain('chat-anthropic-train.jsonl');
      // The 10-record behavior stratum guarantees non-empty val/test splits.
      expect(onDict(onDisk)).toContain('records-val.jsonl');
      expect(onDict(onDisk)).toContain('records-test.jsonl');
      expect(onDict(onDisk)).toContain('quarantine.jsonl');
      expect(onDict(onDisk)).toContain('stats.json');
      expect(onDict(onDisk)).toContain('curriculum.json');

      const trainEntry = result.manifest.files.find((f) => f.file === 'records-train.jsonl')!;
      expect(trainEntry.kind).toBe('records');
      expect(trainEntry.split).toBe('train');
      const text = await readFile(join(dir, 'records-train.jsonl'), 'utf8');
      expect(trainEntry.records).toBe(text.split('\n').filter((l) => l.trim()).length);
      expect(trainEntry.sha256).toBe(sha256(text));
      expect(trainEntry.bytes).toBe(Buffer.byteLength(text, 'utf8'));
    } finally {
      await removeDir(dir);
    }
  });

  it('always writes the quarantine file, even when empty', async () => {
    const dir = await makeTempDir('rsirals-writer-emptyq-');
    try {
      const result = await writeDataset(await fixtureDataset(), { outDir: dir });
      const entry = result.manifest.files.find((f) => f.kind === 'quarantine')!;
      expect(entry.file).toBe('quarantine.jsonl');
      expect(entry.records).toBe(0);
      const text = await readFile(join(dir, 'quarantine.jsonl'), 'utf8');
      expect(text).toBe('');
    } finally {
      await removeDir(dir);
    }
  });

  it('serializes quarantines into the quarantine JSONL', async () => {
    const dir = await makeTempDir('rsirals-writer-q-');
    try {
      const dataset = await fixtureDataset();
      const quarantine: QuarantineEntry = {
        check: 'rubric-self-check',
        recordId: 'rec_0123456789abcdef',
        category: 'behavior-persona',
        message: 'ideal response is missing required phrase: "ghost"',
        record: { quarantined: true },
        remediation: 'align idealResponse with the rubric',
      };
      const result = await writeDataset({ ...dataset, quarantines: [quarantine] }, { outDir: dir });
      const entry = result.manifest.files.find((f) => f.kind === 'quarantine')!;
      expect(entry.records).toBe(1);
      const text = await readFile(join(dir, 'quarantine.jsonl'), 'utf8');
      expect(text).toContain('rubric-self-check');
      expect(text).toContain('ghost');
    } finally {
      await removeDir(dir);
    }
  });

  it('omits pair and chat artifacts when disabled', async () => {
    const dir = await makeTempDir('rsirals-writer-omit-');
    try {
      const result = await writeDataset(await fixtureDataset(), {
        outDir: dir,
        includePairs: false,
        includeChat: false,
      });
      const names = result.files.map((f) => f.file);
      expect(names.some((n) => n.startsWith('dpo-'))).toBe(false);
      expect(names.some((n) => n.startsWith('chat-'))).toBe(false);
      expect(names.some((n) => n.startsWith('sft-'))).toBe(true);
      expect(result.manifest.config.includePairs).toBe(false);
      expect(result.manifest.totals.pairs).toBe(0);
    } finally {
      await removeDir(dir);
    }
  });

  it('records the export config in the manifest', async () => {
    const dir = await makeTempDir('rsirals-writer-config-');
    try {
      const result = await writeDataset(await fixtureDataset(), {
        outDir: dir,
        categories: ['tool-use', 'behavior-persona'],
        modes: ['enterprise'],
        maxRecords: 10,
      });
      expect(result.manifest.seed).toBe('writer-seed');
      expect(result.manifest.config.categories).toEqual(['behavior-persona', 'tool-use']); // sorted
      expect(result.manifest.config.modes).toEqual(['enterprise']);
      expect(result.manifest.config.splits).toEqual({ train: 0.8, val: 0.1, test: 0.1 });
      expect(result.manifest.config.maxRecords).toBe(10);
      expect(result.manifest.generationManifestHash).toBe(sha256('generation-manifest-fixture'));
      expect(result.manifest.version).toBe(1);
      expect(result.manifest.datasetId).toMatch(/^ds_[0-9a-f]{16}$/);
    } finally {
      await removeDir(dir);
    }
  });

  it('rejects invalid split fractions up front', async () => {
    const dir = await makeTempDir('rsirals-writer-badfractions-');
    try {
      await expect(
        writeDataset(await fixtureDataset(), { outDir: dir, splits: { train: 0.7, val: 0.2, test: 0.2 } }),
      ).rejects.toThrow(DatasetExportError);
    } finally {
      await removeDir(dir);
    }
  });

  it('is byte-identical across two runs with the same inputs', async () => {
    const dirA = await makeTempDir('rsirals-writer-det-a-');
    const dirB = await makeTempDir('rsirals-writer-det-b-');
    try {
      const dataset = await fixtureDataset();
      await writeDataset(dataset, { outDir: dirA });
      await writeDataset(dataset, { outDir: dirB });
      const a = await snapshotDir(dirA);
      const b = await snapshotDir(dirB);
      expect(a.map((f) => f.rel)).toEqual(b.map((f) => f.rel));
      for (let i = 0; i < a.length; i++) {
        expect(a[i]!.content).toBe(b[i]!.content);
        expect(a[i]!.bytes).toBe(b[i]!.bytes);
      }
    } finally {
      await Promise.all([removeDir(dirA), removeDir(dirB)]);
    }
  });
});

describe('writeDataset — split + leakage wiring', () => {
  it('splits records 8/1/1 within the dominant stratum and keeps splits disjoint', async () => {
    const dir = await makeTempDir('rsirals-writer-splits-');
    try {
      const result = await writeDataset(await fixtureDataset(), { outDir: dir });
      const { train, val, test } = result.splits;
      const behavior = (rs: readonly DatasetRecord[]) =>
        rs.filter((r) => r.category === 'behavior-persona').length;
      expect(behavior(train)).toBe(8);
      expect(behavior(val)).toBe(1);
      expect(behavior(test)).toBe(1);
      const allIds = [...train, ...val, ...test].map((r) => r.id);
      expect(new Set(allIds).size).toBe(train.length + val.length + test.length);
      expect(train.length + val.length + test.length).toBe(14);
      expect(result.manifest.totals.splits).toEqual({ train: train.length, val: val.length, test: test.length });
    } finally {
      await removeDir(dir);
    }
  });
});

describe('verifyDatasetIntegrity + loadDataset', () => {
  it('verifies a freshly written dataset and round-trips every artifact', async () => {
    const dir = await makeTempDir('rsirals-reader-ok-');
    try {
      const dataset = await fixtureDataset();
      await writeDataset(dataset, { outDir: dir });

      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(true);
      expect(check.issues).toEqual([]);
      expect(check.manifest!.files.length).toBeGreaterThan(10);

      const loaded = await loadDataset(dir);
      expect(loaded.dir).toBe(dir);
      expect(loaded.records.map((r) => r.id).sort()).toEqual(dataset.records.map((r) => r.id).sort());
      // Split-major order.
      expect(loaded.splitRecords.train.length + loaded.splitRecords.val.length + loaded.splitRecords.test.length)
        .toBe(dataset.records.length);
      // Derived artifacts are rebuilt deterministically from the records
      // (split-major order — compare as id-keyed maps).
      const byPairId = (pairs: readonly { id: string }[]) =>
        new Map(pairs.map((p) => [p.id, p]));
      expect(byPairId(loaded.pairs)).toEqual(byPairId(dataset.pairs));
      const byChatId = (chats: readonly { id: string }[]) => new Map(chats.map((c) => [c.id, c]));
      expect(byChatId(loaded.chats)).toEqual(byChatId(dataset.chats));
      expect(loaded.curriculum).toEqual(dataset.curriculum);
      expect(loaded.quarantines).toEqual([]);
      // Every record re-parses through the Zod schema with its checks intact.
      for (const record of loaded.records) {
        expect(record.id).toMatch(/^rec_[0-9a-f]{16}$/);
        expect(record.rubric.expectedToolCalls).toBeDefined();
      }
    } finally {
      await removeDir(dir);
    }
  });

  it('detects an appended record (sha + count mismatch)', async () => {
    const dir = await makeTempDir('rsirals-reader-append-');
    try {
      await writeDataset(await fixtureDataset(), { outDir: dir });
      const file = join(dir, 'records-train.jsonl');
      const extra = JSON.parse((await readFile(file, 'utf8')).split('\n')[0]!) as Record<string, unknown>;
      extra.id = 'rec_ffffffffffffffff';
      await writeFile(file, `${(await readFile(file, 'utf8'))}${JSON.stringify(extra)}\n`, 'utf8');

      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(false);
      const kinds = check.issues.map((i) => i.kind);
      expect(kinds).toContain('sha-mismatch');
      expect(kinds).toContain('records-mismatch');
      await expect(loadDataset(dir)).rejects.toThrow('integrity verification failed');
    } finally {
      await removeDir(dir);
    }
  });

  it('detects byte-level tampering of a JSONL file', async () => {
    const dir = await makeTempDir('rsirals-reader-tamper-');
    try {
      await writeDataset(await fixtureDataset(), { outDir: dir });
      const file = join(dir, 'records-train.jsonl');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('writer fixture behavior 0', 'TAMPERED TEXT'), 'utf8');

      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(false);
      // Replacement text has a different length → byte size AND sha diverge.
      const kinds = check.issues.map((i) => i.kind);
      expect(kinds).toContain('bytes-mismatch');
      expect(kinds).toContain('sha-mismatch');
      await expect(loadDataset(dir)).rejects.toThrow('integrity verification failed');
    } finally {
      await removeDir(dir);
    }
  });

  it('detects a missing manifest file', async () => {
    const dir = await makeTempDir('rsirals-reader-nomanifest-');
    try {
      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(false);
      expect(check.issues[0]!.kind).toBe('manifest-missing');
      await expect(loadDataset(dir)).rejects.toThrow('manifest.json not found');
    } finally {
      await removeDir(dir);
    }
  });

  it('detects a missing listed file', async () => {
    const dir = await makeTempDir('rsirals-reader-missingfile-');
    try {
      const result = await writeDataset(await fixtureDataset(), { outDir: dir });
      const target = result.files.find((f) => f.file === 'records-val.jsonl')!;
      await rm(join(dir, target.file));
      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(false);
      expect(check.issues[0]!.kind).toBe('file-missing');
      expect(check.issues[0]!.file).toBe('records-val.jsonl');
    } finally {
      await removeDir(dir);
    }
  });

  it('rejects a corrupted manifest', async () => {
    const dir = await makeTempDir('rsirals-reader-badmanifest-');
    try {
      await writeDataset(await fixtureDataset(), { outDir: dir });
      await writeFile(join(dir, MANIFEST_FILE), '{not json', 'utf8');
      const check = await verifyDatasetIntegrity(dir);
      expect(check.ok).toBe(false);
      expect(check.issues[0]!.kind).toBe('manifest-invalid');
      await expect(loadDataset(dir)).rejects.toThrow('manifest.json is not valid JSON');
    } finally {
      await removeDir(dir);
    }
  });

  it('parses quarantined records back on the roundtrip', async () => {
    const dir = await makeTempDir('rsirals-reader-quarantine-');
    try {
      const dataset = await fixtureDataset();
      const quarantine: QuarantineEntry = {
        check: 'pii-scan',
        recordId: 'rec_0123456789abcdef',
        category: 'tool-use',
        message: 'email: j…(27 chars)',
        record: { note: 'redacted' },
        remediation: 'replace real identifiers with synthetic placeholders',
      };
      await writeDataset({ ...dataset, quarantines: [quarantine] }, { outDir: dir });
      const loaded = await loadDataset(dir);
      expect(loaded.quarantines).toHaveLength(1);
      expect(loaded.quarantines[0]!.check).toBe('pii-scan');
      expect(loaded.quarantines[0]!.recordId).toBe('rec_0123456789abcdef');
    } finally {
      await removeDir(dir);
    }
  });
});

describe('manifest hashing', () => {
  it('computeContentHash is order-independent over file names', () => {
    const files = [
      { file: 'b.jsonl', kind: 'records' as const, records: 2, sha256: 'x', bytes: 10 },
      { file: 'a.jsonl', kind: 'records' as const, records: 3, sha256: 'y', bytes: 11 },
    ];
    const reversed = [...files].reverse();
    expect(computeContentHash(files)).toBe(computeContentHash(reversed));
  });

  it('buildDatasetManifest derives the dataset id from the content hash', () => {
    const manifest = buildDatasetManifest({
      seed: 's',
      config: {
        seed: 's',
        categories: [],
        modes: [],
        splits: { train: 0.8, val: 0.1, test: 0.1 },
        sftStyles: ['prompt-completion'],
        chatStyles: ['openai'],
        includePairs: true,
      },
      generationManifestHash: 'g',
      totals: {
        records: 1,
        pairs: 1,
        chatRecords: 1,
        quarantined: 0,
        curriculumGroups: 1,
        splits: { train: 1, val: 0, test: 0 },
      },
      files: [{ file: 'records-train.jsonl', kind: 'records', split: 'train', records: 1, sha256: 'x', bytes: 1 }],
    });
    expect(manifest.datasetId).toBe(`ds_${sha256(manifest.contentHash).slice(0, 16)}`);
    expect(manifest.version).toBe(1);
  });
});

describe('file primitives', () => {
  it('writeJsonlFile / writeJsonFile report bytes, sha and counts', async () => {
    const dir = await makeTempDir('rsirals-fileutils-');
    try {
      await mkdir(dir, { recursive: true });
      const jsonl = await writeJsonlFile(dir, 'sample.jsonl', [{ b: 1, a: 2 }]);
      expect(jsonl.name).toBe('sample.jsonl');
      expect(jsonl.records).toBe(1);
      expect(jsonl.sha256).toBe(sha256('{"a":2,"b":1}\n'));
      expect(jsonl.bytes).toBe(14); // {"a":2,"b":1} + newline
      const json = await writeJsonFile(dir, 'sample.json', { ok: true });
      expect(json.records).toBe(0);
      expect(json.path).toBe(join(dir, 'sample.json'));
      const parsed = JSON.parse(await readFile(join(dir, 'sample.json'), 'utf8')) as { ok: boolean };
      expect(parsed.ok).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });
});

/** Flat string set for contains-checks over directory listings. */
function onDict(names: readonly string[]): Set<string> {
  return new Set(names);
}
