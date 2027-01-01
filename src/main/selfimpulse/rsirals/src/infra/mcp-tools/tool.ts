/**
 * MCP-style Tool framework types: the Tool interface, Zod-based input
 * validation, and JSON-Schema <-> Zod conversion (MCP tools declare JSON
 * schemas; internal validation uses Zod per CONVENTIONS).
 */
import { z } from 'zod';
import type { ToolDescriptor } from '../../core/types/index.js';

/**
 * JSON-schema subset -> Zod. Supports: type string|number|integer|boolean|
 * object|array|null, enum, items, properties/required, additionalProps.
 * Unsupported keywords are ignored (documented subset).
 */
export function jsonSchemaToZod(schema: Record<string, unknown>): z.ZodType<unknown> {
  const type = schema['type'];
  if (Array.isArray(schema['enum'])) {
    const values = schema['enum'] as Array<string | number>;
    const enumZ = values.length > 0 ? z.enum(values.map(String) as [string, ...string[]]) : z.string();
    return values.some((v) => typeof v === 'number')
      ? enumZ.transform((s) => (typeof s === 'string' && s !== '' && !Number.isNaN(Number(s)) ? Number(s) : (s as unknown)))
      : enumZ;
  }
  switch (type) {
    case 'string':
      return z.string();
    case 'number':
      return z.number();
    case 'integer':
      return z.number().int();
    case 'boolean':
      return z.boolean();
    case 'null':
      return z.null();
    case 'array': {
      const items = schema['items'] as Record<string, unknown> | undefined;
      const itemZ = items ? jsonSchemaToZod(items) : z.unknown();
      return z.array(itemZ as never);
    }
    case 'object': {
      const props = (schema['properties'] ?? {}) as Record<string, Record<string, unknown>>;
      const required = (schema['required'] ?? []) as string[];
      const shape: Record<string, z.ZodType<unknown>> = {};
      for (const [name, prop] of Object.entries(props)) {
        let pz: z.ZodType<unknown> = jsonSchemaToZod(prop);
        // defaults are a documented-unsupported keyword: treated as optional,
        // never injected, so parsed payloads carry only caller-supplied keys
        if (!required.includes(name)) pz = pz.optional();
        shape[name] = pz;
      }
      const additional = schema['additionalProperties'];
      if (additional === false) return z.object(shape).strict();
      return z.object(shape).passthrough();
    }
    default:
      // Unknown type: accept anything (validated downstream by the tool)
      return z.unknown();
  }
}

/** Zod type -> a minimal JSON-schema descriptor (for MCP `tools/list`). */
export function zodToJsonSchema(name: string, description: string, zodType: z.ZodType<unknown>): ToolDescriptor {
  // Zod 4 ships a first-class JSON Schema converter; narrow it to the
  // descriptor shape MCP clients expect (object schema + risk metadata).
  const json = z.toJSONSchema(zodType, { io: 'input' }) as {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
  const inputSchema: Record<string, unknown> =
    json.type === 'object'
      ? { type: 'object', properties: json.properties ?? {}, required: json.required ?? [] }
      : { type: 'object', properties: {} };
  const def = (zodType as unknown as { _def?: Record<string, unknown> })._def;
  return {
    name,
    description,
    inputSchema,
    risk: ((def?.['risk'] as ToolDescriptor['risk']) ?? 'medium'),
    mutating: Boolean(def?.['mutating']),
  };
}

/** Core Tool interface (MCP-style: handler + descriptor). */
export interface Tool {
  /** Tool name (MCP namespace, e.g. 'fs.read_file'). */
  readonly name: string;
  readonly description: string;
  /** Zod schema for arguments. */
  readonly input: z.ZodType<unknown>;
  /** Risk tag for HITL routing. */
  readonly risk: 'low' | 'medium' | 'high' | 'critical';
  /** Whether the tool mutates external state. */
  readonly mutating: boolean;
  /** Execute with validated args. */
  run(args: unknown, ctx: ToolContext, signal?: AbortSignal): Promise<ToolOutput>;
}

/** Execution context handed to tools. */
export interface ToolContext {
  traceId: string;
  /** Free metadata (e.g. run id). */
  metadata?: Record<string, unknown>;
}

/** Tool output: text blocks or an error. */
export interface ToolOutput {
  text: string;
  isError?: boolean;
  errorKind?: 'validation' | 'execution' | 'timeout' | 'denied' | 'sandbox' | 'unknown';
  /** Structured payload for downstream consumers. */
  data?: Record<string, unknown>;
}

/** Helper for defining tools with inference-friendly ergonomics. */
export function defineTool(spec: {
  name: string;
  description: string;
  input: z.ZodType<unknown>;
  risk?: Tool['risk'];
  mutating?: boolean;
  run: Tool['run'];
}): Tool {
  return {
    name: spec.name,
    description: spec.description,
    input: spec.input,
    risk: spec.risk ?? 'medium',
    mutating: spec.mutating ?? false,
    run: spec.run,
  };
}
