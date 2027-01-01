/**
 * Structured tool-trace recorder for rollouts: append-only per-trajectory
 * traces of every tool call (MCP-style request/response records) with secret
 * redaction on arguments, per-tool aggregation (call counts, success rates,
 * latency), bounded ring-buffer retention, and JSONL audit export. Consumed by
 * the safety layer's audit log and by trajectory-metrics debugging.
 */
import { createHash } from 'node:crypto';
import type { RolloutToolCall, RolloutTurn } from '../types.js';
import { RolloutError } from '../errors.js';

export interface ToolTraceConfig {
  /** Max records retained per trajectory (oldest evicted — audit still sees JSONL). */
  readonly maxPerTrajectory: number;
  /** Argument substrings redacted before storage (case-insensitive). */
  readonly redactPatterns: readonly string[];
  /** Replacement token for redacted values. */
  readonly redactionToken: string;
  /** Redact any argument value longer than this (defensive over-capture guard). */
  readonly maxPlainArgChars: number;
}

export const DEFAULT_TOOL_TRACE_CONFIG: ToolTraceConfig = {
  maxPerTrajectory: 500,
  redactPatterns: ['password', 'secret', 'token', 'apikey', 'api_key', 'authorization'],
  redactionToken: '[REDACTED]',
  maxPlainArgChars: 4_000,
};

export interface ToolTraceRecord {
  readonly recordId: string;
  readonly trajectoryId: string;
  readonly tool: string;
  readonly callId: string;
  /** Arguments after redaction (parsed object or the raw string on parse failure). */
  readonly arguments: unknown;
  readonly resultContent: string;
  readonly isError: boolean;
  readonly latencyMs: number;
  readonly at: number;
  /** SHA-256 of the redacted arguments (integrity for audit export). */
  readonly argsHash: string;
}

export interface ToolAggregate {
  readonly tool: string;
  readonly calls: number;
  readonly errors: number;
  readonly errorRate: number;
  readonly meanLatencyMs: number;
  readonly p95LatencyMs: number;
}

/** Redacts sensitive/oversized argument values (deep, key-aware). */
export function redactArguments(
  parsed: unknown,
  config: ToolTraceConfig,
): unknown {
  const sensitive = (key: string): boolean => {
    const lower = key.toLowerCase();
    return config.redactPatterns.some((p) => lower.includes(p));
  };
  const walk = (value: unknown, key: string): unknown => {
    if (sensitive(key)) return config.redactionToken;
    if (typeof value === 'string') {
      return value.length > config.maxPlainArgChars ? `[TRUNCATED ${value.length} chars]` : value;
    }
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v, k);
      return out;
    }
    return value;
  };
  return walk(parsed, '');
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

/**
 * Append-only trace store keyed by trajectoryId. Ring-bounded per trajectory;
 * every append also lands in `allRecords` for one-shot JSONL audit export.
 */
export class ToolTraceRecorder {
  private readonly byTrajectory = new Map<string, ToolTraceRecord[]>();
  private readonly allRecords: ToolTraceRecord[] = [];
  private seq = 0;

  constructor(private readonly config: ToolTraceConfig = DEFAULT_TOOL_TRACE_CONFIG) {}

  /**
   * Records one executed tool call. `result` comes from the executor; latency
   * is measured by the caller (the rollout loop wraps executor.execute).
   */
  recordCall(
    trajectoryId: string,
    call: RolloutToolCall,
    result: { content: string; isError: boolean },
    latencyMs: number,
    at = Date.now(),
  ): ToolTraceRecord {
    if (latencyMs < 0) throw new RolloutError('tool latency must be ≥ 0');
    let args: unknown;
    try {
      args = JSON.parse(call.argumentsJson);
    } catch {
      args = call.argumentsJson; // keep raw; validators flag it elsewhere
    }
    const redacted = redactArguments(args, this.config);
    const record: ToolTraceRecord = {
      recordId: `tt-${trajectoryId}-${this.seq}`,
      trajectoryId,
      tool: call.name,
      callId: call.id,
      arguments: redacted,
      resultContent: result.content.slice(0, this.config.maxPlainArgChars),
      isError: result.isError,
      latencyMs,
      at,
      argsHash: sha256(JSON.stringify(redacted)),
    };
    this.seq += 1;
    this.allRecords.push(record);
    const bucket = this.byTrajectory.get(trajectoryId);
    if (bucket === undefined) this.byTrajectory.set(trajectoryId, [record]);
    else {
      bucket.push(record);
      if (bucket.length > this.config.maxPerTrajectory) bucket.shift();
    }
    return record;
  }

  /** Records every assistant-tool-call/result pair found in turns (backfill path). */
  recordFromTurns(trajectoryId: string, turns: readonly RolloutTurn[], at = Date.now()): number {
    let count = 0;
    for (let i = 0; i < turns.length; i += 1) {
      const t = turns[i];
      if (t.role !== 'assistant' || (t.toolCalls?.length ?? 0) === 0) continue;
      const result = turns[i + 1];
      const content = result?.role === 'tool' ? result.content : '(no result turn)';
      const isError = result?.role === 'tool' ? /\berror\b|\bexception\b/i.test(result.content) : true;
      for (const call of t.toolCalls ?? []) {
        this.recordCall(trajectoryId, call, { content, isError }, 0, at);
        count += 1;
      }
    }
    return count;
  }

  /** Trace for one trajectory (bounded by the ring buffer). */
  traceOf(trajectoryId: string): readonly ToolTraceRecord[] {
    return this.byTrajectory.get(trajectoryId) ?? [];
  }

  /** Aggregates per-tool statistics over the given trajectory ids (or all). */
  aggregate(trajectoryIds?: readonly string[]): readonly ToolAggregate[] {
    const records = trajectoryIds === undefined
      ? this.allRecords
      : trajectoryIds.flatMap((id) => this.byTrajectory.get(id) ?? []);
    const byTool = new Map<string, { latencies: number[]; errors: number }>();
    for (const r of records) {
      const bucket = byTool.get(r.tool) ?? { latencies: [], errors: 0 };
      bucket.latencies.push(r.latencyMs);
      if (r.isError) bucket.errors += 1;
      byTool.set(r.tool, bucket);
    }
    return [...byTool.entries()].map(([tool, { latencies, errors }]) => {
      const sorted = [...latencies].sort((a, b) => a - b);
      return {
        tool,
        calls: latencies.length,
        errors,
        errorRate: latencies.length === 0 ? 0 : errors / latencies.length,
        meanLatencyMs: latencies.reduce((a, b) => a + b, 0) / latencies.length,
        p95LatencyMs: percentile(sorted, 95),
      };
    }).sort((a, b) => a.tool.localeCompare(b.tool));
  }

  /** One JSONL line per record (audit-log export). */
  exportJsonl(): string {
    return this.allRecords.map((r) => JSON.stringify(r)).join('\n');
  }

  get size(): number { return this.allRecords.length; }

  /** Drops all state (between training runs). */
  clear(): void {
    this.byTrajectory.clear();
    this.allRecords.length = 0;
    this.seq = 0;
  }
}
