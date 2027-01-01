/**
 * Security audit log (blueprint §8.2 release gates: "all writes are
 * auditable"). The audit trail is separate from run events: it records
 * SECURITY-relevant decisions (authorizations, denials, approval binding,
 * path blocks, injection flags) with enough structure to reconstruct who
 * authorized what, when, and why. It is append-only and redacted.
 */

import {
  contentHashOfUtf8,
  nowIso,
  type IsoTimestamp,
} from "@co-think/contracts";
import { redactValue } from "./redaction.js";

export const AUDIT_KINDS = [
  "policy.authorized",
  "policy.denied",
  "policy.approval-requested",
  "policy.approval-granted",
  "policy.approval-rejected",
  "policy.approval-expired",
  "policy.approval-consumed",
  "policy.path-blocked",
  "policy.network-blocked",
  "policy.contract-changed",
  "policy.grant-added",
  "policy.grant-revoked",
  "security.injection-flagged",
  "security.injection-excluded",
  "run.cancelled",
  "run.interrupted",
  "recovery.resolved",
  "capsule.exported",
  "capsule.imported",
  "settings.changed",
  "secrets.changed",
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export function isAuditKind(value: unknown): value is AuditKind {
  return typeof value === "string" && (AUDIT_KINDS as readonly string[]).includes(value);
}

export interface AuditEntry {
  readonly id: string;
  readonly at: IsoTimestamp;
  readonly kind: AuditKind;
  readonly runId: string | null;
  readonly actionId: string | null;
  readonly toolId: string | null;
  readonly decision: "allow" | "allow-with-approval" | "deny" | "info" | null;
  readonly reason: string | null;
  readonly detailDigest: string;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly policyVersion: number;
  readonly severity: "info" | "notice" | "warning" | "critical";
}

export interface AuditQuery {
  readonly kinds?: readonly AuditKind[];
  readonly runId?: string;
  readonly since?: IsoTimestamp;
  readonly until?: IsoTimestamp;
  readonly severityAtLeast?: "info" | "notice" | "warning" | "critical";
  readonly limit: number;
}

export interface AuditStore {
  append(entry: AuditEntry): void;
  query(query: AuditQuery): readonly AuditEntry[];
  count(): number;
  deleteAllForRun(runId: string): number;
}

export class MemoryAuditStore implements AuditStore {
  private readonly entries: AuditEntry[] = [];

  append(entry: AuditEntry): void {
    this.entries.push(entry);
  }

  query(query: AuditQuery): readonly AuditEntry[] {
    const severityOrder: Record<AuditEntry["severity"], number> = {
      info: 0,
      notice: 1,
      warning: 2,
      critical: 3,
    };
    const minSeverity = severityOrder[query.severityAtLeast ?? "info"];
    return this.entries
      .filter((entry) => {
        if (query.kinds !== undefined && query.kinds.length > 0 && !query.kinds.includes(entry.kind)) {
          return false;
        }
        if (query.runId !== undefined && entry.runId !== query.runId) {
          return false;
        }
        if (query.since !== undefined && entry.at < query.since) {
          return false;
        }
        if (query.until !== undefined && entry.at > query.until) {
          return false;
        }
        return severityOrder[entry.severity] >= minSeverity;
      })
      .slice(-query.limit);
  }

  count(): number {
    return this.entries.length;
  }

  deleteAllForRun(runId: string): number {
    const before = this.entries.length;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i]!.runId === runId) {
        this.entries.splice(i, 1);
      }
    }
    return before - this.entries.length;
  }
}

export interface AuditRecordInput {
  readonly kind: AuditKind;
  readonly runId?: string | null;
  readonly actionId?: string | null;
  readonly toolId?: string | null;
  readonly decision?: "allow" | "allow-with-approval" | "deny" | "info" | null;
  readonly reason?: string | null;
  readonly detail?: Record<string, unknown>;
  readonly severity?: AuditEntry["severity"];
}

export class AuditLogger {
  private readonly store: AuditStore;
  private readonly policyVersion: number;
  private readonly redactionLevel: "none" | "minimal" | "standard" | "strict";

  constructor(store: AuditStore, policyVersion: number, redactionLevel: "none" | "minimal" | "standard" | "strict" = "standard") {
    this.store = store;
    this.policyVersion = policyVersion;
    this.redactionLevel = redactionLevel;
  }

  record(input: AuditRecordInput, at: IsoTimestamp = nowIso()): AuditEntry {
    const detail = redactValue(input.detail ?? {}, this.redactionLevel) as Record<string, unknown>;
    const entry: AuditEntry = {
      id: `audit-${crypto.randomUUID()}`,
      at,
      kind: input.kind,
      runId: input.runId ?? null,
      actionId: input.actionId ?? null,
      toolId: input.toolId ?? null,
      decision: input.decision ?? null,
      reason: input.reason === null || input.reason === undefined ? null : input.reason.slice(0, 2000),
      detailDigest: contentHashOfUtf8(JSON.stringify(detail)),
      detail,
      policyVersion: this.policyVersion,
      severity: input.severity ?? defaultSeverity(input.kind),
    };
    this.store.append(entry);
    return entry;
  }

  security(input: {
    kind: AuditKind;
    runId?: string | null;
    reason: string;
    detail?: Record<string, unknown>;
  }): AuditEntry {
    return this.record({
      ...input,
      decision: "info",
      severity: "warning",
      reason: input.reason,
    });
  }

  query(query: AuditQuery): readonly AuditEntry[] {
    return this.store.query(query);
  }
}

function defaultSeverity(kind: AuditKind): AuditEntry["severity"] {
  switch (kind) {
    case "policy.denied":
    case "policy.path-blocked":
    case "policy.network-blocked":
      return "warning";
    case "security.injection-flagged":
    case "security.injection-excluded":
      return "warning";
    case "secrets.changed":
    case "policy.grant-added":
    case "policy.grant-revoked":
    case "settings.changed":
      return "notice";
    case "run.cancelled":
    case "run.interrupted":
    case "recovery.resolved":
    case "capsule.exported":
    case "capsule.imported":
      return "notice";
    default:
      return "info";
  }
}
