/**
 * Artifact service (blueprint §17.2, CW-016): registration, provenance
 * ledger, adaptive verification bundles, and changed-detection. A manually
 * edited artifact is marked changed, never presented as the verified output.
 */

import {
  contentHashOfUtf8,
  guessMimeType,
  nowIso,
  artifactTitleFromPath,
  type ArtifactRecord,
  type ArtifactVerification,
  type ProvenanceInput,
  type ProvenanceRecord,
  type IsoTimestamp,
} from "@co-think/contracts";
import { ScopedFs } from "@co-think/tools";
import type { ArtifactRepository, ArtifactVerificationRepository, ProvenanceRepository } from "@co-think/storage";
import type { VerifierRegistry, VerificationCheckResult } from "./verifier.js";
import type { CompletionCheck } from "@co-think/contracts";

export interface ArtifactServiceDeps {
  readonly artifacts: ArtifactRepository;
  readonly provenance: ProvenanceRepository;
  readonly verifications: ArtifactVerificationRepository;
  readonly verifier: VerifierRegistry;
  readonly modelConfigSummary: string | null;
}

export interface RegisterArtifactInput {
  readonly runId: string;
  readonly stepId: string;
  readonly actionId: string | null;
  readonly toolId: string | null;
  readonly pathOrUri: string;
  readonly contentHash: string;
  readonly bytes: number;
  readonly provenanceEventId: string;
  readonly inputs: readonly ProvenanceInput[];
  readonly title?: string;
  readonly at: string;
}

export class ArtifactService {
  private readonly deps: ArtifactServiceDeps;

  constructor(deps: ArtifactServiceDeps) {
    this.deps = deps;
  }

  register(input: RegisterArtifactInput): ArtifactRecord {
    const record = this.deps.artifacts.register({
      runId: input.runId,
      stepId: input.stepId,
      pathOrUri: input.pathOrUri,
      contentHash: input.contentHash,
      bytes: input.bytes,
      mimeType: guessMimeType(input.pathOrUri),
      provenanceEventId: input.provenanceEventId,
      title: input.title ?? artifactTitleFromPath(input.pathOrUri),
      status: "committed",
      at: input.at as IsoTimestamp,
    });
    this.deps.provenance.put({
      artifactId: record.id,
      runId: input.runId,
      stepId: input.stepId,
      actionId: input.actionId,
      toolId: input.toolId,
      modelConfigSummary: this.deps.modelConfigSummary,
      inputs: [...input.inputs].slice(0, 200),
      outputHash: input.contentHash,
      verificationEventIds: [],
      createdAt: input.at,
      note: null,
    });
    return record;
  }

  artifact(artifactId: string): ArtifactRecord | null {
    return this.deps.artifacts.get(artifactId);
  }

  listForRun(runId: string): readonly ArtifactRecord[] {
    return this.deps.artifacts.listForRun(runId);
  }

  provenanceOf(artifactId: string): ProvenanceRecord | null {
    return this.deps.provenance.get(artifactId);
  }

  verificationOf(artifactId: string): ArtifactVerification | null {
    return this.deps.verifications.get(artifactId);
  }

  /**
   * Re-read the artifact from disk and compare against the recorded hash.
   * "changed" means a user or external process edited it after creation.
   */
  detectExternalChange(artifactId: string, capabilities: readonly CapabilityForFs[]): "unchanged" | "changed" | "missing" | "unknown" {
    const record = this.deps.artifacts.get(artifactId);
    if (record === null) {
      return "unknown";
    }
    const fs = new ScopedFs(capabilities as never);
    try {
      const stat = fs.stat("read", record.pathOrUri);
      if (!stat.exists) {
        this.deps.artifacts.markStatus(artifactId, "missing", nowIso());
        return "missing";
      }
      const read = fs.readText("read", record.pathOrUri, 10_485_760);
      if (read.contentHash !== record.contentHash) {
        this.deps.artifacts.updateHash(artifactId, read.contentHash, read.bytes, "changed", nowIso());
        this.deps.artifacts.markUserEdited(artifactId, nowIso());
        return "changed";
      }
      return "unchanged";
    } catch {
      return "unknown";
    }
  }

  /**
   * Adaptive verification: run the mapped check bundle for an artifact.
   * Mechanical results are recorded verbatim; deferred results (human
   * review, remote state) are labeled as awaiting review.
   */
  async verifyArtifact(input: {
    artifactId: string;
    checks: readonly CompletionCheck[];
    capabilities: readonly CapabilityForFs[];
    bundleId: string;
    at: string;
    signal: AbortSignal;
  }): Promise<ArtifactVerification> {
    const record = this.deps.artifacts.get(input.artifactId);
    if (record === null) {
      throw new Error("verify unknown artifact");
    }
    const { allPassed, results } = await this.deps.verifier.runAll(input.checks, {
      capabilities: input.capabilities as never,
      artifacts: [
        {
          artifactId: record.id,
          pathOrUri: record.pathOrUri,
          contentHash: record.contentHash,
          bytes: record.bytes,
        },
      ],
      now: input.at,
      signal: input.signal,
    });
    const verification: ArtifactVerification = {
      artifactId: input.artifactId,
      allPassed,
      checks: results.map((result: VerificationCheckResult) => ({
        kind: result.kind,
        passed: result.passed,
        detail: result.detail,
        ...(result.digest !== undefined ? { digest: result.digest } : {}),
      })),
      verifiedAt: input.at,
      verificationBundleId: input.bundleId,
    };
    this.deps.verifications.put(verification);
    this.deps.artifacts.markStatus(input.artifactId, allPassed ? "verified" : "committed", input.at);
    return verification;
  }
}

// The ScopedFs type from @co-think/tools requires full Capability records.
export type CapabilityForFs = {
  id: string;
  grantId: string;
  runId: string;
  canonicalRoot: string;
  operations: readonly string[];
  issuedAt: string;
  expiresAt: string | null;
  contentHashBinding: string | null;
};

export function hashOf(text: string): string {
  return contentHashOfUtf8(text);
}
