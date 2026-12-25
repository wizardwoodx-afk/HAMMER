/**
 * @cowork/engine — skillforge: portable, signed skill bundles.
 *
 * A bundle is manifest + body + tests + optional graph with a SHA-256 checksum
 * over its canonical payload and an HMAC signature keyed to the installing
 * instance. Verification happens before any import planning, and imports are
 * planned as drafts only — nothing here touches storage or the filesystem.
 */

import type {
  BodySection,
  EmbeddedTest,
  ImportConflictPolicy,
  ImportPlan,
  JsonObject,
  JsonValue,
  SkillBundle,
  SkillManifest,
  VerifyResult,
} from "./types";
import { BUNDLE_FORMAT } from "./types";
import { DEFAULT_SKILLFORGE_CONFIG, type SkillForgeConfig } from "./config";
import { canonicalJson, hmacSha256Hex, sha256Hex } from "./hash";
import { bumpVersion } from "./semver";
import { skillforgeError, SKILLFORGE_ERROR_CODES } from "./errors";

/** Input for building a bundle. */
export interface BundleInput {
  readonly manifest: SkillManifest;
  readonly body: readonly BodySection[];
  readonly tests: readonly EmbeddedTest[];
  readonly graph: JsonObject | null;
  readonly exportedAt: number;
  readonly exportedBy: string;
}

function payloadOf(value: {
  readonly manifest: JsonObject;
  readonly body: readonly JsonObject[];
  readonly tests: readonly JsonObject[];
  readonly graph: JsonObject | null;
}): string {
  return canonicalJson({ manifest: value.manifest, body: value.body, tests: value.tests, graph: value.graph });
}

/** Sign a checksum with the install-scoped key. */
export function bundleSignature(signingKey: Uint8Array, skillId: string, checksum: string): string {
  return hmacSha256Hex(signingKey, `${skillId}\u0000${checksum}`);
}

/** Build a signed bundle from a manifest, body, tests and optional graph. */
export function createBundle(
  input: BundleInput,
  signingKey: Uint8Array,
  config: SkillForgeConfig = DEFAULT_SKILLFORGE_CONFIG,
): SkillBundle {
  const manifest = input.manifest as unknown as JsonObject;
  const body = input.body as unknown as JsonObject[];
  const tests = input.tests as unknown as JsonObject[];
  const payloadText = payloadOf({ manifest, body, tests, graph: input.graph });
  if (payloadText.length > config.maxBundlePayloadChars) {
    throw skillforgeError(SKILLFORGE_ERROR_CODES.limitExceeded, "bundle payload exceeds the configured cap");
  }
  const checksum = sha256Hex(payloadText);
  return {
    format: BUNDLE_FORMAT,
    manifest,
    body,
    tests,
    graph: input.graph,
    exportedAt: input.exportedAt,
    exportedBy: input.exportedBy,
    checksum,
    signature: bundleSignature(signingKey, input.manifest.id, checksum),
  };
}

/** A parsed but unvalidated bundle view. */
interface ParsedBundle {
  readonly format: string;
  readonly manifest: Record<string, JsonValue>;
  readonly body: readonly JsonValue[];
  readonly tests: readonly JsonValue[];
  readonly graph: JsonObject | null;
  readonly checksum: string;
  readonly signature: string;
}

function parseBundle(value: unknown): ParsedBundle | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, JsonValue>;
  const format = record["format"];
  const manifest = record["manifest"];
  const body = record["body"];
  const tests = record["tests"];
  const checksum = record["checksum"];
  const signature = record["signature"];
  if (typeof format !== "string" || typeof checksum !== "string" || typeof signature !== "string") return null;
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return null;
  if (!Array.isArray(body) || !Array.isArray(tests)) return null;
  const graph = record["graph"];
  return {
    format,
    manifest: manifest as Record<string, JsonValue>,
    body: [...body],
    tests: [...tests],
    graph: typeof graph === "object" && graph !== null && !Array.isArray(graph) ? (graph as JsonObject) : null,
    checksum,
    signature,
  };
}

/** Verify a bundle's format, checksum and signature without importing it. */
export function verifyBundle(value: unknown, signingKey: Uint8Array): VerifyResult {
  const parsed = parseBundle(value);
  if (parsed === null) {
    return { ok: false, formatOk: false, checksumOk: false, signatureOk: false, message: "payload is not a skillforge bundle" };
  }
  const formatOk = parsed.format === BUNDLE_FORMAT;
  const expected = sha256Hex(
    canonicalJson({ manifest: parsed.manifest, body: parsed.body, tests: parsed.tests, graph: parsed.graph }),
  );
  const checksumOk = expected === parsed.checksum;
  const skillId = typeof parsed.manifest["id"] === "string" ? parsed.manifest["id"] : "unknown";
  const signatureOk = bundleSignature(signingKey, skillId, parsed.checksum) === parsed.signature;
  const ok = formatOk && checksumOk && signatureOk;
  const message = !formatOk
    ? `unknown bundle format '${parsed.format}'`
    : !checksumOk
      ? "checksum mismatch — payload was modified after signing"
      : !signatureOk
        ? "signature mismatch — bundle was not signed by this installation"
        : "bundle integrity verified";
  return { ok, formatOk, checksumOk, signatureOk, message };
}

/** Inputs to import planning, supplied by the caller from storage. */
export interface ImportContext {
  /** Existing published versions as `name@version` strings. */
  readonly existing: readonly string[];
  /** Names already taken by published skills or drafts. */
  readonly takenNames?: readonly string[];
}

/**
 * Plan an import under a conflict policy. No mutation is performed; the
 * caller applies the returned action through the authoring service.
 */
export function planImport(
  bundle: unknown,
  signingKey: Uint8Array,
  context: ImportContext,
  policy: ImportConflictPolicy = "skip",
): ImportPlan {
  const parsed = parseBundle(bundle);
  if (parsed === null) {
    return { action: "rejected", name: "", version: "", message: "payload is not a skillforge bundle" };
  }
  const integrity = verifyBundle(bundle, signingKey);
  if (!integrity.ok) {
    return { action: "rejected", name: "", version: "", message: integrity.message };
  }
  const name = typeof parsed.manifest["name"] === "string" ? parsed.manifest["name"] : "";
  const version = typeof parsed.manifest["version"] === "string" ? parsed.manifest["version"] : "";
  if (name.length === 0 || version.length === 0) {
    return { action: "rejected", name, version, message: "bundle manifest is missing name/version" };
  }
  const sameVersion = context.existing.includes(`${name}@${version}`);
  if (!sameVersion) {
    return { action: "draft_created", name, version, message: `imported ${name}@${version} as a draft` };
  }
  if (policy === "skip") {
    return { action: "skipped", name, version, message: `${name}@${version} already exists (policy: skip)` };
  }
  if (policy === "overwrite") {
    const bumped = bumpVersion(version, "patch") ?? `${version}.1`;
    return {
      action: "draft_created",
      name,
      version,
      bumpedVersion: bumped,
      message: `${name}@${version} exists — created draft at ${bumped} (policy: overwrite)`,
    };
  }
  const taken = new Set(context.takenNames ?? []);
  let candidate = `${name}-imported`;
  let attempt = 1;
  while (taken.has(candidate) || context.existing.some((entry) => entry.startsWith(`${candidate}@`))) {
    attempt++;
    candidate = `${name}-imported-${String(attempt)}`;
  }
  return {
    action: "renamed",
    name,
    version,
    renamedTo: candidate,
    message: `name collision — imported as ${candidate}@${version} (policy: rename)`,
  };
}
