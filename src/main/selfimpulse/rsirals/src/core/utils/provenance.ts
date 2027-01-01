/**
 * Content-addressed provenance records: every artifact (skill, patch,
 * trajectory, benchmark result) can carry a signed provenance chain
 * (who/what/when produced it, from which inputs, under which policy).
 * Serialization is canonical; signatures are HMAC-SHA256.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalize } from './canonical.js';
import { hmacSha256, safeEqual } from './crypto.js';

/** How the artifact was produced. */
export const ProvenanceOriginSchema = z.enum(['human', 'model', 'tool', 'evolution', 'distillation', 'import']);
export type ProvenanceOrigin = z.infer<typeof ProvenanceOriginSchema>;

/** One provenance step: a production or transformation event. */
export const ProvenanceStepSchema = z.object({
  origin: ProvenanceOriginSchema,
  /** Actor id (user, model id, tool id, pipeline stage). */
  actor: z.string().min(1),
  /** Human description of the step. */
  description: z.string().min(1).max(1000),
  /** Content hashes of consumed inputs. */
  inputs: z.array(z.string().min(1)).default([]),
  /** Wall-clock ISO timestamp. */
  at: z.string().min(1),
  /** Optional policy/approval reference. */
  approvalId: z.string().optional(),
});
export type ProvenanceStep = z.infer<typeof ProvenanceStepSchema>;

/** Full provenance record for one artifact. */
export const ProvenanceRecordSchema = z.object({
  /** Content hash of the artifact this record describes. */
  artifactHash: z.string().min(1),
  artifactKind: z.string().min(1),
  steps: z.array(ProvenanceStepSchema).min(1),
  /** Hash-chain link: hash of the previous step signature (empty for first). */
  chain: z.array(z.string()).default([]),
});
export type ProvenanceRecord = z.infer<typeof ProvenanceRecordSchema>;

/** Content hash of arbitrary JSON-serializable data (canonical form). */
export function contentHash(data: unknown, algorithm: 'sha256' = 'sha256'): string {
  const digest = createHash(algorithm).update(canonicalize(data)).digest('hex');
  return `sha256:${digest}`;
}

/**
 * Build a provenance record for an artifact from its steps, computing the
 * artifact hash and per-step signature chain.
 */
export function buildProvenance(opts: {
  artifact: unknown;
  artifactKind: string;
  steps: ProvenanceStep[];
  signingKey?: string;
}): ProvenanceRecord & { artifactHash: string; signatures: string[] } {
  const artifactHash = contentHash(opts.artifact);
  const record: ProvenanceRecord = {
    artifactHash,
    artifactKind: opts.artifactKind,
    steps: opts.steps,
    chain: [],
  };
  const signatures: string[] = [];
  let prev = '';
  for (let i = 0; i < opts.steps.length; i++) {
    const stepSigInput = prev + '|' + canonicalize({ step: opts.steps[i]!, index: i, artifactHash });
    const sig = opts.signingKey !== undefined ? hmacSha256(opts.signingKey, stepSigInput) : contentHash(stepSigInput);
    signatures.push(sig);
    record.chain.push(sig);
    prev = sig;
  }
  return { ...record, signatures };
}

/**
 * Verify a provenance record: recompute the step chain and check every link.
 * When `signingKey` is given, signatures are verified against HMACs.
 */
export function verifyProvenance(
  record: ProvenanceRecord,
  opts: { signingKey?: string; signatures?: readonly string[] } = {},
): { valid: boolean; badIndex: number | null } {
  let prev = '';
  for (let i = 0; i < record.steps.length; i++) {
    const stepSigInput = prev + '|' + canonicalize({ step: record.steps[i]!, index: i, artifactHash: record.artifactHash });
    const expected = opts.signingKey !== undefined ? hmacSha256(opts.signingKey, stepSigInput) : contentHash(stepSigInput);
    const actual = record.chain[i];
    if (actual === undefined || !safeEqual(expected, actual)) return { valid: false, badIndex: i };
    if (opts.signatures && opts.signatures[i] !== undefined && !safeEqual(opts.signatures[i]!, actual)) {
      return { valid: false, badIndex: i };
    }
    prev = actual;
  }
  return { valid: true, badIndex: null };
}

/** Compose provenance: new record referencing input records as inputs. */
export function composeProvenance(opts: {
  artifact: unknown;
  artifactKind: string;
  origin: ProvenanceOrigin;
  actor: string;
  description: string;
  inputRecords: readonly ProvenanceRecord[];
  approvalId?: string;
  at?: string;
  signingKey?: string;
}): ProvenanceRecord & { signatures: string[] } {
  const inputHashes = opts.inputRecords.map((r) => r.artifactHash);
  return buildProvenance({
    artifact: opts.artifact,
    artifactKind: opts.artifactKind,
    signingKey: opts.signingKey,
    steps: [
      {
        origin: opts.origin,
        actor: opts.actor,
        description: opts.description,
        inputs: inputHashes,
        at: opts.at ?? new Date().toISOString(),
        approvalId: opts.approvalId,
      },
    ],
  });
}
