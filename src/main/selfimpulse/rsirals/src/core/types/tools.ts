/**
 * Tool call types following MCP SDK (@modelcontextprotocol/sdk) style
 * interfaces: tool name, JSON-schema arguments, structured result with
 * isError flag. Domain logic never imports the MCP SDK directly.
 */
import { z } from 'zod';
import type { ToolCallId } from './brand.js';

/** MCP-style JSON-schema tool descriptor. */
export const ToolDescriptorSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(8000).optional(),
  /** JSON Schema for the tool's input. */
  inputSchema: z.record(z.string(), z.unknown()),
  /** Risk classification for HITL approval routing. */
  risk: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  /** Whether the tool mutates external state (drives approval + audit level). */
  mutating: z.boolean().default(false),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

/** Arguments for a single invocation (already JSON-schema-validated upstream). */
export const ToolCallRequestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()),
  /** Trace id of the enclosing step. */
  traceId: z.string().min(1),
});
export type ToolCallRequest = z.infer<typeof ToolCallRequestSchema>;

/** MCP-style result content blocks. */
export const ToolContentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
  z.object({ type: z.literal('resource'), uri: z.string(), text: z.string().optional() }),
]);
export type ToolContentBlock = z.infer<typeof ToolContentBlockSchema>;

/** Structured tool result; `isError` mirrors the MCP contract. */
export const ToolCallResultSchema = z.object({
  callId: z.string().min(1),
  isError: z.boolean(),
  content: z.array(ToolContentBlockSchema).max(64),
  /** Structured error detail when isError. */
  error: z.object({
    kind: z.enum(['validation', 'execution', 'timeout', 'denied', 'sandbox', 'unknown']),
    message: z.string(),
  }).optional(),
  /** Wall-clock duration of the execution, ms. */
  durationMs: z.number().nonnegative(),
});
export type ToolCallResult = z.infer<typeof ToolCallResultSchema>;

/** A tool call as recorded inside a step: request + result + approval state. */
export const ToolCallSchema = z.object({
  id: z.string().min(1) as unknown as z.ZodType<ToolCallId>,
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()),
  result: ToolCallResultSchema.optional(),
  approval: z.object({
    required: z.boolean(),
    approvalId: z.string().optional(),
    decision: z.enum(['pending', 'approved', 'rejected', 'auto-approved', 'expired']).default('pending'),
  }).default({ required: false, decision: 'pending' }),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().optional(),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;
