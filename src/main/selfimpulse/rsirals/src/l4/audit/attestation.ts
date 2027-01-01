/**
 * Attestation reports (audit module): a single signed artifact that captures
 * the integrity posture of an L4 system at a point in time — archive lineage
 * verification, tamper-evident log verification, benchmark-registry pins and
 * the champion's identity. Attestations are HMAC-signed with the same frozen
 * config secret and verifiable offline (ReHarness arXiv:2610.12668 audit
 * trail; DGM arXiv:2505.22954 lineage accountability).
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { hmacSha256, safeEqual, sha256 } from '../../core/utils/crypto.js';
import { TamperError } from '../errors.js';
import { exportLineageManifest } from './lineage-chain.js';
import type { TamperEvidentLog } from './tamper-log.js';
import type { VariantArchive } from '../archive/variant-archive.js';
import type { FrozenBenchmarkRegistry } from '../evaluation/benchmark-registry.js';
import { ROOT_VARIANT_ID, type VariantRecord } from '../schemas.js';

export interface AttestationReport {
  format: 'rsirals-l4-attestation';
  version: 1;
  createdAt: number;
  archive: {
    totalVariants: number;
    maxGeneration: number;
    championId: string | null;
    championTreeHash: string | null;
    lineage: Array<ReturnType<typeof exportLineageManifest>[number]>;
    integrity: { ok: boolean; checked: number; brokenAt?: string; error?: string };
  };
  log: { ok: boolean; checked: number; entries: number };
  registry: Array<{ benchmarkId: string; version: string; contentHash: string; taskCount: number; gateEnabled: boolean }>;
  attestationHash: string;
  signature: string;
}

export interface AttestationInput {
  /** Fail-closed when false (default): throw on any integrity failure. */
  allowUnsound?: boolean;
}

export class AttestationBuilder {
  constructor(
    private readonly archive: VariantArchive,
    private readonly log: TamperEvidentLog,
    private readonly registry: FrozenBenchmarkRegistry,
    private readonly secret: string,
  ) {}

  /** Build + sign an attestation over the current system state. */
  async build(input: AttestationInput = {}): Promise<AttestationReport> {
    const integrity = await this.archive.verifyIntegrity();
    if (!integrity.ok && !input.allowUnsound) {
      throw new TamperError(`archive integrity failure at ${integrity.brokenAt}: ${integrity.error}`);
    }
    const logVerify = await this.log.verifyFromDisk();
    if (!logVerify.ok && !input.allowUnsound) {
      throw new TamperError(`tamper-evident log failure at seq ${logVerify.brokenAtSeq}: ${logVerify.error}`);
    }
    const champion = await this.archive.champion();
    const lineage = champion ? exportLineageManifest(await this.archive.ancestry(champion.id)) : [];
    const unsigned = {
      format: 'rsirals-l4-attestation' as const,
      version: 1 as const,
      createdAt: Date.now(),
      archive: {
        totalVariants: (await this.archive.stats()).total,
        maxGeneration: (await this.archive.stats()).maxGeneration,
        championId: champion?.id ?? null,
        championTreeHash: champion?.treeHash ?? null,
        lineage,
        integrity: {
          ok: integrity.ok,
          checked: integrity.checked,
          ...(integrity.brokenAt !== undefined ? { brokenAt: integrity.brokenAt } : {}),
          ...(integrity.error !== undefined ? { error: integrity.error } : {}),
        },
      },
      log: { ok: logVerify.ok, checked: logVerify.checked, entries: this.log.all().length },
      registry: this.registry.exportManifest().map((m) => ({
        benchmarkId: m.benchmarkId,
        version: m.version,
        contentHash: m.contentHash,
        taskCount: m.taskCount,
        gateEnabled: m.gateEnabled,
      })),
    };
    const attestationHash = attestationDigest(unsigned);
    return { ...unsigned, attestationHash, signature: hmacSha256(this.secret, attestationHash) };
  }

  /** Verify an attestation (offline): signature + internal consistency. */
  verify(report: AttestationReport): { ok: boolean; error?: string } {
    if (report.format !== 'rsirals-l4-attestation' || report.version !== 1) {
      return { ok: false, error: 'unsupported attestation format' };
    }
    const unsigned = { ...report };
    delete (unsigned as { attestationHash?: string }).attestationHash;
    delete (unsigned as { signature?: string }).signature;
    const expectedHash = attestationDigest(unsigned as unknown as Omit<AttestationReport, 'attestationHash' | 'signature'>);
    if (!safeEqual(expectedHash, report.attestationHash)) {
      return { ok: false, error: 'attestation hash mismatch — content was modified' };
    }
    const expectedSig = hmacSha256(this.secret, report.attestationHash);
    if (!safeEqual(expectedSig, report.signature)) {
      return { ok: false, error: 'attestation signature mismatch' };
    }
    if (!report.archive.integrity.ok || !report.log.ok) {
      return { ok: false, error: 'attestation records unsound integrity state' };
    }
    return { ok: true };
  }
}

function attestationDigest(unsigned: Omit<AttestationReport, 'attestationHash' | 'signature'>): string {
  return sha256(canonicalize(unsigned));
}

/** Convenience: champion identity line for logs/CLI. */
export function describeChampion(record: VariantRecord | null): string {
  if (!record) return 'no champion';
  const root = record.id === ROOT_VARIANT_ID ? ' (root)' : '';
  return `${record.id}${root} gen=${record.generation} score=${record.compositeScore.toFixed(3)} status=${record.status}`;
}
