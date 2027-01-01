/**
 * GateDecisionLog — durable, queryable ledger of every gate decision
 * (regression + approval) produced during evolution (ReHarness
 * arXiv:2610.12668 rejection-reason recording; iron rule #3 audit trail).
 * JSONL-backed, append-only; every entry is linked to the variant and, when
 * present, the approval id — the companion to the in-memory gates surfaced
 * by the reporting module.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256 } from '../../core/utils/crypto.js';
import { StoreError } from '../../core/errors/index.js';
import { GateDecisionSchema, type GateDecision } from '../schemas.js';

export interface DecisionQuery {
  gate?: 'regression' | 'approval';
  variantId?: string;
  passed?: boolean;
  limit?: number;
}

export interface DecisionLogEntry extends GateDecision {
  /** Content hash of the decision (chainable by consumers). */
  entryHash: string;
  loggedAt: number;
}

/** Hash over the decision fields only (stable across load/save). */
function hashDecision(decision: GateDecision): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(decision)) {
    if (v !== undefined) clean[k] = v;
  }
  return sha256(canonicalize(clean));
}

/** Split a loaded entry back into the raw decision fields. */
function splitEntry(entry: DecisionLogEntry): { decision: GateDecision; entryHash: string; loggedAt: number } {
  const { entryHash, loggedAt, ...decision } = entry;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(decision)) {
    if (v !== undefined) clean[k] = v;
  }
  return { decision: clean as unknown as GateDecision, entryHash, loggedAt };
}

export class GateDecisionLog {
  private readonly path: string;
  private entries: DecisionLogEntry[] = [];
  private loaded = false;

  constructor(path: string) {
    this.path = path;
  }

  /** Append one decision (validated against the schema). */
  async record(decision: GateDecision): Promise<DecisionLogEntry> {
    // Load first: appending to an unloaded ledger would duplicate every
    // on-disk entry when load() later replays the file into the same array.
    await this.load();
    const parsed = GateDecisionSchema.parse(decision);
    const entry: DecisionLogEntry = {
      ...parsed,
      entryHash: hashDecision(parsed),
      loggedAt: Date.now(),
    };
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, canonicalize(entry) + '\n', 'utf8');
    this.entries.push(entry);
    return entry;
  }

  /** Load the ledger from disk (idempotent). */
  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch {
      return;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        const parsed = JSON.parse(trimmed) as DecisionLogEntry;
        const { loggedAt: _loggedAt, decision } = splitEntry(parsed);
        if (hashDecision(decision) !== parsed.entryHash) {
          throw new StoreError('gate-decision ledger entry hash mismatch (tampered)', { decidedAt: parsed.decidedAt });
        }
        this.entries.push(parsed);
      } catch (e) {
        if (e instanceof StoreError) throw e;
        break; // torn tail write
      }
    }
  }

  /** Query decisions (newest first). */
  async query(q: DecisionQuery = {}): Promise<DecisionLogEntry[]> {
    await this.load();
    let rows = [...this.entries].reverse();
    if (q.gate) rows = rows.filter((r) => r.gate === q.gate);
    if (q.variantId) rows = rows.filter((r) => r.variantId === q.variantId);
    if (q.passed !== undefined) rows = rows.filter((r) => r.passed === q.passed);
    return rows.slice(0, q.limit ?? 100);
  }

  /** Rejection reasons for one variant (iron-rule audit readout). */
  async rejectionReasons(variantId: string): Promise<string[]> {
    const rows = await this.query({ variantId, passed: false, limit: 1000 });
    return rows.map((r) => `${r.gate}: ${r.reason}`);
  }

  /** Aggregate counts by gate × outcome for dashboards. */
  async summary(): Promise<Record<string, { passed: number; failed: number }>> {
    await this.load();
    const out: Record<string, { passed: number; failed: number }> = {};
    for (const e of this.entries) {
      const bucket = (out[e.gate] ??= { passed: 0, failed: 0 });
      if (e.passed) bucket.passed++;
      else bucket.failed++;
    }
    return out;
  }
}
