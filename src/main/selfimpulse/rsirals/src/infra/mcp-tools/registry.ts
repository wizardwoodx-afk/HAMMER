/**
 * Tool registry implementing the core `ToolExecutor` port: descriptor
 * listing, Zod validation, permission enforcement via the safety policy
 * firewall (PolicyCheckInput), audit/trace recording of every call.
 */
import type { ToolDescriptor, ToolCallRequest, ToolCallResult, ToolContentBlock } from '../../core/types/index.js';
import type { ToolExecutor } from '../../core/agent/ports.js';
import type { PolicyFirewall } from '../../core/safety/index.js';
import { z } from 'zod';
import type { Tool, ToolContext, ToolOutput } from './tool.js';
import { zodToJsonSchema } from './tool.js';

/** Who is allowed to call which tools. */
export interface ToolPermissions {
  /** Explicit allowlist; when set, unlisted tools are denied. */
  allow?: ReadonlySet<string>;
  /** Explicit denylist (wins over allow). */
  deny?: ReadonlySet<string>;
  /** Max risk level permitted without HITL (default 'medium'). */
  maxRisk?: Tool['risk'];
}

const RISK_ORDER: Record<Tool['risk'], number> = { low: 0, medium: 1, high: 2, critical: 3 };

/** A traced tool call (audit record). */
export interface ToolTraceRecord {
  callId: string;
  name: string;
  traceId: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  deniedReason?: string;
  durationMs: number;
  at: number;
  textLength: number;
}

export interface ToolRegistryOptions {
  permissions?: ToolPermissions;
  /** Policy firewall evaluated before execution (safety module). */
  firewall?: PolicyFirewall;
  /** Trace sink; every executed/denied call is recorded. */
  onTrace?: (record: ToolTraceRecord) => void | Promise<void>;
}

export class ToolRegistry implements ToolExecutor {
  private readonly tools = new Map<string, Tool>();
  private readonly permissions: ToolPermissions;
  private readonly firewall?: PolicyFirewall;
  private readonly onTrace?: ToolRegistryOptions['onTrace'];
  private traces: ToolTraceRecord[] = [];

  constructor(opts: ToolRegistryOptions = {}) {
    this.permissions = {
      allow: opts.permissions?.allow,
      deny: opts.permissions?.deny,
      maxRisk: opts.permissions?.maxRisk ?? 'critical',
    };
    this.firewall = opts.firewall;
    this.onTrace = opts.onTrace;
  }

  /** Register a tool; re-registering replaces. */
  register(tool: Tool): this {
    this.tools.set(tool.name, tool);
    return this;
  }

  registerAll(tools: Tool[]): this {
    for (const t of tools) this.tools.set(t.name, t);
    return this;
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()].sort();
  }

  descriptors(): readonly ToolDescriptor[] {
    const out: ToolDescriptor[] = [];
    for (const tool of this.tools.values()) {
      out.push({
        name: tool.name,
        description: tool.description,
        inputSchema: zodToJsonSchema(tool.name, tool.description, tool.input).inputSchema,
        risk: tool.risk,
        mutating: tool.mutating,
      });
    }
    return out;
  }

  /** Permission evaluation (allow/deny/risk + policy firewall). */
  private permissionCheck(
    tool: Tool,
    args: Record<string, unknown>,
  ): { allowed: boolean; reason?: string } {
    if (this.permissions.deny?.has(tool.name)) {
      return { allowed: false, reason: `tool '${tool.name}' is denied by allowlist policy` };
    }
    if (this.permissions.allow && !this.permissions.allow.has(tool.name)) {
      return { allowed: false, reason: `tool '${tool.name}' not in allowlist` };
    }
    if (RISK_ORDER[tool.risk] > RISK_ORDER[this.permissions.maxRisk ?? 'critical']) {
      return { allowed: false, reason: `risk '${tool.risk}' exceeds max '${this.permissions.maxRisk}'` };
    }
    if (this.firewall) {
      const results = this.firewall.check({
        kind: 'tool-call',
        name: tool.name,
        params: args,
      });
      const denial = results.find((r) => !r.allowed);
      if (denial) {
        return { allowed: false, reason: `policy rule '${denial.rule}' denied call: ${denial.reason ?? ''}` };
      }
    }
    return { allowed: true };
  }

  private toBlocks(output: ToolOutput): ToolContentBlock[] {
    return [{ type: 'text', text: output.text }];
  }

  private async trace(record: ToolTraceRecord): Promise<void> {
    this.traces.push(record);
    if (this.traces.length > 5000) this.traces.splice(0, this.traces.length - 5000);
    await this.onTrace?.(record);
  }

  async execute(request: ToolCallRequest, signal?: AbortSignal): Promise<ToolCallResult> {
    const started = Date.now();
    const tool = this.tools.get(request.name);
    const finish = (r: Omit<ToolCallResult, 'callId' | 'durationMs'>): ToolCallResult => ({
      callId: request.id,
      durationMs: Date.now() - started,
      ...r,
    });
    if (!tool) {
      const result = finish({
        isError: true,
        content: [{ type: 'text', text: `unknown tool '${request.name}'` }],
        error: { kind: 'validation', message: `unknown tool '${request.name}'` },
      });
      await this.trace({
        callId: request.id, name: request.name, traceId: request.traceId,
        arguments: request.arguments, ok: false, deniedReason: 'unknown-tool',
        durationMs: result.durationMs, at: started, textLength: 0,
      });
      return result;
    }
    // 1. permissions
    const perm = this.permissionCheck(tool, request.arguments);
    if (!perm.allowed) {
      const result = finish({
        isError: true,
        content: [{ type: 'text', text: `denied: ${perm.reason}` }],
        error: { kind: 'denied', message: perm.reason ?? 'denied' },
      });
      await this.trace({
        callId: request.id, name: request.name, traceId: request.traceId,
        arguments: request.arguments, ok: false, deniedReason: perm.reason,
        durationMs: result.durationMs, at: started, textLength: 0,
      });
      return result;
    }
    // 2. schema validation
    const parsed = tool.input.safeParse(request.arguments);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      const result = finish({
        isError: true,
        content: [{ type: 'text', text: `invalid arguments: ${issues}` }],
        error: { kind: 'validation', message: issues },
      });
      await this.trace({
        callId: request.id, name: request.name, traceId: request.traceId,
        arguments: request.arguments, ok: false, deniedReason: 'validation',
        durationMs: result.durationMs, at: started, textLength: 0,
      });
      return result;
    }
    // 3. execution
    const ctx: ToolContext = { traceId: request.traceId, metadata: {} };
    try {
      const output = await tool.run(parsed.data, ctx, signal);
      const result = finish({
        isError: output.isError ?? false,
        content: this.toBlocks(output),
        error: output.isError
          ? { kind: output.errorKind ?? 'execution', message: output.text }
          : undefined,
      });
      await this.trace({
        callId: request.id, name: request.name, traceId: request.traceId,
        arguments: request.arguments, ok: !result.isError,
        durationMs: result.durationMs, at: started, textLength: output.text.length,
      });
      return result;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const aborted = e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
      const result = finish({
        isError: true,
        content: [{ type: 'text', text: `tool execution failed: ${message}` }],
        error: { kind: aborted ? 'timeout' : 'execution', message },
      });
      await this.trace({
        callId: request.id, name: request.name, traceId: request.traceId,
        arguments: request.arguments, ok: false, deniedReason: aborted ? 'timeout' : 'error',
        durationMs: result.durationMs, at: started, textLength: 0,
      });
      return result;
    }
  }

  /** Recent trace records (bounded buffer). */
  recentTraces(limit = 100): ToolTraceRecord[] {
    return this.traces.slice(-limit);
  }

  /** Validate args against a tool's schema; permission policy is checked first. */
  validate(name: string, args: Record<string, unknown>): { ok: boolean; error?: string } {
    // permission policy applies even when the tool is not locally registered
    if (this.permissions.deny?.has(name)) return { ok: false, error: `tool '${name}' is denied` };
    if (this.permissions.allow && !this.permissions.allow.has(name)) {
      return { ok: false, error: `tool '${name}' not in allowlist` };
    }
    const tool = this.tools.get(name);
    if (!tool) return { ok: true }; // nothing registered to validate against
    const parsed = tool.input.safeParse(args);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
    }
    return { ok: true };
  }
}

/** Convenience: a Zod record for pass-through tools. */
export const anyRecord: z.ZodType<Record<string, unknown>> = z.record(z.string(), z.unknown());
