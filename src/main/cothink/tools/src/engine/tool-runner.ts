/**
 * Typed tool execution pipeline.
 *
 * Stages run in a fixed order: resolve, validate, gate, (optionally rehearse),
 * execute with an AbortSignal deadline, then journal. Every run ends in a
 * record with redacted arguments, and the journal is bounded. Authorization is
 * supplied by the caller so the runner stays independent of any one gate.
 */

/** A failure returned by this module. */
export interface ToolFailure {
  readonly code: string;
  readonly message: string;
  readonly subsystem: "tools";
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ToolFailure };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err(error: ToolFailure): Result<never> {
  return { ok: false, error };
}

/** Safety classes, ordered from safest to most invasive. */
export const ToolSafetyClass = {
  Local: "local",
  Net: "net",
  Message: "message",
  File: "file",
  System: "system",
} as const;
export type ToolSafetyClassValue = (typeof ToolSafetyClass)[keyof typeof ToolSafetyClass];

export type ToolBlastRadius = "none" | "single" | "shared" | "irreversible";

export type ToolArgs = Readonly<Record<string, unknown>>;

export type FieldValidator = (value: unknown) => string | null;

export interface ToolFieldSpec {
  readonly name: string;
  readonly required: boolean;
  readonly validate: FieldValidator;
  readonly description: string;
}

/** What an executing tool receives from the runner. */
export interface ToolExecutionContext {
  readonly signal: AbortSignal;
  readonly now: () => number;
}

/** A named unit of work the runner can rehearse and execute. */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly safety: ToolSafetyClassValue;
  readonly blastRadius: ToolBlastRadius;
  readonly spoonCost: number;
  readonly readOnly: boolean;
  readonly fields: readonly ToolFieldSpec[];
  dryRun(args: ToolArgs, ctx: ToolExecutionContext): Promise<Result<Readonly<Record<string, unknown>>>>;
  execute(args: ToolArgs, ctx: ToolExecutionContext): Promise<Result<unknown>>;
}

export interface ToolCatalogOptions {
  /** Replace an existing registration with the same name. */
  readonly overwrite?: boolean;
}

/** Lookup with collision protection and a shared argument validator. */
export class ToolCatalog {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition, options: ToolCatalogOptions = {}): Result<void> {
    if (!isValidToolName(tool.name)) {
      return err({ code: "tools/invalid-input", subsystem: "tools", message: `invalid tool name "${tool.name}"` });
    }
    if (!options.overwrite && this.tools.has(tool.name)) {
      return err({ code: "tools/conflict", subsystem: "tools", message: `tool "${tool.name}" is already registered` });
    }
    const names = new Set<string>();
    for (const field of tool.fields) {
      if (names.has(field.name)) {
        return err({ code: "tools/invalid-input", subsystem: "tools", message: `duplicate field "${field.name}" on "${tool.name}"` });
      }
      names.add(field.name);
    }
    this.tools.set(tool.name, tool);
    return ok(undefined);
  }

  get(name: string): ToolDefinition | null {
    return this.tools.get(name) ?? null;
  }

  byNamespace(namespace: string): readonly ToolDefinition[] {
    const prefix = `${namespace}.`;
    return [...this.tools.values()].filter((tool) => tool.name.startsWith(prefix));
  }

  all(): readonly ToolDefinition[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  namespacesList(): readonly string[] {
    return [...new Set([...this.tools.keys()].map((name) => name.split(".")[0] ?? name))].sort();
  }

  get size(): number {
    return this.tools.size;
  }

  /** The subset safe to run unattended under a blast ceiling. */
  autoRunnable(ceiling: ToolBlastRadius): readonly ToolDefinition[] {
    return this.all().filter((tool) => BLAST_ORDER[tool.blastRadius] <= BLAST_ORDER[ceiling]);
  }

  validateArgs(tool: ToolDefinition, args: ToolArgs): Result<void> {
    for (const field of tool.fields) {
      const value = args[field.name];
      const present = value !== undefined && value !== null;
      if (field.required && !present) {
        return err({ code: "tools/invalid-arguments", subsystem: "tools", message: `"${tool.name}" missing "${field.name}"` });
      }
      if (present) {
        const issue = field.validate(value);
        if (issue) {
          return err({ code: "tools/invalid-arguments", subsystem: "tools", message: `"${tool.name}" field "${field.name}": ${issue}` });
        }
      }
    }
    return ok(undefined);
  }
}

/** Small field validators, with no schema-library dependency. */
export const FieldChecks = {
  string(min: number, max: number): FieldValidator {
    return (value) => {
      if (typeof value !== "string") return "expected a string";
      if (value.length < min) return `shorter than ${min} chars`;
      if (value.length > max) return `longer than ${max} chars`;
      return null;
    };
  },
  number(min: number, max: number): FieldValidator {
    return (value) => {
      if (typeof value !== "number" || Number.isNaN(value)) return "expected a finite number";
      if (value < min || value > max) return `outside [${min}, ${max}]`;
      return null;
    };
  },
  boolean: ((value: unknown): string | null => (typeof value === "boolean" ? null : "expected a boolean")) as FieldValidator,
  enumOf(allowed: readonly string[]): FieldValidator {
    return (value) => (typeof value === "string" && allowed.includes(value) ? null : `expected one of: ${allowed.join(", ")}`);
  },
  epochMs: ((value: unknown): string | null =>
    typeof value !== "number" || !Number.isFinite(value) ? "expected epoch ms number" : value < 0 ? "cannot be negative" : null) as FieldValidator,
  stringList(maxItems: number, maxLen: number): FieldValidator {
    return (value) => {
      if (!Array.isArray(value)) return "expected an array of strings";
      if (value.length > maxItems) return `more than ${maxItems} items`;
      return value.every((item) => typeof item === "string" && item.length <= maxLen) ? null : "items must be short strings";
    };
  },
} as const;

export interface AuthorizationVerdict {
  readonly allowed: boolean;
  readonly reason: string;
}

export type Authorize = (tool: ToolDefinition, args: ToolArgs) => AuthorizationVerdict;

export type ToolRunStatus = "unresolved" | "invalid" | "denied" | "dry-run" | "ok" | "failed" | "timeout";

export type ToolRunStage = "resolve" | "validate" | "gate" | "dry-run" | "execute";

export interface ToolRunRecord {
  readonly id: string;
  readonly tool: string;
  readonly status: ToolRunStatus;
  readonly stage: ToolRunStage;
  readonly at: number;
  readonly durationMs: number;
  readonly reason: string;
  readonly argsRedacted: Readonly<Record<string, unknown>>;
  readonly value?: unknown;
  readonly gated: boolean;
}

export interface ToolRunnerOptions {
  /** Execution deadline in milliseconds. */
  readonly timeoutMs?: number;
  /** Highest blast radius the runner may run without escalation. */
  readonly blastCeiling?: ToolBlastRadius;
  /** Maximum journal entries retained. */
  readonly journalLimit?: number;
  /** Injected clock for deterministic timestamps. */
  readonly now?: () => number;
}

export interface ToolRunRequest {
  readonly tool: string;
  readonly args: ToolArgs;
  /** Rehearse only, with no side effects. */
  readonly dryRun?: boolean;
  /** Called after validation for tools that need a gate. */
  readonly authorize?: Authorize;
  /** Monotonic id source. */
  readonly idFor?: (tool: string) => string;
  /** Cancellation signal supplied by the caller. */
  readonly signal?: AbortSignal;
}

const BLAST_ORDER: Record<ToolBlastRadius, number> = {
  none: 0,
  single: 1,
  shared: 2,
  irreversible: 3,
};

class ToolTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolTimeoutError";
  }
}

/** The permission-integrated execution pipeline. Never throws. */
export class ToolRunner {
  private readonly catalog: ToolCatalog;
  private readonly timeoutMs: number;
  private readonly blastCeiling: number;
  private readonly journalLimit: number;
  private readonly clock: () => number;
  private readonly journal: ToolRunRecord[] = [];
  private seq = 0;

  constructor(catalog: ToolCatalog, options: ToolRunnerOptions = {}) {
    this.catalog = catalog;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.blastCeiling = BLAST_ORDER[options.blastCeiling ?? "single"];
    this.journalLimit = options.journalLimit ?? 2_000;
    this.clock = options.now ?? (() => Date.now());
  }

  async run(request: ToolRunRequest): Promise<Result<ToolRunRecord>> {
    const startedAt = this.clock();
    this.seq++;
    const id = request.idFor ? request.idFor(request.tool) : `tool-${this.seq}`;
    let gated = false;
    const record = (
      status: ToolRunStatus,
      stage: ToolRunStage,
      reason: string,
      extra?: { readonly value?: unknown; readonly gated?: boolean },
    ): ToolRunRecord => {
      const entry: ToolRunRecord = {
        id,
        tool: request.tool,
        status,
        stage,
        at: startedAt,
        durationMs: this.clock() - startedAt,
        reason,
        argsRedacted: redactArgs(request.args),
        ...(extra?.value !== undefined ? { value: extra.value } : {}),
        gated: extra?.gated ?? gated,
      };
      this.push(entry);
      return entry;
    };

    const tool = this.catalog.get(request.tool);
    if (!tool) {
      record("unresolved", "resolve", `no tool named "${request.tool}"`);
      return err({ code: "tool/unknown", subsystem: "tools", message: `no tool named "${request.tool}"` });
    }

    const validated = this.catalog.validateArgs(tool, request.args);
    if (!validated.ok) {
      record("invalid", "validate", validated.error.message);
      return err(validated.error);
    }

    if (request.dryRun) {
      const dry = await tool.dryRun(request.args, { signal: AbortSignal.timeout(this.timeoutMs), now: this.clock });
      if (!dry.ok) {
        record("failed", "dry-run", dry.error.message);
        return err(dry.error);
      }
      return ok(record("dry-run", "dry-run", "rehearsed without side effects", { value: dry.value }));
    }

    const blast = BLAST_ORDER[tool.blastRadius];
    const needsGate = tool.safety !== ToolSafetyClass.Local || blast > 0;
    if (needsGate) {
      if (blast > this.blastCeiling) {
        const reason = `"${request.tool}" blast radius "${tool.blastRadius}" exceeds the ceiling`;
        record("denied", "gate", reason, { gated: true });
        return err({ code: "policy/denied", subsystem: "tools", message: reason });
      }
      if (request.authorize) {
        const verdict = request.authorize(tool, request.args);
        if (!verdict.allowed) {
          record("denied", "gate", `denied by gate: ${verdict.reason}`, { gated: true });
          return err({ code: "policy/denied", subsystem: "tools", message: `denied by gate: ${verdict.reason}` });
        }
        gated = true;
      }
    }

    try {
      const result = await withTimeout(
        (signal) => tool.execute(request.args, { signal, now: this.clock }),
        this.timeoutMs,
        request.signal,
      );
      if (!result.ok) {
        record("failed", "execute", result.error.message);
        return err(result.error);
      }
      return ok(record("ok", "execute", "executed", { value: result.value }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record("timeout", "execute", message);
      return err({ code: "tool/timeout", subsystem: "tools", message });
    }
  }

  /** Last N journal entries, newest last. */
  recent(limit = 50): readonly ToolRunRecord[] {
    return this.journal.slice(-limit);
  }

  /** Bounded copy of the journal. */
  entries(): readonly ToolRunRecord[] {
    return [...this.journal];
  }

  successRate(): number {
    const relevant = this.journal.filter((entry) => entry.status !== "dry-run");
    if (relevant.length === 0) return 1;
    return relevant.filter((entry) => entry.status === "ok").length / relevant.length;
  }

  perTool(): Readonly<Record<string, { runs: number; ok: number; denied: number; failed: number }>> {
    const out: Record<string, { runs: number; ok: number; denied: number; failed: number }> = {};
    for (const entry of this.journal) {
      const bucket = (out[entry.tool] ??= { runs: 0, ok: 0, denied: 0, failed: 0 });
      bucket.runs++;
      if (entry.status === "ok") bucket.ok++;
      if (entry.status === "denied") bucket.denied++;
      if (entry.status === "failed" || entry.status === "timeout") bucket.failed++;
    }
    return out;
  }

  private push(entry: ToolRunRecord): void {
    this.journal.push(entry);
    if (this.journal.length > this.journalLimit) {
      this.journal.splice(0, this.journal.length - this.journalLimit);
    }
  }
}

/** Race an execute call against an AbortSignal deadline. */
async function withTimeout<T>(
  execute: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal,
): Promise<T> {
  const deadline = AbortSignal.timeout(ms);
  const signal = outer ? AbortSignal.any([outer, deadline]) : deadline;
  let onAbort: (() => void) | null = null;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(
        new ToolTimeoutError(
          deadline.aborted ? `tool did not finish in ${ms}ms` : "tool was cancelled",
        ),
      );
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([execute(signal), interrupted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** Strip sensitive values and cap long strings before journaling. */
export function redactArgs(args: ToolArgs): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/pass|secret|token|key|credential/i.test(key)) {
      out[key] = "****";
    } else if (typeof value === "string" && value.length > 280) {
      out[key] = `${value.slice(0, 280)}…`;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function isValidToolName(name: string): boolean {
  return /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(name);
}
