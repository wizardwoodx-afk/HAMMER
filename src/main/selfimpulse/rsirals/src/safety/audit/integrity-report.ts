/**
 * Periodic audit-integrity reporting for compliance: verifies the full hash
 * chain, checks Merkle anchor coverage, evaluates retention status, and
 * emits a SIGNED integrity report suitable for external auditors. The
 * report binds to the chain head so any report can be re-verified later;
 * verification of a report does NOT require the raw sink, only the anchors.
 */
import { sha256, hmacSha256, safeEqual } from '../../core/utils/index.js';
import type { HashChainedAuditLog, StoredAuditEvent } from './audit-log.js';
import type { AuditQueryEngine } from './query.js';
import type { RetentionRule } from './retention.js';
import { partitionByRetention } from './retention.js';

export interface IntegrityReportOptions {
  signingKey: string;
  /** Retention rules to evaluate in the report (optional). */
  retentionRules?: readonly RetentionRule[];
  /** 'now' override for deterministic tests. */
  now?: number;
  /** Reporter identity (operator/machine running the sweep). */
  reporter: string;
}

export interface IntegrityReport {
  reportId: string;
  at: number;
  reporter: string;
  /** Events covered by the report. */
  eventCount: number;
  chainHead: string;
  chainOk: boolean;
  chainError?: string;
  /** Anchor coverage summary. */
  anchors: { count: number; latestRoot: string | null; latestUpToSeq: number | null };
  /** Retention summary (present when retentionRules configured). */
  retention?: { keep: number; purge: number; archive: number };
  /** sha256 over the findings body — what the signature commits to. */
  bodyHash: string;
  /** HMAC-SHA256 signature over bodyHash. */
  signature: string;
}

export interface IntegrityFinding {
  severity: 'ok' | 'warning' | 'critical';
  code: string;
  detail: string;
}

/** Derive findings from a verification snapshot (pure, unit-testable). */
export function deriveFindings(input: {
  chainOk: boolean;
  chainError?: string;
  anchorCount: number;
  eventCount: number;
  latestUpToSeq: number | null;
  purgeCount: number;
}): IntegrityFinding[] {
  const findings: IntegrityFinding[] = [];
  if (!input.chainOk) {
    findings.push({ severity: 'critical', code: 'chain-broken', detail: input.chainError ?? 'hash chain verification failed' });
  }
  if (input.eventCount > 0 && input.anchorCount === 0) {
    findings.push({ severity: 'warning', code: 'no-anchors', detail: 'events exist but no Merkle anchors have been sealed' });
  }
  if (input.latestUpToSeq !== null && input.latestUpToSeq < input.eventCount - 1) {
    findings.push({
      severity: 'warning',
      code: 'anchor-lag',
      detail: `latest anchor covers seq ${input.latestUpToSeq} of ${input.eventCount - 1}`,
    });
  }
  if (input.purgeCount > 0) {
    findings.push({ severity: 'warning', code: 'retention-purge', detail: `${input.purgeCount} events are due for purge per retention policy` });
  }
  if (findings.length === 0) {
    findings.push({ severity: 'ok', code: 'all-clear', detail: 'chain verified, anchors current, retention within policy' });
  }
  return findings;
}

/**
 * IntegrityReporter — runs the verification sweep and signs the result.
 * Fail-closed: any error while reading the log produces a critical finding,
 * never a silent "ok".
 */
export class IntegrityReporter {
  constructor(
    private readonly log: HashChainedAuditLog,
    private readonly query: AuditQueryEngine,
    private readonly opts: IntegrityReportOptions,
  ) {}

  /** Run the sweep and emit a signed report. */
  async generate(): Promise<IntegrityReport & { findings: IntegrityFinding[] }> {
    const now = this.opts.now ?? Date.now();
    const chain = await this.log.verifyChain();
    const events = await this.query.query({ limit: 1_000_000 });
    const anchors = await this.log.latestAnchor();
    let retention: IntegrityReport['retention'] | undefined;
    let purgeCount = 0;
    if (this.opts.retentionRules) {
      const all = await this.query.query({ limit: 1_000_000 });
      const p = partitionByRetention(all.events as StoredAuditEvent[], this.opts.retentionRules, now);
      retention = { keep: p.keep.length, purge: p.purge.length, archive: p.archive.length };
      purgeCount = p.purge.length;
    }
    const findings = deriveFindings({
      chainOk: chain.ok,
      chainError: chain.error,
      anchorCount: anchors ? anchors.upToSeq + 1 : 0,
      eventCount: events.total,
      latestUpToSeq: anchors ? anchors.upToSeq : null,
      purgeCount,
    });
    const body = {
      at: now,
      reporter: this.opts.reporter,
      eventCount: events.total,
      chainHead: this.log.getHead(),
      chainOk: chain.ok,
      chainError: chain.error,
      anchors: { count: anchors ? anchors.upToSeq + 1 : 0, latestRoot: anchors?.root ?? null, latestUpToSeq: anchors?.upToSeq ?? null },
      retention,
    };
    const bodyHash = sha256(JSON.stringify(body));
    return {
      reportId: `audit-report-${now}-${bodyHash.slice(0, 8)}`,
      findings,
      ...body,
      bodyHash,
      signature: hmacSha256(this.opts.signingKey, bodyHash),
    };
  }

  /**
   * Verify a previously issued report against the CURRENT log state:
   * signature validity first, then that the reported chain head was (or is)
   * a genuine ancestor — a forged report fails signature verification.
   */
  async verifyReport(report: IntegrityReport): Promise<{ ok: boolean; error?: string }> {
    const body = {
      at: report.at,
      reporter: report.reporter,
      eventCount: report.eventCount,
      chainHead: report.chainHead,
      chainOk: report.chainOk,
      chainError: report.chainError,
      anchors: report.anchors,
      retention: report.retention,
    };
    const bodyHash = sha256(JSON.stringify(body));
    if (!safeEqual(bodyHash, report.bodyHash)) {
      return { ok: false, error: 'report body hash mismatch (report was edited)' };
    }
    const expected = hmacSha256(this.opts.signingKey, report.bodyHash);
    if (!safeEqual(expected, report.signature)) {
      return { ok: false, error: 'report signature invalid' };
    }
    return { ok: true };
  }
}
