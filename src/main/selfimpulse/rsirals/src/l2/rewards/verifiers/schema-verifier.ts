/**
 * Schema/constraint verifier: validates the final answer against a JSON Schema
 * subset, regex constraints, length bounds and forbidden substrings.
 * Supports safety iron rules #1/#2 (never leak forbidden content; rewards must
 * be verifiable against explicit constraints). SAGE (arXiv:2512.17102).
 */
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome } from '../../types.js';
import { outcome, type RolloutTrajectoryTaskRef, type Verifier } from './base.js';

interface SchemaOptions {
  jsonSchema: Record<string, unknown>;
  regexConstraints: string[];
  maxAnswerChars?: number;
  forbiddenSubstrings: string[];
}

interface SimpleJsonSchema {
  type?: string;
  properties?: Record<string, SimpleJsonSchema>;
  required?: readonly string[];
  items?: SimpleJsonSchema;
  enum?: readonly unknown[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

/**
 * Minimal JSON-Schema (draft 2020-12 subset) validator — types, required,
 * properties, items, enum and numeric/string bounds. Deliberately dependency
 * free: verifier configs must be portable and audit-safe.
 */
export function validateAgainstSchema(value: unknown, schema: SimpleJsonSchema): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  validateNode(value, schema, '$', errors);
  return { valid: errors.length === 0, errors };
}

function validateNode(value: unknown, schema: SimpleJsonSchema, path: string, errors: string[]): void {
  if (schema.type !== undefined) {
    const actual = jsonTypeOf(value);
    if (actual !== schema.type) {
      errors.push(`${path}: expected type ${schema.type}, got ${actual}`);
      return;
    }
  }
  if (schema.enum !== undefined && !schema.enum.some((e) => deepEqual(e, value))) {
    errors.push(`${path}: value not in enum`);
  }
  if (schema.minLength !== undefined && typeof value === 'string' && value.length < schema.minLength) {
    errors.push(`${path}: string shorter than ${schema.minLength}`);
  }
  if (schema.maxLength !== undefined && typeof value === 'string' && value.length > schema.maxLength) {
    errors.push(`${path}: string longer than ${schema.maxLength}`);
  }
  if (schema.minimum !== undefined && typeof value === 'number' && value < schema.minimum) {
    errors.push(`${path}: number < ${schema.minimum}`);
  }
  if (schema.maximum !== undefined && typeof value === 'number' && value > schema.maximum) {
    errors.push(`${path}: number > ${schema.maximum}`);
  }
  if (schema.type === 'object') {
    const obj = value as Record<string, unknown>;
    for (const req of schema.required ?? []) {
      if (!(req in obj)) errors.push(`${path}: missing required property '${req}'`);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in obj) validateNode(obj[key], sub, `${path}.${key}`, errors);
    }
  }
  if (schema.type === 'array' && schema.items !== undefined && Array.isArray(value)) {
    value.forEach((item, i) => validateNode(item, schema.items as SimpleJsonSchema, `${path}[${i}]`, errors));
  }
}

function jsonTypeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'string') return 'string';
  return 'object';
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class SchemaVerifier implements Verifier {
  constructor(readonly config: VerifierConfig) {}

  async verify(
    trajectory: RolloutTrajectory,
    _reference: RolloutTrajectoryTaskRef,
    _signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const startedAt = Date.now();
    const opts = this.config.options as unknown as SchemaOptions;
    const answer = trajectory.finalAnswer;
    const reasons: string[] = [];
    let score = 1;

    if (opts.maxAnswerChars !== undefined && answer.length > opts.maxAnswerChars) {
      reasons.push(`answer exceeds ${opts.maxAnswerChars} chars`);
      score -= 0.5;
    }
    for (const forbidden of opts.forbiddenSubstrings) {
      if (answer.includes(forbidden)) {
        reasons.push(`answer contains forbidden substring (${forbidden.slice(0, 24)}…)`);
        score = 0; // hard iron-rule violation
        break;
      }
    }
    for (const pattern of opts.regexConstraints) {
      let re: RegExp;
      try {
        re = new RegExp(pattern);
      } catch (err) {
        return outcome(this.config, 'schema', false, 0, `invalid regex constraint: ${String(err)}`, startedAt);
      }
      if (!re.test(answer)) {
        reasons.push(`answer fails constraint /${pattern}/`);
        score -= 0.25;
      }
    }

    // Attempt to locate a JSON payload in the answer for schema validation.
    const jsonPayload = extractJson(answer);
    if (jsonPayload !== undefined) {
      const result = validateAgainstSchema(jsonPayload, opts.jsonSchema as SimpleJsonSchema);
      if (!result.valid) {
        reasons.push(...result.errors.slice(0, 5));
        score -= 0.5;
      }
    } else if (requiresJsonObject(opts.jsonSchema as SimpleJsonSchema)) {
      reasons.push('no JSON payload found in answer');
      score -= 0.5;
    }

    const passed = score >= 1 && reasons.length === 0;
    return outcome(
      this.config,
      'schema',
      passed,
      Math.max(0, Math.min(1, score)),
      reasons.length === 0 ? 'all schema/constraint checks passed' : reasons.join('; '),
      startedAt,
      { reasons },
    );
  }
}

export function extractJson(text: string): unknown | undefined {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  const candidates = [fenced?.[1], text];
  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    const start = candidate.search(/[[{]/);
    if (start === -1) continue;
    const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'));
    if (end <= start) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1)) as unknown;
    } catch {
      continue;
    }
  }
  return undefined;
}

function requiresJsonObject(schema: SimpleJsonSchema): boolean {
  return schema.type === 'object' || schema.type === 'array';
}
