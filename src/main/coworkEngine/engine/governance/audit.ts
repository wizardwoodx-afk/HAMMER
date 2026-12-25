// Audit utilities — chain verification and SOC-2-style evidence export.
/**
 * Audit services over the event-sourced run log (Spec §3.4: "the
 * event-sourced run log doubles as the audit trail … immutable, hash-chained
 * … exportable as evidence for SOC 2 style audits").
 *
 * Two capabilities:
 *
 * 1. {@link AuditService.verifyRunChain} — recomputes the hash chain over
 *    stored records EXACTLY the way `EventLedger` built it
 *    (`sha256HexOfParts(runId|seq|type|prevHash|payloadDigest)` with
 *    `payloadDigest = sha256(stableStringify(payload)).slice(0, 16)`) and
 *    reports the first break with a human-readable report. Because payloads
 *    are re-serialized through `stableStringify`, verification is
 *    key-order-insensitive — the same records verify on every machine.
 *
 * 2. {@link AuditService.exportEvidenceBundle} — a deterministic JSON bundle
 *    for auditors: run metadata, chain integrity, and every event with its
 *    payload REDACTED through the injected {@link RedactionService} (surface
 *    `"trace"`). Vault contents are NEVER included — an auditor who needs a
 *    specific original follows the placeholder to a controlled reveal.
 */

import type { EventEnvelope } from "../events/schema";
import type { HostCrypto, HostTime } from "../host/types";
import { stableStringify } from "../shared/json";
import type { RunRecord } from "../storage/ports";
import type { RedactionService } from "./redact";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Outcome of a chain verification. */
export interface ChainVerification {
  /** True when every link recomputes exactly. */
  intact: boolean;
  /** Seq of the first broken record (undefined when intact). */
  brokenAt?: number;
  /** Machine reason for the break (undefined when intact). */
  reason?: ChainBreakReason;
  /** Multi-line human report for the Security view / audit response. */
  report: string;
}

/** Why a chain broke. */
export type ChainBreakReason =
  | "empty_chain"
  | "run_id_mismatch"
  | "seq_non_contiguous"
  | "prev_hash_mismatch"
  | "hash_mismatch";

/** One redacted event inside an evidence bundle. */
export interface EvidenceEvent {
  seq: number;
  type: string;
  at: string;
  prevHash: string | null;
  hash: string;
  /** Stable-stringified payload with secrets/PII replaced by vault placeholders. */
  payload: string;
}

/** The deterministic evidence bundle (Spec §3.4: SOC-2-style export). */
export interface EvidenceBundle {
  runId: string;
  integrity: { intact: boolean; brokenAt?: number; reason?: ChainBreakReason };
  /** Safe run metadata for context (goal, status, timestamps — no config secrets). */
  runs: Array<{
    runId: string;
    goal: string;
    status: string;
    createdAt: string;
    endedAt: string | null;
  }>;
  events: EvidenceEvent[];
  /** Wall-clock generation time (ISO) from the injected clock. */
  generatedAt: string;
}

/** Dependencies for the audit service. */
export interface AuditDeps {
  crypto: HostCrypto;
  time: HostTime;
  /** Redaction applied to every event payload before it enters a bundle. */
  redaction: RedactionService;
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/**
 * Audit verification and evidence export.
 *
 * Verification is synchronous and pure (crypto + records in, verdict out);
 * evidence export is async because redaction vaults mappings as it goes.
 */
export class AuditService {
  private readonly crypto: HostCrypto;
  private readonly time: HostTime;
  private readonly redaction: RedactionService;

  constructor(deps: AuditDeps) {
    this.crypto = deps.crypto;
    this.time = deps.time;
    this.redaction = deps.redaction;
  }

  // -- chain verification ------------------------------------------------------

  /**
   * Recompute a run's hash chain over stored records.
   *
   * Checks, in order per record: run id consistency, seq contiguity
   * (records must arrive as seq 1..n with no gaps — the ledger's canonical
   * order), `prevHash` linkage, and the record hash itself. The first
   * failure wins and names the record.
   *
   * @param records - the run's records, in seq order as read from the store
   * @returns the verdict plus a human report
   * @example
   * ```ts
   * const verdict = audit.verifyRunChain(records);
   * if (!verdict.intact) telemetry.alert("chain broken", verdict);
   * ```
   */
  verifyRunChain(records: readonly EventEnvelope[]): ChainVerification {
    if (records.length === 0) {
      return {
        intact: false,
        reason: "empty_chain",
        report: "Chain verification: EMPTY — no records to verify.",
      };
    }
    const runId = records[0]!.runId;
    let prev: string | null = null;
    let expectedSeq = records[0]!.seq;
    const lines: string[] = [`Run ${runId}: verifying ${records.length} records`];

    for (const record of records) {
      if (record.runId !== runId) {
        return this.broken(record, "run_id_mismatch", lines, `record seq ${record.seq} belongs to run ${record.runId}`);
      }
      if (record.seq !== expectedSeq) {
        return this.broken(record, "seq_non_contiguous", lines, `expected seq ${expectedSeq}, found ${record.seq}`);
      }
      if (record.prevHash !== prev) {
        return this.broken(record, "prev_hash_mismatch", lines, `prevHash does not link to record seq ${expectedSeq - 1}`);
      }
      const digest = this.payloadDigest(record.payload);
      const expectedHash = this.crypto.sha256HexOfParts([
        String(record.runId),
        String(record.seq),
        record.type,
        prev ?? "genesis",
        digest,
      ]);
      if (record.hash !== expectedHash) {
        return this.broken(record, "hash_mismatch", lines, `recomputed hash ${expectedHash.slice(0, 12)}… ≠ stored ${record.hash.slice(0, 12)}…`);
      }
      prev = record.hash;
      expectedSeq += 1;
    }

    lines.push(`  chain INTACT — ${records.length} records, seq ${records[0]!.seq}..${records[records.length - 1]!.seq}`);
    lines.push(`  head: ${prev ?? "(none)"}`);
    return { intact: true, report: lines.join("\n") };
  }

  /** Format a broken-chain verdict. */
  private broken(
    record: EventEnvelope,
    reason: ChainBreakReason,
    lines: string[],
    detail: string,
  ): ChainVerification {
    lines.push(`  chain BROKEN at seq ${record.seq} — ${reason}`);
    lines.push(`  ${detail}`);
    return {
      intact: false,
      brokenAt: record.seq,
      reason,
      report: lines.join("\n"),
    };
  }

  /** Payload digest exactly as the ledger computes it. */
  private payloadDigest(payload: unknown): string {
    return this.crypto.sha256Hex(stableStringify(payload)).slice(0, 16);
  }

  // -- evidence export -----------------------------------------------------------

  /**
   * Build a deterministic, redacted evidence bundle for a run.
   *
   * Every event payload is stable-stringified and redacted (surface
   * `"trace"`) before inclusion; vault mappings are created for new
   * placeholders but vault CONTENT is never exported. Serializing the
   * returned bundle with `stableStringify` yields the canonical byte form.
   *
   * @param runId - the run under audit
   * @param records - the run's ledger records in seq order
   * @param runs - run records for context (the run and any children)
   * @returns the evidence bundle
   * @example
   * ```ts
   * const bundle = await audit.exportEvidenceBundle(runId, records, [runRecord]);
   * fs.writeFileSync("evidence.json", stableStringify(bundle));
   * ```
   */
  async exportEvidenceBundle(
    runId: string,
    records: readonly EventEnvelope[],
    runs: readonly RunRecord[],
  ): Promise<EvidenceBundle> {
    const integrity = this.verifyRunChain(records);
    const events: EvidenceEvent[] = [];
    for (const record of records) {
      // Redact the stable serialization so both the JSON structure and the
      // string leaves are covered (secret-bearing strings become
      // placeholders; structure is preserved for auditor tooling).
      const serialized = stableStringify(record.payload);
      const redacted = await this.redaction.redact(serialized, { runId, surface: "trace" });
      events.push({
        seq: record.seq,
        type: record.type,
        at: record.at,
        prevHash: record.prevHash,
        hash: record.hash,
        payload: redacted.text,
      });
    }
    return {
      runId,
      integrity: {
        intact: integrity.intact,
        brokenAt: integrity.brokenAt,
        reason: integrity.reason,
      },
      runs: runs.map((r) => ({
        runId: r.runId,
        goal: r.goal,
        status: r.status,
        createdAt: r.createdAt,
        endedAt: r.endedAt,
      })),
      events,
      generatedAt: this.time.nowIso(),
    };
  }
}
