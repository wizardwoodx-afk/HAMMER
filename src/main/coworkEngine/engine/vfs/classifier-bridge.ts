// Link between content writes and the classifier.
//
// Each write classifies the bytes and stores the complete report on the node's
// classification row. Classification is best effort at this seam: a failure in
// the classifier leaves the write intact with no stored report. Reads parse the
// stored payload back into a typed report.

import { createHash } from 'node:crypto';
import type { ClassificationReport } from '../shared/apiContracts';
import type { FileCategory } from '../classifier/types';
import { classifyFile } from '../classifier';
import { getVfsPorts, type VfsRepository } from './types';
import { decodeTextBytes } from './blobs';

function repo(): VfsRepository {
  return getVfsPorts().repo;
}

/** Buffers above this size skip text extraction and deep inspection. */
export const CLASSIFIER_FAST_MODE_BYTES = 2 * 1024 * 1024;

const HEAD_BYTES = 4096;
const TEXT_SAMPLE_BYTES = 64 * 1024;

function byteEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (const byte of bytes) counts[byte] += 1;
  let entropy = 0;
  for (const count of counts) {
    if (count === 0) continue;
    const ratio = count / bytes.length;
    entropy -= ratio * Math.log2(ratio);
  }
  return entropy;
}

function crc32(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function semanticCategoryOf(category: FileCategory): ClassificationReport['semantics']['category'] {
  switch (category) {
    case 'source':
    case 'test':
      return 'code';
    case 'config':
    case 'vcs':
    case 'build':
      return 'config';
    case 'document':
      return 'document';
    case 'asset':
      return 'media';
    case 'archive':
      return 'archive';
    case 'lockfile':
      return 'lockfile';
    case 'notebook':
      return 'notebook';
    default:
      return 'data';
  }
}

function structuralKindOf(
  category: FileCategory,
  textBinary: string,
): ClassificationReport['identity']['structuralKind'] {
  if (category === 'archive') return 'archive';
  if (category === 'asset') return 'image';
  if (category === 'binary') return 'binary';
  if (textBinary === 'binary') return 'binary';
  return 'text';
}

function riskBandOf(score: number): ClassificationReport['risk']['band'] {
  if (score >= 90) return 'critical';
  if (score >= 70) return 'high';
  if (score >= 40) return 'medium';
  if (score > 0) return 'low';
  return 'clean';
}

/**
 * Build a report from the classifier's file view plus the raw bytes, then
 * persist it with the promoted columns used by listings and filters.
 */
function buildReport(fileName: string, bytes: Uint8Array, sha256: string): ClassificationReport {
  const fastMode = bytes.length > CLASSIFIER_FAST_MODE_BYTES;
  const decoded = fastMode ? { text: null } : decodeTextBytes(bytes.subarray(0, TEXT_SAMPLE_BYTES));
  const classified = classifyFile({
    name: fileName,
    byteSize: bytes.length,
    headBytes: bytes.subarray(0, HEAD_BYTES),
    text: decoded.text ?? undefined,
  });
  const entropy = byteEntropy(bytes);
  const category = semanticCategoryOf(classified.category);
  const structuralKind = structuralKindOf(classified.category, classified.textBinary);
  return {
    schemaVersion: 2,
    input: {
      fileName,
      byteSize: bytes.length,
      extension: fileName.includes('.') ? `.${fileName.split('.').pop()}` : '',
      declaredMime: null,
    },
    identity: {
      matchedSignatures: [],
      mimeType: classified.mime,
      mimeSource: 'extension',
      structuralKind,
      formatFamily: classified.category,
      formatVersion: null,
      description: classified.signals.join('; '),
      confidence: classified.confidence,
      mismatches: [],
    },
    text: null,
    code: null,
    data: null,
    document: null,
    image: null,
    archive: null,
    semantics: {
      category,
      subcategory: classified.role,
      roles: [classified.role],
      tags: classified.signals,
      rationale: classified.signals.join('; '),
    },
    risk: {
      score: classified.riskScore,
      band: riskBandOf(classified.riskScore),
      findings: [],
      secretCount: 0,
      piiCount: 0,
      isLikelySecretsFile: false,
      quarantineRecommended: false,
    },
    entropy: {
      shannon: entropy,
      chiSquare: 0,
      printableRatio: 0,
      controlRatio: 0,
      verdict: 'structured',
    },
    hashes: {
      sha256,
      md5: createHash('md5').update(bytes).digest('hex'),
      crc32: crc32(bytes),
    },
    deepProbes: null,
    media: null,
    deepBinary: null,
    processing: { stages: [], totalMs: 0 },
  };
}

/**
 * Classify bytes for a node and upsert its classification row. Returns the
 * report, or null when the classifier itself failed.
 */
export async function classifyAndPersist(
  client: VfsRepository,
  nodeId: string,
  fileName: string,
  bytes: Uint8Array,
  blobSha256: string,
): Promise<ClassificationReport | null> {
  let report: ClassificationReport;
  try {
    report = buildReport(fileName, bytes, blobSha256);
  } catch {
    return null;
  }

  const data = {
    nodeId,
    blobSha256,
    mimeType: report.identity.mimeType,
    structuralKind: report.identity.structuralKind,
    semanticCategory: report.semantics.category,
    language: report.code !== null ? report.code.language : '',
    framework: '',
    entropy: report.entropy.shannon,
    riskScore: report.risk.score,
    confidence: report.identity.confidence,
    resultJson: JSON.stringify(report),
  };
  await client.fileClassification.upsert({
    where: { nodeId },
    create: data,
    update: data,
  });
  return report;
}

function isClassificationReportShape(value: unknown): value is ClassificationReport {
  if (typeof value !== 'object' || value === null) return false;
  const report = value as Record<string, unknown>;
  return (
    report.schemaVersion === 2 &&
    typeof report.identity === 'object' &&
    report.identity !== null &&
    typeof report.risk === 'object' &&
    report.risk !== null &&
    typeof report.semantics === 'object' &&
    report.semantics !== null
  );
}

/** Parse a stored report payload; returns null for absent or malformed data. */
export function parseClassificationReport(json: string | null | undefined): ClassificationReport | null {
  if (typeof json !== 'string' || json.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return isClassificationReportShape(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Load the persisted report for a node, or null when it has none. */
export async function loadClassification(
  nodeId: string,
  client: VfsRepository = repo(),
): Promise<ClassificationReport | null> {
  const row = await client.fileClassification.findUnique({ where: { nodeId } });
  return parseClassificationReport(row !== null ? row.resultJson : null);
}
