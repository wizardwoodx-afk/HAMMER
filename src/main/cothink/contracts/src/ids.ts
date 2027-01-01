/**
 * Branded identifier types for Co-THINK.
 *
 * Every externally visible entity (run, plan, action, approval, grant,
 * artifact, invocation, skill, capsule) has a branded string id. Branding
 * prevents accidentally passing one id type where another is expected, which
 * matters because authorization and provenance are bound to exact ids.
 */

export type Brand<T, B extends string> = T & {
  readonly __brand: B;
};

export type RunId = Brand<string, "RunId">;
export type RunEventId = Brand<string, "RunEventId">;
export type StepId = Brand<string, "StepId">;
export type PlanRevisionId = Brand<string, "PlanRevisionId">;
export type ActionId = Brand<string, "ActionId">;
export type ApprovalId = Brand<string, "ApprovalId">;
export type GrantId = Brand<string, "GrantId">;
export type ArtifactId = Brand<string, "ArtifactId">;
export type InvocationId = Brand<string, "InvocationId">;
export type SkillId = Brand<string, "SkillId">;
export type CapsuleId = Brand<string, "CapsuleId">;
export type CapabilityId = Brand<string, "CapabilityId">;
export type UsageRecordId = Brand<string, "UsageRecordId">;
export type ReconciliationId = Brand<string, "ReconciliationId">;
export type PlanVersionRowId = Brand<string, "PlanVersionRowId">;

/** Tool ids are declared by tool authors, not generated; e.g. "fs.read". */
export type ToolId = Brand<string, "ToolId">;

/** Connector ids name an external service account, e.g. "mcp:github-main". */
export type ConnectorId = Brand<string, "ConnectorId">;

/**
 * Canonical resource identifiers used for resource locking and target
 * comparison. Examples:
 *   - "fs:/Users/name/Projects/Notes/plan.md"
 *   - "connector:github-main:issue/42"
 *   - "network:https://example.com/api"
 */
export type CanonicalResourceId = Brand<string, "CanonicalResourceId">;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/u;

/** Runtime check that an untrusted string is usable as an id. */
export function isIdLike(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function brand<B extends string>(value: string, label: B): Brand<string, B> {
  if (!isIdLike(value)) {
    throw new TypeError(`Invalid id for ${label}: ${describeValue(value)}`);
  }
  return value as Brand<string, B>;
}

function describeValue(value: unknown): string {
  if (typeof value === "string") {
    return `len=${value.length} head=${JSON.stringify(value.slice(0, 24))}`;
  }
  return typeof value;
}

export function asRunId(value: string): RunId {
  return brand(value, "RunId");
}
export function asRunEventId(value: string): RunEventId {
  return brand(value, "RunEventId");
}
export function asStepId(value: string): StepId {
  return brand(value, "StepId");
}
export function asPlanRevisionId(value: string): PlanRevisionId {
  return brand(value, "PlanRevisionId");
}
export function asActionId(value: string): ActionId {
  return brand(value, "ActionId");
}
export function asApprovalId(value: string): ApprovalId {
  return brand(value, "ApprovalId");
}
export function asGrantId(value: string): GrantId {
  return brand(value, "GrantId");
}
export function asArtifactId(value: string): ArtifactId {
  return brand(value, "ArtifactId");
}
export function asInvocationId(value: string): InvocationId {
  return brand(value, "InvocationId");
}
export function asSkillId(value: string): SkillId {
  return brand(value, "SkillId");
}
export function asCapsuleId(value: string): CapsuleId {
  return brand(value, "CapsuleId");
}
export function asCapabilityId(value: string): CapabilityId {
  return brand(value, "CapabilityId");
}
export function asUsageRecordId(value: string): UsageRecordId {
  return brand(value, "UsageRecordId");
}
export function asReconciliationId(value: string): ReconciliationId {
  return brand(value, "ReconciliationId");
}
export function asPlanVersionRowId(value: string): PlanVersionRowId {
  return brand(value, "PlanVersionRowId");
}
export function asToolId(value: string): ToolId {
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/u.test(value)) {
    throw new TypeError(
      `ToolId must be lowercase dotted namespace, got: ${JSON.stringify(value)}`,
    );
  }
  return value as ToolId;
}
export function asConnectorId(value: string): ConnectorId {
  if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/u.test(value)) {
    throw new TypeError(`Invalid ConnectorId: ${JSON.stringify(value)}`);
  }
  return value as ConnectorId;
}
export function asCanonicalResourceId(value: string): CanonicalResourceId {
  if (!/^[a-z][a-z0-9-]*:.+$/u.test(value)) {
    throw new TypeError(`Invalid CanonicalResourceId: ${JSON.stringify(value.slice(0, 64))}`);
  }
  return value as CanonicalResourceId;
}

/**
 * RFC 4122 version 4 identifier built from globalThis.crypto, so the
 * contracts package stays dependency-free and usable in renderer code.
 */
export function uuidv4(): string {
  const crypto = globalThis.crypto;
  if (!crypto || typeof crypto.getRandomValues !== "function") {
    throw new Error("globalThis.crypto.getRandomValues unavailable");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  // Per RFC 4122 section 4.4: set version and variant bits.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export function newRunId(): RunId {
  return asRunId(`run-${uuidv4()}`);
}
export function newRunEventId(): RunEventId {
  return asRunEventId(`evt-${uuidv4()}`);
}
export function newPlanRevisionId(): PlanRevisionId {
  return asPlanRevisionId(`prev-${uuidv4()}`);
}
export function newActionId(): ActionId {
  return asActionId(`act-${uuidv4()}`);
}
export function newApprovalId(): ApprovalId {
  return asApprovalId(`apr-${uuidv4()}`);
}
export function newGrantId(): GrantId {
  return asGrantId(`grt-${uuidv4()}`);
}
export function newArtifactId(): ArtifactId {
  return asArtifactId(`art-${uuidv4()}`);
}
export function newInvocationId(): InvocationId {
  return asInvocationId(`inv-${uuidv4()}`);
}
export function newCapsuleId(): CapsuleId {
  return asCapsuleId(`cap-${uuidv4()}`);
}
export function newCapabilityId(): CapabilityId {
  return asCapabilityId(`cap-${uuidv4()}`);
}
export function newUsageRecordId(): UsageRecordId {
  return asUsageRecordId(`usg-${uuidv4()}`);
}
export function newReconciliationId(): ReconciliationId {
  return asReconciliationId(`rec-${uuidv4()}`);
}
export function newPlanVersionRowId(): PlanVersionRowId {
  return asPlanVersionRowId(`pv-${uuidv4()}`);
}

/** Derive a deterministic id from parts (used for idempotency keys). */
export function derivedId(prefix: string, parts: readonly string[]): string {
  for (const part of parts) {
    if (part.includes("\u0000")) {
      throw new TypeError("derivedId parts must not contain NUL");
    }
  }
  return `${prefix}:${parts.join("\u001f")}`;
}
