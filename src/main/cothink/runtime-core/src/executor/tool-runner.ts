import { err, ok, ErrorCode, engineError, type Result } from '../../../kernel/src/foundation.js';
import type { ToolRegistry, ToolDefinition, ToolArgs, ToolBlastRadius } from './tool-registry.js';
import { ToolSafetyClass } from './tool-registry.js';

export interface ToolRunnerOptions {
  /** Default execution timeout in ms. */
  readonly timeoutMs?: number;
  /** Blast radius ceiling the runner may auto-execute without escalation. */
  readonly blastCeiling?: ToolBlastRadius;
  /** Maximum journal entries retained. */
  readonly journalLimit?: number;
}

export type ToolRunStatus = 'granted' | 'denied' | 'dry-run' | 'ok' | 'failed' | 'timeout' | 'unresolved';

export interface ToolRunRecord {
  readonly id: string;
  readonly tool: string;
  readonly status: ToolRunStatus;
  readonly at: number;
  readonly durationMs: number;
  readonly reason: string;
  readonly argsRedacted: Readonly<Record<string, unknown>>;
  readonly value?: unknown;
  readonly gated: boolean;
}

export interface ToolRunRequest {
  readonly tool: string;
  readonly args: ToolArgs;
  /** Rehearse only — no side effects, recorded as dry-run. */
  readonly dryRun?: boolean;
  /** Called with the classified action; return false to deny. */
  readonly authorize?: (tool: ToolDefinition, args: ToolArgs) => { readonly allowed: boolean; readonly reason: string };
  /** Monotonic id source (tests/determinism). */
  readonly idFor?: (tool: string) => string;
}

const BLAST_ORDER: Record<ToolBlastRadius, number> = { none: 0, single: 1, shared: 2, irreversible: 3 };

/** The permission-integrated execution pipeline. */
export class ToolRunner {
  private readonly registry: ToolRegistry;
  private readonly timeoutMs: number;
  private readonly blastCeiling: number;
  private readonly journalLimit: number;
  private readonly journal: ToolRunRecord[] = [];
  private seq = 0;

  constructor(registry: ToolRegistry, options: ToolRunnerOptions = {}) {
    this.registry = registry;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.blastCeiling = BLAST_ORDER[options.blastCeiling ?? 'single'];
    this.journalLimit = options.journalLimit ?? 2_000;
  }

  /** Resolve → validate → gate → execute. */
  async run(request: ToolRunRequest): Promise<Result<ToolRunRecord>> {
    const startedAt = Date.now();
    this.seq++;
    const id = request.idFor ? request.idFor(request.tool) : `tool-${this.seq}`;
    const record = (status: ToolRunStatus, reason: string, extra?: { value?: unknown; gated?: boolean }): ToolRunRecord => {
      const entry: ToolRunRecord = {
        id,
        tool: request.tool,
        status,
        at: startedAt,
        durationMs: Date.now() - startedAt,
        reason,
        argsRedacted: redactArgs(request.args),
        ...(extra?.value !== undefined ? { value: extra.value } : {}),
        gated: extra?.gated ?? false,
      };
      this.push(entry);
      return entry;
    };

    const tool = this.registry.get(request.tool);
    if (!tool) {
      return err(engineError('tools', ErrorCode.NotFound, `no tool named "${request.tool}" (see registry.all())`));
    }

    const validated = this.registry.validateArgs(tool, request.args);
    if (!validated.ok) {
      return err(validated.error);
    }

    if (request.dryRun) {
      const dry = await tool.dryRun(request.args);
      if (!dry.ok) {
        return err(dry.error);
      }
      return ok(record('dry-run', 'dry-run rehearsed without side effects', { value: dry.value }));
    }

    const blast = BLAST_ORDER[tool.blastRadius];
    const needsGate = tool.safety !== ToolSafetyClass.Local || blast > 0;
    if (needsGate) {
      if (blast > this.blastCeiling) {
        return err(
          engineError(
            'tools',
            ErrorCode.PermissionDenied,
            `tool "${request.tool}" blast radius "${tool.blastRadius}" exceeds ceiling; escalate to approval flow`,
          ),
        );
      }
      if (request.authorize) {
        const verdict = request.authorize(tool, request.args);
        if (!verdict.allowed) {
          return err(engineError('tools', ErrorCode.PermissionDenied, `denied by gate: ${verdict.reason}`));
        }
        const recordOk = record('granted', verdict.reason || 'authorized', { gated: true });
        this.replaceLast(recordOk);
      }
    }

    try {
      const result = await withTimeout(tool.execute(request.args), this.timeoutMs, request.tool);
      if (!result.ok) {
        return err(result.error);
      }
      return ok(record('ok', 'executed', { value: result.value }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return err(engineError('tools', ErrorCode.Timeout, `tool "${request.tool}" did not finish in ${this.timeoutMs}ms: ${message}`));
    }
  }

  /** Last N journal entries (newest last). */
  recent(limit = 50): readonly ToolRunRecord[] {
    return this.journal.slice(-limit);
  }

  /** Full journal (bounded copy). */
  entries(): readonly ToolRunRecord[] {
    return [...this.journal];
  }

  /** Success rate over the retained journal. */
  successRate(): number {
    const relevant = this.journal.filter((r) => r.status !== 'granted' && r.status !== 'dry-run');
    if (relevant.length === 0) return 1;
    const good = relevant.filter((r) => r.status === 'ok').length;
    return good / relevant.length;
  }

  /** Per-tool aggregate stats for dashboards. */
  perTool(): Readonly<Record<string, { runs: number; ok: number; denied: number; failed: number }>> {
    const out: Record<string, { runs: number; ok: number; denied: number; failed: number }> = {};
    for (const entry of this.journal) {
      const bucket = (out[entry.tool] ??= { runs: 0, ok: 0, denied: 0, failed: 0 });
      bucket.runs++;
      if (entry.status === 'ok') bucket.ok++;
      if (entry.status === 'denied') bucket.denied++;
      if (entry.status === 'failed' || entry.status === 'timeout') bucket.failed++;
    }
    return out;
  }

  private push(entry: ToolRunRecord): void {
    this.journal.push(entry);
    if (this.journal.length > this.journalLimit) {
      this.journal.splice(0, this.journal.length - this.journalLimit);
    }
  }

  private replaceLast(entry: ToolRunRecord): void {
    if (this.journal.length > 0 && this.journal[this.journal.length - 1]!.id === entry.id) {
      this.journal[this.journal.length - 1] = entry;
    }
  }
}

/** Race a promise against a timeout; rejects on timeout. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Strip obviously sensitive arg values before journaling. */
function redactArgs(args: ToolArgs): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/pass|secret|token|key|credential/i.test(key)) {
      out[key] = '****';
    } else if (typeof value === 'string' && value.length > 280) {
      out[key] = `${value.slice(0, 280)}…`;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Runner-level error helper for callers that need to synthesize records. */
export function toolRunnerError(tool: string, message: string): Result<never> {
  return err(engineError('tools', ErrorCode.Internal, `tool "${tool}": ${message}`));
}
