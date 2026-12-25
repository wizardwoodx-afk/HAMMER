/**
 * Dataset reader: loads a written dataset directory for `rsirals dataset
 * validate/stats` and for resuming/extension workflows. Verifies integrity
 * offline (manifest sha256 + byte size + record count per file) and parses
 * every record through the Zod schema — a tampered or corrupted directory
 * fails with typed DatasetIntegrityError, never silently.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ZodType } from 'zod';
import { sha256 } from '../../core/utils/crypto.js';
import { DatasetIntegrityError } from '../errors.js';
import {
  CurriculumGroupSchema,
  DatasetRecordSchema,
  type ChatFormatRecord,
  type CurriculumGroup,
  type DatasetRecord,
  type PreferencePairRecord,
} from '../schema.js';
import { buildChatExport } from './chat.js';
import { MANIFEST_FILE, type DatasetManifest } from './manifest.js';
import { buildPreferencePair } from '../generator/preference.js';
import type { SplitName } from './splits.js';
import type { QuarantineEntry } from '../validation/types.js';

export interface IntegrityIssue {
  readonly kind: 'manifest-missing' | 'manifest-invalid' | 'file-missing' | 'sha-mismatch' | 'bytes-mismatch' | 'records-mismatch';
  readonly file: string;
  readonly message: string;
}

export interface LoadedDataset {
  readonly dir: string;
  readonly manifest: DatasetManifest;
  /** All records across splits, split-major order (train, val, test). */
  readonly records: readonly DatasetRecord[];
  readonly splitRecords: Readonly<Record<SplitName, readonly DatasetRecord[]>>;
  /** Rebuilt deterministically from records (pure function of content). */
  readonly pairs: readonly PreferencePairRecord[];
  readonly chats: readonly ChatFormatRecord[];
  readonly quarantines: readonly QuarantineEntry[];
  readonly curriculum: readonly CurriculumGroup[];
}

async function readIfExists(full: string): Promise<string | null> {
  try {
    return await readFile(full, 'utf8');
  } catch {
    return null;
  }
}

/** Verify a dataset directory against its manifest (offline, no rebuild). */
export async function verifyDatasetIntegrity(dir: string): Promise<{ ok: boolean; issues: readonly IntegrityIssue[]; manifest?: DatasetManifest }> {
  const issues: IntegrityIssue[] = [];
  const manifestText = await readIfExists(path.join(dir, MANIFEST_FILE));
  if (manifestText === null) {
    return { ok: false, issues: [{ kind: 'manifest-missing', file: MANIFEST_FILE, message: 'manifest.json not found' }] };
  }
  let manifest: DatasetManifest;
  try {
    manifest = JSON.parse(manifestText) as DatasetManifest;
  } catch (err) {
    return {
      ok: false,
      issues: [{ kind: 'manifest-invalid', file: MANIFEST_FILE, message: `manifest.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
  if (manifest.version !== 1 || !Array.isArray(manifest.files)) {
    return { ok: false, issues: [{ kind: 'manifest-invalid', file: MANIFEST_FILE, message: 'manifest.json has an unsupported structure' }] };
  }
  for (const entry of manifest.files) {
    const full = path.join(dir, entry.file);
    const text = await readIfExists(full);
    if (text === null) {
      issues.push({ kind: 'file-missing', file: entry.file, message: 'file listed in manifest is missing' });
      continue;
    }
    const bytes = (await stat(full)).size;
    if (bytes !== entry.bytes) {
      issues.push({ kind: 'bytes-mismatch', file: entry.file, message: `expected ${entry.bytes} bytes, found ${bytes}` });
    }
    const hash = sha256(text);
    if (hash !== entry.sha256) {
      issues.push({ kind: 'sha-mismatch', file: entry.file, message: `sha256 mismatch (expected ${entry.sha256.slice(0, 12)}…, found ${hash.slice(0, 12)}…)` });
    }
    if (entry.file.endsWith('.jsonl')) {
      const lines = text.split('\n').filter((l) => l.trim().length > 0).length;
      if (lines !== entry.records) {
        issues.push({ kind: 'records-mismatch', file: entry.file, message: `expected ${entry.records} records, found ${lines}` });
      }
    }
  }
  return { ok: issues.length === 0, issues, manifest };
}

/** Parse and Zod-validate every line of a JSONL payload. */
function parseJsonl<T>(payload: string, schema: ZodType<T>, file: string): T[] {
  const out: T[] = [];
  const lines = payload.split('\n').filter((l) => l.trim().length > 0);
  for (const line of lines) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (err) {
      throw new DatasetIntegrityError(`${file}: line is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { file });
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new DatasetIntegrityError(`${file}: record failed schema validation`, { file });
    }
    out.push(parsed.data);
  }
  return out;
}

/** Parse and Zod-validate a JSON array document (e.g. curriculum.json). */
function parseJsonArray<T>(payload: string, schema: ZodType<T>, file: string): T[] {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch (err) {
    throw new DatasetIntegrityError(`${file}: not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { file });
  }
  if (!Array.isArray(value)) {
    throw new DatasetIntegrityError(`${file}: expected a JSON array`, { file });
  }
  return value.map((item) => {
    const parsed = schema.safeParse(item);
    if (!parsed.success) {
      throw new DatasetIntegrityError(`${file}: array item failed schema validation`, { file });
    }
    return parsed.data;
  });
}

/**
 * Load a dataset directory for reading, stats or resumed generation.
 * Verifies integrity first (throws DatasetIntegrityError on any issue)
 * and rebuilds the deterministic derived artifacts (pairs, chats) from the
 * canonical records.
 */
export async function loadDataset(dir: string): Promise<LoadedDataset> {
  const check = await verifyDatasetIntegrity(dir);
  if (!check.ok) {
    throw new DatasetIntegrityError(
      `dataset integrity verification failed for ${dir}: ${check.issues.map((i) => `${i.file}: ${i.message}`).join('; ')}`,
      { issues: check.issues.map((i) => ({ kind: i.kind, file: i.file, message: i.message })) },
    );
  }
  const manifest = check.manifest;
  if (manifest === undefined) {
    throw new DatasetIntegrityError('integrity check passed without a manifest (internal error)', { dir });
  }

  const splitRecords: Record<SplitName, DatasetRecord[]> = { train: [], val: [], test: [] };
  const quarantines: QuarantineEntry[] = [];
  let curriculum: CurriculumGroup[] = [];
  const chatStyles = manifest.config.chatStyles.filter((s): s is 'openai' | 'anthropic' => s === 'openai' || s === 'anthropic');

  for (const entry of manifest.files) {
    const text = await readIfExists(path.join(dir, entry.file));
    if (text === null) continue; // verified above; keep TS happy
    if (entry.kind === 'records' && entry.split !== undefined) {
      splitRecords[entry.split].push(...parseJsonl<DatasetRecord>(text, DatasetRecordSchema, entry.file));
    } else if (entry.kind === 'quarantine') {
      for (const line of text.split('\n').filter((l) => l.trim().length > 0)) {
        const value: unknown = JSON.parse(line);
        if (isQuarantineEntry(value)) quarantines.push(value);
      }
    } else if (entry.kind === 'curriculum') {
      curriculum = parseJsonArray(text, CurriculumGroupSchema, entry.file);
    }
  }

  const records = [...splitRecords.train, ...splitRecords.val, ...splitRecords.test];
  const pairs = records.map(buildPreferencePair);
  const chats = buildChatExport(records, chatStyles);

  return {
    dir,
    manifest,
    records,
    splitRecords,
    pairs,
    chats,
    quarantines,
    curriculum,
  };
}

/** Loose structural guard for quarantine entries (their `record` is free-form). */
function isQuarantineEntry(value: unknown): value is QuarantineEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.check === 'string' && typeof v.recordId === 'string' && typeof v.message === 'string';
}
