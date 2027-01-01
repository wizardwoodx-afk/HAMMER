// Export artifact manifests + JSONL writer with sha256 checksums
// (distillation job runner support; conventions: checksummed artifacts).

import { mkdirSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sha256Hex, toJsonl } from '../util.js';
import type { ExportManifest } from '../types.js';

export interface ArtifactWriteResult {
  readonly manifest: ExportManifest;
  readonly path: string;
}

/** Write records to a JSONL artifact and return its manifest with checksum. */
export function writeArtifact(
  path: string,
  kind: ExportManifest['kind'],
  records: readonly unknown[],
  extra: { createdAt?: number } = {},
): ArtifactWriteResult {
  const content = toJsonl(records);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
  const bytes = Buffer.byteLength(content, 'utf8');
  const manifest: ExportManifest = {
    artifact: path,
    kind,
    count: records.length,
    sha256: sha256Hex(content),
    bytes,
    createdAt: extra.createdAt ?? Date.now(),
  };
  return { manifest, path };
}

/** Verify an artifact against its manifest (checksum integrity check). */
export function verifyArtifact(path: string, manifest: ExportManifest): { valid: boolean; actualSha?: string; actualBytes?: number } {
  try {
    const stat = statSync(path);
    const content = readFileSync(path).toString('utf8');
    return {
      valid: stat.size === manifest.bytes && sha256Hex(content) === manifest.sha256,
      actualSha: sha256Hex(content),
      actualBytes: stat.size,
    };
  } catch {
    return { valid: false };
  }
}
