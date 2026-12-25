/**
 * Tool-call argument validation against executor schemas: MCP-style tools
 * declare an inputSchema; every RolloutToolCall's argumentsJson is validated
 * (type, required keys, forbidden extras, enum membership) before the rollout
 * loop executes it. Malformed calls are reported and (optionally) rejected
 * pre-execution, keeping trajectories inside the tool contract.
 */
import { RolloutError } from '../errors.js';

export interface ToolSchemaSpec {
  readonly name: string;
  /** Minimal JSON-Schema subset: type/properties/required/enum/additionalProperties. */
  readonly inputSchema: {
    readonly type?: string;
    readonly properties?: Readonly<Record<string, { type?: string; enum?: readonly (string | number)[] }>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
  };
}

export interface ToolCallValidationIssue {
  readonly callId: string;
  readonly tool: string;
  readonly issue: string;
  readonly severity: 'reject' | 'warn';
}

export interface ToolCallValidationReport {
  readonly valid: boolean;
  readonly issues: readonly ToolCallValidationIssue[];
  /** Parsed argument objects for valid calls (ready for the executor). */
  readonly parsedArguments: ReadonlyMap<string, unknown>;
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** Validates one parsed argument object against the minimal schema subset. */
export function validateAgainstToolSchema(
  tool: ToolSchemaSpec,
  args: unknown,
  callId: string,
): ToolCallValidationIssue[] {
  const issues: ToolCallValidationIssue[] = [];
  const schema = tool.inputSchema;
  if (schema.type !== undefined && typeOf(args) !== schema.type) {
    issues.push({ callId, tool: tool.name, issue: `arguments type '${typeOf(args)}' ≠ '${schema.type}'`, severity: 'reject' });
    return issues;
  }
  if (typeof args !== 'object' || args === null) return issues;
  const obj = args as Record<string, unknown>;
  for (const key of schema.required ?? []) {
    if (!(key in obj)) {
      issues.push({ callId, tool: tool.name, issue: `missing required argument '${key}'`, severity: 'reject' });
    }
  }
  for (const [key, value] of Object.entries(obj)) {
    const prop = schema.properties?.[key];
    if (prop === undefined) {
      if (schema.additionalProperties === false) {
        issues.push({ callId, tool: tool.name, issue: `unexpected argument '${key}'`, severity: 'reject' });
      }
      continue;
    }
    if (prop.type !== undefined && typeOf(value) !== prop.type) {
      issues.push({ callId, tool: tool.name, issue: `argument '${key}' type '${typeOf(value)}' ≠ '${prop.type}'`, severity: 'reject' });
      continue;
    }
    if (prop.enum !== undefined && !prop.enum.includes(value as string | number)) {
      issues.push({ callId, tool: tool.name, issue: `argument '${key}' = ${JSON.stringify(value)} not in enum`, severity: 'reject' });
    }
  }
  return issues;
}

/**
 * Validates a batch of tool calls against the tool table. Calls for unknown
 * tools produce a reject-severity issue (the executor cannot honor them).
 * Throws RolloutError only on structurally unusable JSON.
 */
export function validateToolCalls(
  calls: readonly { id: string; name: string; argumentsJson: string }[],
  tools: readonly ToolSchemaSpec[],
): ToolCallValidationReport {
  const toolTable = new Map(tools.map((t) => [t.name, t]));
  const issues: ToolCallValidationIssue[] = [];
  const parsedArguments = new Map<string, unknown>();
  for (const call of calls) {
    let args: unknown;
    try {
      args = JSON.parse(call.argumentsJson);
    } catch (err) {
      issues.push({
        callId: call.id,
        tool: call.name,
        issue: `argumentsJson is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        severity: 'reject',
      });
      continue;
    }
    parsedArguments.set(call.id, args);
    const spec = toolTable.get(call.name);
    if (spec === undefined) {
      issues.push({ callId: call.id, tool: call.name, issue: `unknown tool '${call.name}'`, severity: 'reject' });
      continue;
    }
    issues.push(...validateAgainstToolSchema(spec, args, call.id));
  }
  return {
    valid: issues.every((i) => i.severity !== 'reject'),
    issues,
    parsedArguments,
  };
}

/** Guards a single call for execution (pre-flight in the rollout loop). */
export function preflightToolCall(call: { id: string; name: string; argumentsJson: string }, tools: readonly ToolSchemaSpec[]): void {
  const report = validateToolCalls([call], tools);
  const rejects = report.issues.filter((i) => i.severity === 'reject');
  if (rejects.length > 0) {
    throw new RolloutError(`tool call ${call.id} (${call.name}) rejected: ${rejects.map((r) => r.issue).join('; ')}`);
  }
}
