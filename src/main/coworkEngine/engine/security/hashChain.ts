/**
 * Hash-chained, append-only audit ledger.
 *
 * Each append writes exactly one row whose hash binds to its predecessor:
 *
 *   rowHash = sha256(prevHash | eventId | runId | actor | channel |
 *                     tool | argsHash | tier | postcondition | timestamp)
 *
 * The first row links to a genesis hash. Appends run through a per-instance
 * serialization queue so concurrent callers cannot read the same head and fork
 * the chain. Verification recomputes every row hash and every link, reporting
 * the first broken sequence number.
 */

import { GENESIS_HASH, jsonStringifySafe, newEventId, sha256Hex } from './canonical';
import { scanOutbound } from './injectionSanitizer';
import { domainError } from '../shared/wireErrors';
import { attemptSync, err, ok, type Result } from './types';

/** Input to one append. Arguments must already be redacted before this point. */
export interface AuditAppendInput {
  readonly runId?: string | null;
  readonly actorIdentity: string;
  readonly channelOrigin: string;
  readonly toolName: string;
  readonly canonicalArgsHash: string;
  readonly redactedArgsJson: string;
  readonly riskTier: number;
  readonly approvalId?: string | null;
  readonly postconditionPassed: boolean | null;
}

/** One stored row. */
export interface AuditRow {
  readonly seq: number;
  readonly eventId: string;
  readonly runId: string | null;
  readonly actorIdentity: string;
  readonly channelOrigin: string;
  readonly toolName: string;
  readonly canonicalArgsHash: string;
  readonly redactedArgsJson: string;
  readonly riskTier: number;
  readonly approvalId: string | null;
  readonly postconditionPassed: number;
  readonly prevRowHash: string;
  readonly rowHash: string;
  readonly timestampMs: string;
}

export interface AuditAppendResult {
  readonly seq: number;
  readonly eventId: string;
  readonly rowHash: string;
  readonly prevRowHash: string;
}

export interface ChainVerification {
  readonly valid: boolean;
  readonly rowsExamined: number;
  readonly firstBrokenSeq: number | null;
  readonly genesisHash: string;
  readonly headHash: string;
  readonly verifiedAt: string;
}

/** Map a tri-state postcondition to its integer encoding. */
export function postconditionInt(value: boolean | null): number {
  if (value === null) return -1;
  return value ? 1 : 0;
}

/** Recompute a row hash from its bound fields. */
export function computeRowHash(fields: {
  prevRowHash: string;
  eventId: string;
  runId: string;
  actorIdentity: string;
  channelOrigin: string;
  toolName: string;
  canonicalArgsHash: string;
  riskTier: number;
  postconditionPassed: number;
  timestampMs: string;
}): string {
  return sha256Hex(
    `${fields.prevRowHash}|${fields.eventId}|${fields.runId}|${fields.actorIdentity}|` +
      `${fields.channelOrigin}|${fields.toolName}|${fields.canonicalArgsHash}|` +
      `${fields.riskTier}|${fields.postconditionPassed}|${fields.timestampMs}`,
  );
}

function verifyRow(row: AuditRow, expectedPrev: string): boolean {
  if (row.prevRowHash !== expectedPrev) return false;
  const recomputed = computeRowHash({
    prevRowHash: row.prevRowHash,
    eventId: row.eventId,
    runId: row.runId ?? '',
    actorIdentity: row.actorIdentity,
    channelOrigin: row.channelOrigin,
    toolName: row.toolName,
    canonicalArgsHash: row.canonicalArgsHash,
    riskTier: row.riskTier,
    postconditionPassed: row.postconditionPassed,
    timestampMs: row.timestampMs,
  });
  return recomputed === row.rowHash;
}

/**
 * An in-memory hash chain. Instances are independent; the serialization queue
 * is per instance rather than held on a process global.
 */
export class HashChainAudit {
  private readonly rows: AuditRow[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    const next = previous.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Append one row, returning its sequence number and hashes. */
  append(input: AuditAppendInput): Promise<Result<AuditAppendResult>> {
    return this.serialize(async () => {
      try {
        const previous = this.rows[this.rows.length - 1];
        const prevRowHash = previous === undefined ? GENESIS_HASH : previous.rowHash;
        const eventId = newEventId();
        const timestampMs = BigInt(Date.now()).toString();
        const postcondition = postconditionInt(input.postconditionPassed);
        const rowHash = computeRowHash({
          prevRowHash,
          eventId,
          runId: input.runId ?? '',
          actorIdentity: input.actorIdentity,
          channelOrigin: input.channelOrigin,
          toolName: input.toolName,
          canonicalArgsHash: input.canonicalArgsHash,
          riskTier: input.riskTier,
          postconditionPassed: postcondition,
          timestampMs,
        });
        const seq = this.rows.length + 1;
        const row: AuditRow = {
          seq,
          eventId,
          runId: input.runId ?? null,
          actorIdentity: input.actorIdentity,
          channelOrigin: input.channelOrigin,
          toolName: input.toolName,
          canonicalArgsHash: input.canonicalArgsHash,
          redactedArgsJson: input.redactedArgsJson,
          riskTier: input.riskTier,
          approvalId: input.approvalId ?? null,
          postconditionPassed: postcondition,
          prevRowHash,
          rowHash,
          timestampMs,
        };
        this.rows.push(row);
        return ok({ seq, eventId, rowHash, prevRowHash });
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        return err(domainError('INTERNAL', `audit.append failed: ${message}`, { retryable: true }));
      }
    });
  }

  /** Snapshot of all rows, oldest first. */
  list(): AuditRow[] {
    return this.rows.map((row) => ({ ...row }));
  }

  /** Recompute every hash and link; the first broken sequence wins. */
  verify(): Result<ChainVerification> {
    return attemptSync(() => {
      let expectedPrev = GENESIS_HASH;
      let headHash = GENESIS_HASH;
      let firstBrokenSeq: number | null = null;
      for (const row of this.rows) {
        headHash = row.rowHash;
        if (firstBrokenSeq === null && !verifyRow(row, expectedPrev)) {
          firstBrokenSeq = row.seq;
        }
        expectedPrev = row.rowHash;
      }
      return {
        valid: firstBrokenSeq === null,
        rowsExamined: this.rows.length,
        firstBrokenSeq,
        genesisHash: GENESIS_HASH,
        headHash,
        verifiedAt: new Date().toISOString(),
      };
    });
  }

  /** Dump the whole ledger as newline-delimited JSON. */
  exportJsonl(): Result<string> {
    return attemptSync(() =>
      this.rows.map((row) => JSON.stringify(row)).join('\n') + (this.rows.length > 0 ? '\n' : ''),
    );
  }

  /** Replace a row's stored hash to simulate tampering in tests. */
  tamper(seq: number, patch: Partial<AuditRow>): boolean {
    const index = this.rows.findIndex((row) => row.seq === seq);
    if (index < 0) return false;
    this.rows[index] = { ...this.rows[index]!, ...patch, seq };
    return true;
  }
}

/** Serialize arguments and run one more redaction pass before a row is written. */
export function prepareArgsForAudit(args: unknown): string {
  return scanOutbound(jsonStringifySafe(args, '"[unserializable-arguments]"')).redacted;
}
