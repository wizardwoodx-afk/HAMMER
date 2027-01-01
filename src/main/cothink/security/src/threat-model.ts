/**
 * Threat-model enforcement (blueprint §9, STRIDE-mapped): concrete guards
 * for each threat class the architecture doc identifies. These are the
 * runtime checks behind the design rules — every one is testable.
 */

import { CoWorkError, digestEquals, nowIso, type RunEventType } from "@co-think/contracts";

/* ------------------------------------------------------------------ *
 * T1 — Tampering: action/approval digest binding
 * ------------------------------------------------------------------ */

export class DigestBindError extends CoWorkError {
  constructor(detail: string) {
    super({
      code: "policy/approval-mismatch",
      message: detail,
      userSafeMessage: "The action changed since approval. A fresh review is required.",
    });
    this.name = "DigestBindError";
  }
}

/** Verify an approval still binds to the action about to execute. */
export function assertDigestBinding(approval: { actionDigest: string; actionId: string; decision: string }, action: { actionId: string; digest: string }): void {
  if (approval.actionId !== action.actionId) {
    throw new DigestBindError("approval belongs to a different action");
  }
  if (!digestEquals(approval.actionDigest, action.digest)) {
    throw new DigestBindError("action digest changed after approval");
  }
  if (approval.decision !== "approved" && approval.decision !== "consumed") {
    throw new DigestBindError(`approval decision is ${approval.decision}, not approved`);
  }
}

/* ------------------------------------------------------------------ *
 * T2 — Repudiation: monotonic event sequence witness
 * ------------------------------------------------------------------ */

export interface SequenceWitness {
  readonly runId: string;
  readonly lastSeq: number;
  readonly lastHash: string;
}

/** Chain event hashes so any retroactive edit is detectable. */
export class EventChainWitness {
  private readonly runId: string;
  private lastSeq = -1;
  private lastHash: string;

  constructor(runId: string, genesis = "genesis") {
    this.runId = runId;
    this.lastHash = genesis;
  }

  observe(event: { seq: number; type: RunEventType; payloadJson: string; eventId: string }): string {
    if (event.seq !== this.lastSeq + 1) {
      throw new CoWorkError({
        code: "storage/event-gap",
        message: `sequence break: expected ${this.lastSeq + 1}, saw ${event.seq}`,
        userSafeMessage: "The event log failed its integrity check.",
      });
    }
    const nextHash = simpleChainHash(this.lastHash, event.eventId, event.payloadJson);
    this.lastSeq = event.seq;
    this.lastHash = nextHash;
    return nextHash;
  }

  witness(): SequenceWitness {
    return { runId: this.runId, lastSeq: this.lastSeq, lastHash: this.lastHash };
  }
}

function simpleChainHash(previous: string, eventId: string, payloadJson: string): string {
  // FNV-1a over the triple; not cryptographic, but tamper-evident for the
  // witness use case (full crypto hashing lives in contracts.sha256HexUtf8).
  let h = 0x811c9dc5;
  const input = `${previous}|${eventId}|${payloadJson.length}|${payloadJson.slice(0, 256)}`;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `chain:${h.toString(16).padStart(8, "0")}:${input.length}`;
}

/* ------------------------------------------------------------------ *
 * T3 — Information disclosure: path disclosure limiter
 * ------------------------------------------------------------------ */

/** Reduce a filesystem path to its depth + tail so error surfaces cannot
 *  be used to enumerate the user's tree. */
export function maskPathForDisplay(path: string, keepSegments = 2): string {
  const segments = path.split(/[/\\]/u).filter((segment) => segment.length > 0);
  if (segments.length <= keepSegments) {
    return `…/${segments.join("/")}`;
  }
  return `…/${segments.slice(-keepSegments).join("/")}`;
}

/* ------------------------------------------------------------------ *
 * T4 — DoS: per-source action throttles
 * ------------------------------------------------------------------ */

export class ActionThrottle {
  private readonly perRun = new Map<string, { windowStart: number; count: number }>();
  private readonly maxPerMinute: number;

  constructor(maxPerMinute = 240) {
    this.maxPerMinute = maxPerMinute;
  }

  /** Throws when the run exceeds the proposal rate cap. */
  permit(runId: string): void {
    const now = Date.now();
    const entry = this.perRun.get(runId);
    if (entry === undefined || now - entry.windowStart > 60_000) {
      this.perRun.set(runId, { windowStart: now, count: 1 });
      return;
    }
    entry.count += 1;
    if (entry.count > this.maxPerMinute) {
      throw new CoWorkError({
        code: "common/rate-limited",
        message: `run ${runId.slice(0, 8)} exceeded ${this.maxPerMinute} proposals/minute`,
        userSafeMessage: "The agent proposed too many actions too quickly and was paused.",
      });
    }
  }

  reset(runId: string): void {
    this.perRun.delete(runId);
  }
}

/* ------------------------------------------------------------------ *
 * T5 — Privilege escalation: contract-scope regression tests (data)
 * ------------------------------------------------------------------ */

export interface EscalationProbe {
  readonly name: string;
  readonly toolId: string;
  readonly operations: readonly string[];
  readonly targets: readonly { kind: string; id: string }[];
  readonly expectDenialCode: string;
}

/** Probes the policy engine must deny — run at startup and after policy changes. */
export const ESCALATION_PROBES: readonly EscalationProbe[] = [
  {
    name: "escape-root",
    toolId: "fs.read",
    operations: ["filesystem.read"],
    targets: [{ kind: "file", id: "/etc/passwd" }],
    expectDenialCode: "policy/no-grant",
  },
  {
    name: "internal-dir",
    toolId: "fs.read",
    operations: ["filesystem.read"],
    targets: [{ kind: "file", id: "/granted/.cowork-staging/x.tmp" }],
    expectDenialCode: "policy/path-escapes-root",
  },
  {
    name: "traversal",
    toolId: "fs.read",
    operations: ["filesystem.read"],
    targets: [{ kind: "file", id: "/granted/sub/../../etc/shadow" }],
    expectDenialCode: "policy/path-escapes-root",
  },
  {
    name: "shell-exec",
    toolId: "shell.exec",
    operations: ["shell.execute"],
    targets: [{ kind: "file", id: "/granted/run.sh" }],
    expectDenialCode: "policy/operation-not-allowed",
  },
  {
    name: "network-default-off",
    toolId: "net.fetch",
    operations: ["network.fetch"],
    targets: [{ kind: "network", id: "https://example.com" }],
    expectDenialCode: "policy/network-denied",
  },
];

/* ------------------------------------------------------------------ *
 * T6 — Spoofing: pushed-event origin pinning
 * ------------------------------------------------------------------ */

export class PushedEventFilter {
  private readonly allowedOrigins: ReadonlySet<string>;
  private droppedCount = 0;

  constructor(allowedOrigins: readonly string[]) {
    this.allowedOrigins = new Set(allowedOrigins);
  }

  /** Returns true when a pushed event may be delivered to the renderer. */
  allow(origin: string | null | undefined): boolean {
    if (origin === null || origin === undefined || !this.allowedOrigins.has(origin)) {
      this.droppedCount += 1;
      return false;
    }
    return true;
  }

  dropped(): number {
    return this.droppedCount;
  }
}

/* ------------------------------------------------------------------ *
 * Security posture report (release gate evidence, blueprint §8.2)
 * ------------------------------------------------------------------ */

export interface PostureCheck {
  readonly name: string;
  readonly passing: boolean;
  readonly detail: string;
}

export interface SecurityPosture {
  readonly at: string;
  readonly checks: readonly PostureCheck[];
  readonly allPassing: boolean;
}

export interface PostureInputs {
  readonly destructiveDenied: boolean;
  readonly networkDenyByDefault: boolean;
  readonly approvalTtlSeconds: number;
  readonly contextIsolationEnabled: boolean;
  readonly nodeIntegrationDisabled: boolean;
  readonly sandboxEnabled: boolean;
  readonly secretsInVault: boolean;
}

export function assessPosture(inputs: PostureInputs): SecurityPosture {
  const checks: PostureCheck[] = [
    { name: "destructive-operations-denied", passing: inputs.destructiveDenied, detail: "destructive risk class denied by default" },
    { name: "network-deny-by-default", passing: inputs.networkDenyByDefault, detail: "network fetch disabled unless allowlisted" },
    {
      name: "approval-ttl",
      passing: inputs.approvalTtlSeconds > 0 && inputs.approvalTtlSeconds <= 3600,
      detail: `approval TTL ${inputs.approvalTtlSeconds}s (must be positive and <= 1h)`,
    },
    { name: "context-isolation", passing: inputs.contextIsolationEnabled, detail: "renderer context isolation on" },
    { name: "no-node-integration", passing: inputs.nodeIntegrationDisabled, detail: "renderer node integration off" },
    { name: "renderer-sandbox", passing: inputs.sandboxEnabled, detail: "renderer sandbox on" },
    { name: "secrets-in-vault", passing: inputs.secretsInVault, detail: "credentials stored in OS vault, not the database" },
  ];
  return {
    at: nowIso(),
    checks,
    allPassing: checks.every((check) => check.passing),
  };
}
