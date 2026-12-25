/**
 * Workspace grants and capability issuance.
 *
 * A grant is the user's standing permission for a folder. A capability is a
 * per-run, per-action narrow lease derived from a grant. Model output never
 * creates or widens either.
 */

import {
  CoWorkError,
  asGrantId,
  asCapabilityId,
  newGrantId,
  newCapabilityId,
  nowIso,
  type WorkspaceGrant,
  type GrantOperation,
  type Capability,
  type IsoTimestamp,
  type GrantOperations,
} from "@co-think/contracts";
import { canonicalizeAbsolute, defaultPathFs, detectPlatform, isWithinRoot, RootGuard, isInternalPath } from "./path-policy.js";
import type { PathFs } from "./path-policy.js";

export class GrantError extends CoWorkError {
  constructor(code: "policy/no-grant" | "policy/grant-revoked" | "common/invalid-input", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "GrantError";
  }
}

export interface GrantStore {
  list(): readonly WorkspaceGrant[];
  get(grantId: string): WorkspaceGrant | null;
  add(input: AddGrantInput): WorkspaceGrant;
  revoke(grantId: string, revokedAt: IsoTimestamp): WorkspaceGrant;
  findByRoot(canonicalRoot: string): WorkspaceGrant | null;
  active(): readonly WorkspaceGrant[];
}

export interface AddGrantInput {
  readonly path: string;
  readonly label?: string;
  readonly operations?: readonly GrantOperation[];
  readonly note?: string | null;
  readonly source?: "user-picker" | "capsule-import";
}

const DEFAULT_OPERATIONS: readonly GrantOperation[] = ["read", "list", "search", "create", "edit", "move"];

export class MemoryGrantStore implements GrantStore {
  private readonly grants = new Map<string, WorkspaceGrant>();

  list(): readonly WorkspaceGrant[] {
    return [...this.grants.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(grantId: string): WorkspaceGrant | null {
    return this.grants.get(grantId) ?? null;
  }

  add(input: AddGrantInput): WorkspaceGrant {
    if (RootGuard.isInternalPath(input.path)) {
      throw new GrantError(
        "common/invalid-input",
        "internal directory cannot be granted",
        "Application internal folders cannot be shared.",
      );
    }
    let canonical: string;
    try {
      canonical = canonicalizeAbsolute(input.path, detectPlatform());
    } catch (error) {
      throw new GrantError(
        "common/invalid-input",
        `grant path invalid: ${(error as Error).message}`,
        "That folder path is not usable.",
      );
    }
    if (!defaultPathFs.existsSync(canonical)) {
      throw new GrantError(
        "common/invalid-input",
        "grant path does not exist",
        "That folder does not exist.",
      );
    }
    const real = canonicalizeAbsolute(defaultPathFs.realpathSync(canonical), detectPlatform());
    const existing = this.findByRoot(real);
    if (existing !== null && existing.revokedAt === null) {
      throw new GrantError(
        "common/invalid-input",
        "grant already exists for root",
        "That folder is already granted.",
      );
    }
    const grant: WorkspaceGrant = {
      id: newGrantId(),
      canonicalRoot: real,
      label: input.label ?? deriveLabel(real),
      operations: [...(input.operations ?? DEFAULT_OPERATIONS)],
      createdAt: nowIso(),
      revokedAt: null,
      source: input.source ?? "user-picker",
      note: input.note ?? null,
    };
    this.grants.set(grant.id, grant);
    return grant;
  }

  revoke(grantId: string, revokedAt: IsoTimestamp): WorkspaceGrant {
    const grant = this.grants.get(grantId);
    if (grant === undefined) {
      throw new GrantError("policy/no-grant", `unknown grant ${describeId(grantId)}`, "That permission entry no longer exists.");
    }
    if (grant.revokedAt !== null) {
      return grant;
    }
    const revoked: WorkspaceGrant = { ...grant, revokedAt, operations: [...grant.operations] };
    this.grants.set(grantId, revoked);
    return revoked;
  }

  findByRoot(canonicalRoot: string): WorkspaceGrant | null {
    for (const grant of this.grants.values()) {
      if (grant.canonicalRoot === canonicalRoot) {
        return grant;
      }
    }
    return null;
  }

  active(): readonly WorkspaceGrant[] {
    return this.list().filter((grant) => grant.revokedAt === null);
  }

  /** Seed helper for tests and first-run fixtures. */
  seed(grant: WorkspaceGrant): void {
    this.grants.set(grant.id, grant);
  }
}

function describeId(id: string): string {
  return `id=${id.slice(0, 8)}…`;
}

function deriveLabel(root: string): string {
  const segments = root.split("/").filter((segment) => segment.length > 0);
  const last = segments[segments.length - 1];
  return last ?? root.slice(0, 60);
}

/** Required grant operations per filesystem tool operation class. */
export function requiredGrantOperations(operationClass: string): readonly GrantOperation[] {
  switch (operationClass) {
    case "filesystem.read":
      return ["read"];
    case "filesystem.list":
      return ["list"];
    case "filesystem.search":
      return ["search"];
    case "filesystem.create":
      return ["create"];
    case "filesystem.edit":
      return ["edit"];
    case "filesystem.move":
      return ["move", "edit"];
    case "filesystem.delete":
      return ["delete"];
    default:
      return [];
  }
}

export interface CapabilityLedger {
  issue(capability: Capability): void;
  get(capabilityId: string): Capability | null;
  listForRun(runId: string): readonly Capability[];
  revokeRun(runId: string, at: IsoTimestamp): number;
}

export class MemoryCapabilityLedger implements CapabilityLedger {
  private readonly capabilities = new Map<string, Capability>();

  issue(capability: Capability): void {
    this.capabilities.set(capability.id, capability);
  }

  get(capabilityId: string): Capability | null {
    return this.capabilities.get(capabilityId) ?? null;
  }

  listForRun(runId: string): readonly Capability[] {
    return [...this.capabilities.values()].filter((capability) => capability.runId === runId);
  }

  revokeRun(runId: string, _at: IsoTimestamp): number {
    let removed = 0;
    for (const [id, capability] of this.capabilities) {
      if (capability.runId === runId) {
        this.capabilities.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}

export interface IssueCapabilityInput {
  readonly runId: string;
  readonly grant: WorkspaceGrant;
  readonly operations: readonly GrantOperation[];
  readonly contentHashBinding?: string | null;
  readonly ttlSeconds?: number | null;
}

/** Narrow a grant into a per-run capability. Never wider than the grant. */
export function issueCapability(
  input: IssueCapabilityInput,
  ledger: CapabilityLedger,
  now: IsoTimestamp,
): Capability {
  const grantOps = new Set(input.grant.operations);
  const narrowed = input.operations.filter((operation) => grantOps.has(operation));
  if (narrowed.length === 0) {
    throw new GrantError(
      "policy/no-grant",
      "requested operations not covered by grant",
      "The folder permission does not cover this operation.",
    );
  }
  if (input.grant.revokedAt !== null) {
    throw new GrantError("policy/grant-revoked", "grant revoked", "Permission for that folder was revoked.");
  }
  const capability: Capability = {
    id: asCapabilityId(newCapabilityId()),
    grantId: asGrantId(input.grant.id),
    runId: input.runId,
    canonicalRoot: input.grant.canonicalRoot,
    operations: narrowed as GrantOperations,
    issuedAt: now,
    expiresAt: input.ttlSeconds !== undefined && input.ttlSeconds !== null
      ? addSecondsIso(now, input.ttlSeconds)
      : null,
    contentHashBinding: input.contentHashBinding ?? null,
  };
  ledger.issue(capability);
  return capability;
}

function addSecondsIso(value: IsoTimestamp, seconds: number): IsoTimestamp {
  const next = new Date(Date.parse(value) + Math.trunc(seconds * 1000));
  return next.toISOString() as IsoTimestamp;
}

/** Locate the active grant covering a canonical path (innermost wins). */
export function grantForPath(
  store: GrantStore,
  canonicalPath: string,
  fs: PathFs = defaultPathFs,
): WorkspaceGrant | null {
  let best: WorkspaceGrant | null = null;
  let bestLength = -1;
  for (const grant of store.active()) {
    if (!isWithinRoot(grant.canonicalRoot, canonicalPath, detectPlatform())) {
      continue;
    }
    let realRoot = grant.canonicalRoot;
    try {
      realRoot = canonicalizeAbsolute(fs.realpathSync(grant.canonicalRoot), detectPlatform());
    } catch {
      // keep lexical root if realpath fails; grantForPath is advisory here
    }
    if (!isWithinRoot(realRoot, canonicalPath, detectPlatform())) {
      continue;
    }
    if (isInternalPath(canonicalPath)) {
      continue;
    }
    if (realRoot.length > bestLength) {
      best = grant;
      bestLength = realRoot.length;
    }
  }
  return best;
}

