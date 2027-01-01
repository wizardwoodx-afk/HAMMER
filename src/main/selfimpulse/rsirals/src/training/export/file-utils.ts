/**
 * File-writing primitives for dataset exports. All filesystem side effects
 * of the export pipeline live here (conventions: side effects isolated);
 * serialization is delegated to the stable JSON helpers so files are
 * byte-reproducible from the same inputs.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from '../../core/utils/crypto.js';
import { stableJsonl, stableStringify } from '../json.js';

export interface WrittenFile {
  /** File name relative to the dataset directory. */
  readonly name: string;
  /** Absolute path written. */
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  /** Number of JSONL records (0 for JSON documents). */
  readonly records: number;
}

/** Count non-empty JSONL lines (record count for manifest verification). */
export function countJsonlRecords(payload: string): number {
  if (payload.length === 0) return 0;
  return payload.split('\n').filter((line) => line.trim().length > 0).length;
}

/** Write a JSONL file (stable serialization, trailing newline). */
export async function writeJsonlFile(dir: string, name: string, records: readonly unknown[]): Promise<WrittenFile> {
  const payload = stableJsonl(records);
  return writePayload(dir, name, payload, countJsonlRecords(payload));
}

/** Write a pretty, key-sorted JSON document with a trailing newline. */
export async function writeJsonFile(dir: string, name: string, value: unknown): Promise<WrittenFile> {
  const payload = stableStringify(value) + '\n';
  return writePayload(dir, name, payload, 0);
}

async function writePayload(dir: string, name: string, payload: string, records: number): Promise<WrittenFile> {
  const full = path.join(dir, name);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, payload, 'utf8');
  return {
    name,
    path: full,
    bytes: Buffer.byteLength(payload, 'utf8'),
    sha256: sha256(payload),
    records,
  };
}
