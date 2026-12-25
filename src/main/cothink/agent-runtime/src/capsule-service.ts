/**
 * Task capsules (blueprint §17.3, CW-017): export → preview → redact →
 * archive → verify; import with strict guards and NO restored grants or
 * approvals. Imported runs start paused with no capabilities.
 *
 * Never included: credentials, raw approval tokens, unrelated history,
 * resource grants. Event payloads of sensitive types are dropped entirely;
 * remaining text passes through pattern redaction.
 */

import * as nodeFs from "node:fs";
import {
  CAPSULE_FORMAT_VERSION,
  CAPSULE_MANIFEST_ENTRY,
  CAPSULE_REDACTED_EVENT_TYPES,
  CapsuleLimits,
  CapsuleManifestSchema,
  computeManifestHash,
  newCapsuleId,
  newRunId,
  nowIso,
  redactTextForCapsule,
  safeParseEventPayload,
  type CapsuleExportPreview,
  type CapsuleExportResult,
  type CapsuleImportResult,
  type CapsuleManifest,
  type RunEventEnvelope,
} from "@co-think/contracts";
import { buildZip, readZip, ZipFormatError } from "./zip.js";
import { redactValue } from "@co-think/policy";
import type { ArtifactRepository, EventStore, RunRepository, PlanVersionRepository } from "@co-think/storage";
import type { RedactionLevel } from "@co-think/contracts";

export interface CapsuleServiceDeps {
  readonly runs: RunRepository;
  readonly events: EventStore;
  readonly plans: PlanVersionRepository;
  readonly artifacts: ArtifactRepository;
  readonly appVersion: string;
}

export type CapsuleRedactionLevel = "minimal" | "standard" | "strict";

export class CapsuleError extends Error {
  constructor(message: string, readonly userSafeMessage: string) {
    super(message);
    this.name = "CapsuleError";
  }
}

export class CapsuleService {
  private readonly deps: CapsuleServiceDeps;

  constructor(deps: CapsuleServiceDeps) {
    this.deps = deps;
  }

  previewExport(runId: string, artifactIds: readonly string[]): CapsuleExportPreview {
    const run = this.requireRun(runId);
    const artifacts = this.deps.artifacts.listForRun(runId).filter((artifact) => artifactIds.length === 0 || artifactIds.includes(artifact.id));
    const eventCount = this.deps.events.latestSeq(runId) + 1;
    const estimatedBytes = artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0) + eventCount * 400 + 4096;
    const excluded: { kind: string; reason: string }[] = [
      { kind: "credentials", reason: "never exported (API keys, tokens, secrets)" },
      { kind: "approvals", reason: "approval records are not portable authorization" },
      { kind: "grants", reason: "workspace grants never transfer" },
    ];
    void run;
    return {
      runId,
      artifactCount: artifacts.length,
      eventCount,
      estimatedBytes,
      excluded,
    };
  }

  exportCapsule(input: {
    runId: string;
    artifactIds: readonly string[];
    outputPath: string;
    redactionLevel: CapsuleRedactionLevel;
  }): CapsuleExportResult {
    const run = this.requireRun(input.runId);
    const artifacts = this.deps.artifacts.listForRun(input.runId).filter(
      (artifact) => input.artifactIds.length === 0 || input.artifactIds.includes(artifact.id),
    );
    const events = this.deps.events.readAll(input.runId);
    const planVersions = this.deps.plans.listAll(input.runId);

    const redactedEvents = events
      .filter((event) => !CAPSULE_REDACTED_EVENT_TYPES.includes(event.type))
      .map((event) => ({
        seq: event.seq,
        type: event.type,
        recordedAt: event.recordedAt,
        payloadJson: redactPayloadJson(event.payload, input.redactionLevel),
      }))
      .slice(0, CapsuleLimits.maxEntries);

    const manifestBase = {
      formatVersion: CAPSULE_FORMAT_VERSION,
      appVersion: this.deps.appVersion,
      schemaVersions: { events: 1, plan: 2, actions: 1 },
      capsuleId: newCapsuleId(),
      createdAt: nowIso(),
      origin: "export" as const,
      run: {
        id: run.id,
        title: redactTextForCapsule(run.title, input.redactionLevel),
        goal: redactTextForCapsule(run.goal, input.redactionLevel),
        statusAtExport: run.status,
      },
      planRevisions: planVersions.map((version) => ({
        revision: version.revision,
        planJson: redactTextForCapsule(version.planJson, input.redactionLevel),
      })),
      artifacts: artifacts.map((artifact) => ({
        artifactId: artifact.id,
        title: artifact.title,
        contentHash: artifact.contentHash,
        mimeType: artifact.mimeType,
        entryName: `artifacts/${sanitizeEntry(artifact.id)}.${extensionForMime(artifact.mimeType)}`,
        bytes: artifact.bytes,
      })),
      events: redactedEvents,
      redaction: {
        level: input.redactionLevel,
        removedPayloadTypes: [...CAPSULE_REDACTED_EVENT_TYPES],
        note: "Sensitive payload types removed; text pattern-redacted.",
      },
      exclusions: ["credentials", "approval-tokens", "workspace-grants", "provider-usage"],
    };
    const manifest: CapsuleManifest = { ...manifestBase, manifestHash: computeManifestHash(manifestBase) };

    const zipEntries: { name: string; data: Uint8Array }[] = [
      { name: CAPSULE_MANIFEST_ENTRY, data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    ];
    for (const artifact of manifest.artifacts) {
      const record = artifacts.find((candidate) => candidate.id === artifact.artifactId);
      if (record === undefined) {
        continue;
      }
      try {
        const data = nodeFs.readFileSync(record.pathOrUri);
        zipEntries.push({ name: artifact.entryName, data: new Uint8Array(data) });
      } catch {
        // artifact missing on disk: listed in manifest, entry skipped, and
        // the importer will surface a checksum/missing warning
      }
    }
    const zip = buildZip(zipEntries, new Date());
    nodeFs.writeFileSync(input.outputPath, zip.bytes);
    return {
      capsuleId: manifest.capsuleId,
      outputPath: input.outputPath,
      entryCount: zip.entryCount,
      totalBytes: zip.bytes.length,
      manifest,
    };
  }

  /** Parse + validate a capsule file WITHOUT importing anything. */
  previewImport(path: string): { manifest: CapsuleManifest | null; problem: string | null } {
    try {
      const bytes = new Uint8Array(nodeFs.readFileSync(path));
      const entries = readZip(bytes);
      const manifestEntry = entries.find((entry) => entry.name === CAPSULE_MANIFEST_ENTRY);
      if (manifestEntry === undefined) {
        return { manifest: null, problem: "capsule manifest entry missing" };
      }
      const parsed = CapsuleManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(manifestEntry.data)));
      if (!parsed.success) {
        return { manifest: null, problem: `manifest invalid: ${parsed.error.issues[0]?.message ?? "unknown"}` };
      }
      if (parsed.data.formatVersion > CAPSULE_FORMAT_VERSION) {
        return { manifest: null, problem: `capsule format v${parsed.data.formatVersion} is newer than supported v${CAPSULE_FORMAT_VERSION}` };
      }
      return { manifest: parsed.data, problem: null };
    } catch (error) {
      if (error instanceof ZipFormatError) {
        return { manifest: null, problem: error.userSafeMessage };
      }
      return { manifest: null, problem: `unreadable archive: ${(error as Error).message.slice(0, 200)}` };
    }
  }

  /**
   * Import into a NEW paused run. Grants, approvals, and credentials are
   * never restored; the run is created with no capabilities and stays paused
   * until the user deliberately starts it.
   */
  importCapsule(path: string): CapsuleImportResult {
    const bytes = new Uint8Array(nodeFs.readFileSync(path));
    const entries = readZip(bytes);
    const manifestEntry = entries.find((entry) => entry.name === CAPSULE_MANIFEST_ENTRY);
    if (manifestEntry === undefined) {
      throw new CapsuleError("manifest entry missing", "That capsule has no manifest; import refused.");
    }
    const parsed = CapsuleManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(manifestEntry.data)));
    if (!parsed.success) {
      throw new CapsuleError("manifest invalid", "That capsule manifest is invalid; import refused.");
    }
    const manifest = parsed.data;
    if (manifest.formatVersion > CAPSULE_FORMAT_VERSION) {
      throw new CapsuleError("format too new", `Capsule format v${manifest.formatVersion} is not supported (this app supports v${CAPSULE_FORMAT_VERSION}).`);
    }

    const warnings: string[] = [];
    const importedRunId = newRunId();
    const at = nowIso();

    // Run record: paused state, no grants, no capabilities.
    this.deps.runs.create({
      id: importedRunId,
      title: `[imported] ${manifest.run.title}`.slice(0, 200),
      goal: manifest.run.goal,
      status: "created",
      createdAt: at,
      updatedAt: at,
      modelConfigRef: null,
      contractVersion: 0,
      generation: 1,
      budget: { maxToolCalls: 60, maxModelCalls: 40, maxWallTimeSeconds: 900, maxOutputBytes: 5_242_880, maxCostMicros: null },
    });

    for (const version of manifest.planRevisions) {
      try {
        const plan = JSON.parse(version.planJson) as Record<string, unknown>;
        this.deps.plans.insert(importedRunId, version.revision, plan as never, {
          revision: version.revision,
          createdAt: at,
          createdBy: "system",
          replacesRevision: version.revision > 0 ? version.revision - 1 : null,
          changeSummary: "imported from capsule",
        }, at);
      } catch {
        warnings.push(`plan revision ${version.revision} unreadable; skipped`);
      }
    }

    // Imported artifacts land next to their source capsule path? No: they
    // stay INSIDE the import staging area under the capsule's own directory.
    const importDir = path.replace(/[/\\][^/\\]+$/u, "");
    const stagingRoot = `${importDir}/.cowork-capsules/import-${manifest.capsuleId.slice(0, 12)}`;
    nodeFs.mkdirSync(stagingRoot, { recursive: true });
    let artifactCount = 0;
    for (const artifact of manifest.artifacts) {
      const entry = entries.find((candidate) => candidate.name === artifact.entryName);
      if (entry === undefined) {
        warnings.push(`artifact missing from archive: ${artifact.title}`);
        continue;
      }
      if (!entry.crcOk) {
        warnings.push(`checksum mismatch for artifact: ${artifact.title}`);
        continue;
      }
      const target = `${stagingRoot}/${sanitizeEntry(artifact.artifactId)}.${extensionForMime(artifact.mimeType)}`;
      nodeFs.writeFileSync(target, entry.data);
      this.deps.artifacts.register({
        runId: importedRunId,
        stepId: "imported",
        pathOrUri: target,
        contentHash: artifact.contentHash,
        bytes: entry.data.length,
        mimeType: artifact.mimeType,
        provenanceEventId: `capsule:${manifest.capsuleId}`,
        title: artifact.title,
        status: "staged",
        at,
      });
      artifactCount += 1;
    }

    let eventCount = 0;
    for (const event of manifest.events) {
      const check = safeParseEventPayload(event.type as never, JSON.parse(event.payloadJson));
      if (!check.ok) {
        warnings.push(`event seq ${event.seq} (${event.type}) failed schema; skipped`);
        continue;
      }
      this.deps.events.appendUnsafe(importedRunId, event.type as never, JSON.parse(event.payloadJson), event.recordedAt, {
        skipProjectionStatusUpdate: true,
      });
      eventCount += 1;
    }

    this.deps.events.append(
      importedRunId,
      "capsule.imported",
      {
        capsuleId: manifest.capsuleId,
        importedRunId,
        entryCount: entries.length,
        warnings: warnings.slice(0, 50),
      },
      at,
    );

    return {
      capsuleId: manifest.capsuleId,
      importedRunId,
      artifactCount,
      eventCount,
      warnings: ["Imported run starts paused with NO permissions; grants and approvals are never restored.", ...warnings],
      startedPaused: true,
    };
  }

  private requireRun(runId: string) {
    const run = this.deps.runs.get(runId);
    if (run === null) {
      throw new CapsuleError(`unknown run ${runId.slice(0, 8)}`, "That task no longer exists.");
    }
    return run;
  }
}

/** Redact parsed payload VALUES so JSON structure is never corrupted. */
function redactPayloadJson(payload: unknown, level: CapsuleRedactionLevel): string {
  try {
    return JSON.stringify(redactValue(payload, level));
  } catch {
    return redactTextForCapsule(JSON.stringify(payload), level);
  }
}

function sanitizeEntry(segment: string): string {
  return segment.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 80);
}

function extensionForMime(mime: string): string {
  const table: Record<string, string> = {
    "text/plain": "txt",
    "text/markdown": "md",
    "text/csv": "csv",
    "application/json": "json",
    "text/html": "html",
    "application/pdf": "pdf",
    "image/png": "png",
  };
  return table[mime] ?? "bin";
}

export type { RunEventEnvelope, RedactionLevel };
