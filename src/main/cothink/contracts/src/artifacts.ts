/**
 * Artifact and provenance ledger contracts (blueprint §17.2).
 *
 * Every artifact links to its source files, tool outputs, originating
 * run/step/action, model configuration, and verification evidence. A local
 * hash identifies a specific snapshot; it does not prove that contents are
 * true, and the ledger is not marketed as tamper-proof.
 */

import { z } from "zod/v3";
import { contentHashOfUtf8 } from "./canonical.js";

export const ARTIFACT_STATUSES = [
  "staged",
  "committed",
  "verified",
  "changed",
  "missing",
  "deleted",
] as const;
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number];

export function isArtifactStatus(value: unknown): value is ArtifactStatus {
  return typeof value === "string" && (ARTIFACT_STATUSES as readonly string[]).includes(value);
}

export const ArtifactRecordSchema = z
  .object({
    id: z.string().min(1),
    runId: z.string().min(1),
    stepId: z.string().min(1),
    pathOrUri: z.string().min(1).max(4096),
    contentHash: z.string().min(1),
    bytes: z.number().int().nonnegative(),
    mimeType: z.string().min(1).max(200),
    status: z.enum(ARTIFACT_STATUSES),
    provenanceEventId: z.string().min(1),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    title: z.string().min(1).max(300),
    userEdited: z.boolean().default(false),
  })
  .strict();
export type ArtifactRecord = z.infer<typeof ArtifactRecordSchema>;

export const ProvenanceInputSchema = z
  .object({
    resourceId: z.string().min(1),
    contentHash: z.string().min(1),
    trustClass: z.enum([
      "user-request",
      "installed-skill",
      "local-document",
      "web-content",
      "tool-observation",
    ]),
    observedAt: z.string().min(1),
  })
  .strict();
export type ProvenanceInput = z.infer<typeof ProvenanceInputSchema>;

export const ProvenanceRecordSchema = z
  .object({
    artifactId: z.string().min(1),
    runId: z.string().min(1),
    stepId: z.string().min(1),
    actionId: z.string().nullable(),
    toolId: z.string().nullable(),
    modelConfigSummary: z.string().max(300).nullable(),
    inputs: z.array(ProvenanceInputSchema).max(200),
    outputHash: z.string().min(1),
    verificationEventIds: z.array(z.string().min(1)).max(100),
    createdAt: z.string().min(1),
    note: z.string().max(2000).nullable(),
  })
  .strict();
export type ProvenanceRecord = z.infer<typeof ProvenanceRecordSchema>;

export function artifactTitleFromPath(pathOrUri: string): string {
  const withoutQuery = pathOrUri.split("?")[0] ?? pathOrUri;
  const segments = withoutQuery.split(/[/\\]/u);
  const last = segments[segments.length - 1] ?? withoutQuery;
  return last.length > 0 ? last : withoutQuery.slice(0, 120);
}

export function guessMimeType(pathOrUri: string): string {
  const lower = pathOrUri.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  const table: Record<string, string> = {
    txt: "text/plain",
    md: "text/markdown",
    markdown: "text/markdown",
    csv: "text/csv",
    tsv: "text/tab-separated-values",
    json: "application/json",
    jsonl: "application/x-ndjson",
    yaml: "text/yaml",
    yml: "text/yaml",
    html: "text/html",
    css: "text/css",
    js: "text/javascript",
    mjs: "text/javascript",
    cjs: "text/javascript",
    ts: "text/typescript",
    tsx: "text/typescript",
    py: "text/x-python",
    sh: "text/x-shellscript",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    zip: "application/zip",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return table[ext] ?? "application/octet-stream";
}

export function contentHashOfArtifactText(text: string): string {
  return contentHashOfUtf8(text);
}

export function isTextualMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/x-ndjson" ||
    mime === "application/xml" ||
    mime === "image/svg+xml"
  );
}

/** Verification evidence attached to an artifact after checks run. */
export const ArtifactVerificationSchema = z
  .object({
    artifactId: z.string().min(1),
    allPassed: z.boolean(),
    checks: z
      .array(
        z
          .object({
            kind: z.string().min(1).max(60),
            passed: z.boolean(),
            detail: z.string().min(1).max(2000),
            digest: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    verifiedAt: z.string().min(1),
    verificationBundleId: z.string().min(1),
  })
  .strict();
export type ArtifactVerification = z.infer<typeof ArtifactVerificationSchema>;

/**
 * "Sources used" view model: what the UI shows when the user asks why an
 * artifact exists. Missing evidence is labeled missing, never fabricated.
 */
export interface ArtifactProvenanceView {
  readonly artifactId: string;
  readonly title: string;
  readonly pathOrUri: string;
  readonly status: ArtifactStatus;
  readonly contentHash: string;
  readonly inputs: readonly ProvenanceInput[];
  readonly modelSummary: string | null;
  readonly verification: ArtifactVerification | null;
  readonly changedSinceVerify: boolean;
  readonly caveats: readonly string[];
}
