/**
 * Export manifest — assembles and persists the artifact manifest for training
 * epochs: sha256-addressed entries for DPO/SFT JSONL, checkpoints and metrics
 * (SAGE §artifacts). Provenance-first: every exported file is addressed by its
 * content hash so downstream distillation (L3) can deduplicate and audit.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ExportManifestEntry } from '../../types.js';
import { CheckpointError } from '../../errors.js';

export interface ManifestWriteInput {
  readonly kind: ExportManifestEntry['kind'];
  readonly path: string;
  readonly payload: string;
  readonly records: number;
}

export function sha256Hex(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * Persists one artifact to disk (creating directories as needed) and returns
 * the manifest entry with byte size + sha256.
 */
export async function writeArtifact(input: ManifestWriteInput): Promise<ExportManifestEntry> {
  try {
    await mkdir(dirname(input.path), { recursive: true });
    const bytes = Buffer.byteLength(input.payload, 'utf8');
    await writeFile(input.path, input.payload, 'utf8');
    return {
      path: input.path,
      kind: input.kind,
      records: input.records,
      bytes,
      sha256: sha256Hex(input.payload),
      createdAt: Date.now(),
    };
  } catch (err) {
    throw new CheckpointError(`artifact write failed for ${input.path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * In-memory manifest collector for a training run. Entries are deduplicated
 * by sha256 (re-exporting identical content does not grow the manifest).
 */
export class ManifestBuilder {
  private readonly entries = new Map<string, ExportManifestEntry>();

  add(entry: ExportManifestEntry): ExportManifestEntry {
    this.entries.set(entry.sha256, entry);
    return entry;
  }

  /** Adds from raw payload (hash computed here, file already written). */
  addPayload(kind: ExportManifestEntry['kind'], path: string, payload: string, records: number): ExportManifestEntry {
    const bytes = Buffer.byteLength(payload, 'utf8');
    return this.add({
      path,
      kind,
      records,
      bytes,
      sha256: sha256Hex(payload),
      createdAt: Date.now(),
    });
  }

  get(sha256: string): ExportManifestEntry | undefined {
    return this.entries.get(sha256);
  }

  all(): readonly ExportManifestEntry[] {
    return [...this.entries.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Aggregate stats for epoch metrics. */
  stats(): { artifacts: number; totalBytes: number; totalRecords: number } {
    const all = this.all();
    return {
      artifacts: all.length,
      totalBytes: all.reduce((a, e) => a + e.bytes, 0),
      totalRecords: all.reduce((a, e) => a + e.records, 0),
    };
  }

  /** Serialized manifest payload (itself an artifact kind 'metrics'). */
  serialize(): string {
    return JSON.stringify(
      { version: 1, generatedAt: Date.now(), entries: this.all() },
      null,
      2,
    );
  }
}

/**
 * Content-addressed artifact path: `<dir>/<kind>-<sha256 prefix>.jsonl` —
 * identical payloads map to identical files (idempotent exports).
 */
export function artifactPath(directory: string, kind: ExportManifestEntry['kind'], sha256: string, epoch: number): string {
  return `${directory}/${kind}-epoch${epoch}-${sha256.slice(0, 12)}.jsonl`;
}

/**
 * Deduplicates manifest entries across epochs — L3 distillation consumes the
 * union; duplicate content (same sha256) is collapsed.
 */
export function dedupeManifest(entries: readonly ExportManifestEntry[]): readonly ExportManifestEntry[] {
  const byHash = new Map<string, ExportManifestEntry>();
  for (const e of entries) {
    const existing = byHash.get(e.sha256);
    if (existing === undefined || e.createdAt < existing.createdAt) byHash.set(e.sha256, e);
  }
  return [...byHash.values()].sort((a, b) => a.createdAt - b.createdAt);
}
