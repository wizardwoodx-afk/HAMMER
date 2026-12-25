/**
 * Task capsule contracts (blueprint §17.3): a compact, user-controlled bundle
 * of goal, plan versions, relevant artifacts, and redacted event history for
 * resume, backup, or handoff. Credentials and secrets are never included.
 *
 * The archive format is a ZIP-compatible container produced by the local
 * capsule writer; import validates traversal, size, count, and checksums and
 * starts imported runs paused with no capabilities.
 */

import { z } from "zod/v3";
import { contentHashOfUtf8 } from "./canonical.js";

export const CAPSULE_FORMAT_VERSION = 1;
export const CAPSULE_MANIFEST_ENTRY = "capsule-manifest.json";

export const CapsuleManifestSchema = z
  .object({
    formatVersion: z.number().int().nonnegative(),
    appVersion: z.string().min(1).max(40),
    schemaVersions: z
      .object({
        events: z.number().int().nonnegative(),
        plan: z.number().int().nonnegative(),
        actions: z.number().int().nonnegative(),
      })
      .strict(),
    capsuleId: z.string().min(1),
    createdAt: z.string().min(1),
    origin: z.enum(["export", "import"]),
    run: z
      .object({
        id: z.string().min(1),
        title: z.string().min(1).max(300),
        goal: z.string().min(1).max(20_000),
        statusAtExport: z.string().min(1).max(40),
      })
      .strict(),
    planRevisions: z
      .array(
        z
          .object({
            revision: z.number().int().nonnegative(),
            planJson: z.string().min(1),
          })
          .strict(),
      )
      .max(50),
    artifacts: z
      .array(
        z
          .object({
            artifactId: z.string().min(1),
            title: z.string().min(1).max(300),
            contentHash: z.string().min(1),
            mimeType: z.string().min(1),
            entryName: z.string().min(1).max(400),
            bytes: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(500),
    events: z
      .array(
        z
          .object({
            seq: z.number().int().nonnegative(),
            type: z.string().min(1).max(80),
            recordedAt: z.string().min(1),
            payloadJson: z.string().min(1),
          })
          .strict(),
      )
      .max(20_000),
    redaction: z
      .object({
        level: z.enum(["none", "minimal", "standard", "strict"]),
        removedPayloadTypes: z.array(z.string().min(1)).max(100),
        note: z.string().max(2000),
      })
      .strict(),
    exclusions: z.array(z.string().min(1).max(200)).max(50),
    manifestHash: z.string().min(1),
  })
  .strict();
export type CapsuleManifest = z.infer<typeof CapsuleManifestSchema>;

export const CapsuleLimits = {
  maxEntries: 2000,
  maxUncompressedBytes: 268_435_456, // 256 MiB
  maxEntryUncompressedBytes: 64_104_608, // 64 MiB
  maxCompressionRatio: 200,
  maxPathLength: 400,
} as const;

export const CapsuleImportWarnings = {
  unknownPayloadType: "capsule/unknown-payload-type",
  skippedArtifact: "capsule/skipped-artifact",
  checksumMismatch: "capsule/checksum-mismatch",
  truncatedEvents: "capsule/truncated-events",
  grantsStripped: "capsule/grants-stripped",
} as const;

export interface CapsuleExportRequest {
  readonly runId: string;
  readonly outputPath: string;
  readonly includeArtifacts: readonly string[];
  readonly redactionLevel: "minimal" | "standard" | "strict";
  readonly maxBytes?: number;
}

export interface CapsuleExportPreview {
  readonly runId: string;
  readonly artifactCount: number;
  readonly eventCount: number;
  readonly estimatedBytes: number;
  readonly excluded: readonly { readonly kind: string; readonly reason: string }[];
}

export interface CapsuleExportResult {
  readonly capsuleId: string;
  readonly outputPath: string;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly manifest: CapsuleManifest;
}

export interface CapsuleImportResult {
  readonly capsuleId: string;
  readonly importedRunId: string;
  readonly artifactCount: number;
  readonly eventCount: number;
  readonly warnings: readonly string[];
  readonly startedPaused: true;
}

/**
 * Event payload redaction for capsule export. Approval payloads, provider
 * usage, and any payload type containing credentials are removed entirely;
 * remaining text fields pass through pattern scrubbing.
 */
export const CAPSULE_REDACTED_EVENT_TYPES: readonly string[] = [
  "approval.requested",
  "approval.granted",
  "approval.rejected",
  "approval.consumed",
  "provider.usage",
  "user.message",
];

export function redactTextForCapsule(text: string, level: "minimal" | "standard" | "strict"): string {
  let out = text
    .replace(/(?:\/|\\)[A-Za-z0-9._~@:/\\-]{8,}/g, "<path>")
    .replace(/\b[0-9a-f]{40,64}\b/gi, "<digest>");
  if (level !== "minimal") {
    out = out
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, "<phone>");
  }
  if (level === "strict") {
    out = out.replace(/\b(?:\d[ -]*?){13,19}\b/g, "<number-sequence>");
  }
  return out;
}

export function computeManifestHash(manifest: Omit<CapsuleManifest, "manifestHash">): string {
  return contentHashOfUtf8(JSON.stringify(manifest));
}
