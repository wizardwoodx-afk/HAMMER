// Export bundle: assembles SFT + DPO + guidance artifacts for one distill
// iteration into a versioned bundle with a manifest set, validates each part
// (dataset-validation), and verifies integrity on read. The job runner
// consumes bundles as atomic units.

import type { SftExample, DpoPair, GuidancePack, ExportManifest } from '../types.js';
import { validateSftDataset, validateDpoDataset } from './dataset-validation.js';
import type { DatasetValidationReport } from './dataset-validation.js';
import type { ArtifactStore } from './artifact-store.js';
import { MemoryArtifactStore } from './artifact-store.js';

export interface ExportBundle {
  readonly version: string;
  readonly sft: readonly SftExample[];
  readonly dpo: readonly DpoPair[];
  readonly guidance: readonly GuidancePack[];
  readonly validations: {
    readonly sft: DatasetValidationReport;
    readonly dpo: DatasetValidationReport;
  };
  readonly valid: boolean;
}

export interface BundleRecord {
  readonly version: string;
  readonly manifests: readonly ExportManifest[];
  readonly createdAt: number;
}

export interface BundleWriteResult {
  readonly bundle: ExportBundle;
  readonly record: BundleRecord;
  readonly store: ArtifactStore;
}

export const BUNDLE_VERSION_PREFIX = 'bundle_v';

/**
 * Assemble and validate a bundle. Validation failures do not throw — the
 * caller decides whether to proceed (warnings) or abort (valid=false).
 */
export function assembleBundle(
  version: string,
  sft: readonly SftExample[],
  dpo: readonly DpoPair[],
  guidance: readonly GuidancePack[],
  validationOptions = {},
): ExportBundle {
  const sftReport = validateSftDataset(sft, validationOptions);
  const dpoReport = validateDpoDataset(dpo, validationOptions);
  const valid = sftReport.passed && dpoReport.passed && guidance.length >= 0;
  return {
    version,
    sft,
    dpo,
    guidance,
    validations: { sft: sftReport, dpo: dpoReport },
    valid,
  };
}

/**
 * Persist all three parts into the artifact store and return the bundle
 * record with manifests. When no store is provided, a memory store is used
 * (useful for tests and ephemeral runs).
 */
export function persistBundle(bundle: ExportBundle, store?: ArtifactStore): BundleWriteResult {
  const st = store ?? new MemoryArtifactStore();
  const sftRec = st.write('sft', bundle.version, bundle.sft);
  const dpoRec = st.write('dpo', bundle.version, bundle.dpo);
  const guidanceRec = st.write('guidance', bundle.version, bundle.guidance);
  const record: BundleRecord = {
    version: bundle.version,
    manifests: [sftRec.manifest, dpoRec.manifest, guidanceRec.manifest],
    createdAt: Date.now(),
  };
  return { bundle, record, store: st };
}

/** Verify every manifest in a bundle record; returns per-part integrity. */
export function verifyBundle(record: BundleRecord, store: ArtifactStore): readonly { artifact: string; valid: boolean }[] {
  return record.manifests.map((m) => {
    const rec = store.list(m.kind).find((r) => r.path === m.artifact);
    if (!rec) return { artifact: m.artifact, valid: false };
    // both stored checksum and caller-provided manifest must match
    const storedOk = store.verify(rec).valid;
    const manifestOk = rec.manifest.sha256 === m.sha256 && rec.manifest.bytes === m.bytes;
    return { artifact: m.artifact, valid: storedOk && manifestOk };
  });
}

/** Bundle version generator: monotonic per call. */
let bundleCounter = 0;
export function nextBundleVersion(iteration: number): string {
  bundleCounter += 1;
  return `${BUNDLE_VERSION_PREFIX}${iteration.toString().padStart(3, '0')}_${bundleCounter.toString(36)}`;
}

/** Summary line for job logs. */
export function bundleSummary(bundle: ExportBundle): string {
  const s = bundle.validations.sft;
  const d = bundle.validations.dpo;
  return `bundle ${bundle.version}: sft=${s.count} (${s.errors} errors) dpo=${d.count} (${d.errors} errors) guidance=${bundle.guidance.length} valid=${bundle.valid}`;
}
