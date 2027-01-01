/**
 * Tool registry and the execution envelope.
 *
 * The registry is the only place tools are looked up by id; the execution
 * envelope is the only path from an authorized action to tool code. It
 * validates inputs and outputs with schemas, enforces timeouts and output
 * caps, maps errors to stable codes, and records provenance. No tool can
 * bypass it, and no tool chooses its own authorization.
 */

import {
  CoWorkError,
  asToolId,
  contentHashOfUtf8,
  toCoWorkError,
  type Capability,
  type GrantOperation,
  type ToolCatalogEntry,
  type ToolDescription,
  type ToolExecutionContext,
  type ToolErrorCode,
  type ToolExecutionLimits,
  type ToolProvenance,
  type ToolResult,
  type ToolResultEnvelope,
  type AgentTool,
  DEFAULT_TOOL_LIMITS,
} from "@co-think/contracts";

export type ToolSource = "builtin" | "mcp" | "skill";

/**
 * Type-erased tool handle for registry storage. Method bivariance keeps
 * concrete tools assignable without unsafe casts.
 */
export type RegisteredToolEntry = {
  readonly tool: AgentTool<unknown, unknown>;
  readonly enabled: boolean;
  readonly source: ToolSource;
};

export class ToolRegistry {
  private readonly entries = new Map<string, RegisteredToolEntry>();

  register(tool: AgentTool<unknown, unknown>, options: { enabled?: boolean; source?: ToolSource } = {}): void {
    if (this.entries.has(tool.id)) {
      throw new CoWorkError({
        code: "tool/unknown",
        message: `tool id already registered: ${tool.id}`,
        userSafeMessage: "A tool with this identifier is already registered.",
      });
    }
    this.entries.set(tool.id, { tool, enabled: options.enabled ?? true, source: options.source ?? "builtin" });
  }

  unregister(toolId: string): boolean {
    return this.entries.delete(toolId);
  }

  get(toolId: string): AgentTool<unknown, unknown> | null {
    return this.entries.get(toolId)?.tool ?? null;
  }

  entry(toolId: string): RegisteredToolEntry | null {
    return this.entries.get(toolId) ?? null;
  }

  has(toolId: string): boolean {
    return this.entries.has(toolId);
  }

  allEnabled(): readonly AgentTool<unknown, unknown>[] {
    return [...this.entries.values()].filter((entry) => entry.enabled).map((entry) => entry.tool);
  }

  /** Catalog restricted to the tool ids a plan step is allowed to use. */
  describe(allowedToolIds: readonly string[]): readonly ToolCatalogEntry[] {
    const out: ToolCatalogEntry[] = [];
    for (const id of allowedToolIds) {
      const entry = this.entries.get(id);
      if (entry === undefined || !entry.enabled) {
        continue;
      }
      const description = entry.tool.describe();
      out.push({
        id: description.id,
        title: description.title,
        purpose: description.purpose,
        risk: description.risk,
        inputShape: description.inputShape,
        supportsDryRun: description.supportsDryRun,
      });
    }
    return out;
  }

  describeAll(): readonly ToolDescription[] {
    return this.allEnabled().map((tool) => tool.describe());
  }

  size(): number {
    return this.entries.size;
  }

  ids(): readonly string[] {
    return [...this.entries.keys()].sort();
  }
}

export class ToolArgumentError extends CoWorkError {
  constructor(issues: string[]) {
    super({
      code: "tool/invalid-arguments",
      message: `tool arguments failed schema validation: ${issues.join("; ")}`,
      userSafeMessage: "The proposed tool call has invalid arguments.",
      details: { issues },
    });
    this.name = "ToolArgumentError";
  }
}

export interface ToolRunOutcome {
  readonly envelope: ToolResultEnvelope;
  readonly rawOutput: unknown;
  readonly provenance: ToolProvenance | null;
  readonly truncated: boolean;
}

/**
 * Validate arguments against the tool schema before execution. This is the
 * entry the coordinator uses after policy authorization.
 */
export function parseToolArguments<I>(tool: AgentTool<I, unknown>, args: unknown): I {
  const result = tool.inputSchema.safeParse(args);
  if (!result.success) {
    throw new ToolArgumentError(result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  }
  return result.data;
}

function mapErrorCode(error: CoWorkError): ToolErrorCode {
  switch (error.code) {
    case "tool/invalid-arguments":
      return "tool/invalid-arguments";
    case "tool/timeout":
    case "common/timeout":
      return "tool/timeout";
    case "common/cancelled":
      return "tool/cancelled";
    case "tool/target-changed":
      return "tool/target-changed";
    case "tool/target-missing":
    case "common/not-found":
      return "tool/target-missing";
    case "tool/output-limit-exceeded":
      return "tool/output-limit-exceeded";
    case "tool/reconciliation-needed":
      return "tool/reconciliation-needed";
    case "tool/mcp-transport-failed":
      return "tool/mcp-transport-failed";
    case "policy/no-grant":
      return "policy/no-grant";
    case "policy/path-escapes-root":
      return "policy/path-escapes-root";
    case "policy/network-denied":
      return "policy/network-denied";
    case "policy/ssrf-blocked":
      return "policy/ssrf-blocked";
    default:
      return "tool/execution-failed";
  }
}

function timeoutError(toolId: string, timeoutMs: number): CoWorkError {
  return new CoWorkError({
    code: "tool/timeout",
    message: `tool ${toolId} exceeded ${timeoutMs}ms`,
    userSafeMessage: "A tool call timed out and was stopped.",
  });
}

export async function executeToolCall(
  registry: ToolRegistry,
  toolId: string,
  rawArgs: unknown,
  ctx: ToolExecutionContext,
): Promise<ToolRunOutcome> {
  const entry = registry.entry(toolId);
  if (entry === null) {
    throw new CoWorkError({
      code: "tool/unknown",
      message: `unknown tool id ${toolId}`,
      userSafeMessage: "That tool is not available.",
    });
  }
  if (!entry.enabled) {
    throw new CoWorkError({
      code: "tool/unknown",
      message: `tool ${toolId} is disabled`,
      userSafeMessage: "That tool is currently disabled.",
    });
  }
  const tool = entry.tool;
  const args = parseToolArguments(tool, rawArgs);
  const limits: ToolExecutionLimits = ctx.limits ?? DEFAULT_TOOL_LIMITS;

  const timeoutSignal = AbortSignal.timeout(limits.timeoutMs);
  const composite = AbortSignal.any([ctx.signal, timeoutSignal]);
  const effectiveCtx: ToolExecutionContext = { ...ctx, signal: composite, limits };

  let result: ToolResult<unknown>;
  try {
    result = await Promise.race([
      tool.execute(args as never, effectiveCtx) as Promise<ToolResult<unknown>>,
      new Promise<never>((_, reject) => {
        timeoutSignal.addEventListener("abort", () => {
          if (!ctx.signal.aborted) {
            reject(timeoutError(toolId, limits.timeoutMs));
          }
        });
      }),
    ]);
  } catch (thrown) {
    const error = toCoWorkError(thrown, "tool/execution-failed");
    if (error.code === "common/cancelled" || ctx.signal.aborted) {
      return {
        envelope: {
          status: "error",
          output: null,
          errorCode: "tool/cancelled",
          userSafeMessage: "The operation was cancelled.",
          provenance: null,
          truncated: false,
          bytes: 0,
        },
        rawOutput: null,
        provenance: null,
        truncated: false,
      };
    }
    return {
      envelope: {
        status: "error",
        output: null,
        errorCode: mapErrorCode(error),
        userSafeMessage: error.userSafeMessage,
        provenance: null,
        truncated: false,
        bytes: 0,
      },
      rawOutput: null,
      provenance: null,
      truncated: false,
    };
  }

  if (result.status === "error") {
    return {
      envelope: {
        status: "error",
        output: null,
        errorCode: result.errorCode,
        userSafeMessage: result.userSafeMessage,
        provenance: null,
        truncated: false,
        bytes: 0,
      },
      rawOutput: null,
      provenance: null,
      truncated: false,
    };
  }

  // Validate output against the tool's declared schema: fake-success outputs
  // that do not satisfy the contract must fail here, not in verification.
  const outputCheck = tool.outputSchema.safeParse(result.output);
  if (!outputCheck.success) {
    return {
      envelope: {
        status: "error",
        output: null,
        errorCode: "tool/invalid-result",
        userSafeMessage: "The tool returned a result that does not match its declared output shape.",
        provenance: null,
        truncated: false,
        bytes: 0,
      },
      rawOutput: null,
      provenance: null,
      truncated: false,
    };
  }

  const serialized = JSON.stringify(outputCheck.data);
  const bytes = serialized === undefined ? 0 : serialized.length;
  const truncated = bytes > limits.maxOutputBytes;
  const provenance = result.provenance ?? null;
  return {
    envelope: {
      status: truncated ? "partial" : result.status,
      output: truncated ? truncateOutput(outputCheck.data, limits.maxOutputBytes) : outputCheck.data,
      errorCode: null,
      userSafeMessage: result.status === "partial" && "warning" in result ? String(result.warning).slice(0, 4000) : null,
      provenance,
      truncated,
      bytes,
    },
    rawOutput: outputCheck.data,
    provenance,
    truncated,
  };
}

function truncateOutput(output: unknown, maxBytes: number): unknown {
  const json = JSON.stringify(output) ?? "";
  return {
    truncatedContent: json.slice(0, Math.max(0, maxBytes)),
    note: "output exceeded the byte cap and was truncated",
    originalBytes: json.length,
  };
}

/** Digest of a tool result for observation records. */
export function toolResultDigest(envelope: ToolResultEnvelope): string {
  return contentHashOfUtf8(JSON.stringify(envelope.output ?? null) ?? "null");
}

export function capabilitiesForRoot(capabilities: readonly Capability[], root: string): readonly Capability[] {
  return capabilities.filter((capability) => capability.canonicalRoot === root);
}

export function capabilitiesWithOperation(capabilities: readonly Capability[], operation: GrantOperation): readonly Capability[] {
  return capabilities.filter((capability) => capability.operations.includes(operation));
}

export function describeCapabilities(capabilities: readonly Capability[]): string {
  return capabilities
    .map((capability) => `${capability.operations.join("|")} on ${capability.canonicalRoot}`)
    .join("; ");
}

export { asToolId };
