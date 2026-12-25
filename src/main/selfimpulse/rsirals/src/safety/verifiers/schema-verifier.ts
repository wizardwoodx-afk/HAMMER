/**
 * Schema verifier (family: schema). Validates a candidate output against a
 * Zod schema passed at construction — structural conformance, independent
 * from behavioral tests. Scores = fraction of required constraints satisfied
 * when partial validation is enabled; strict mode is binary.
 */
import { z } from 'zod';
import { BaseVerifier, verifierId } from './base.js';

export interface SchemaVerifierOptions {
  id?: string;
  /** The Zod schema the output must satisfy. */
  schema: z.ZodType<unknown>;
  /** When true, score proportionally via flattened issues; else binary. */
  partialScoring?: boolean;
  threshold?: number;
  weight?: number;
  /** Path of the candidate payload inside `structured` (default 'output'). */
  payloadPath?: string;
}

/** Flatten a zod error into stable {path, message} pairs. */
export function flattenIssues(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((iss) => ({ path: iss.path.join('.') || '<root>', message: iss.message }));
}

/** Read a dotted path from an object; undefined when missing. */
export function readPath(obj: Record<string, unknown> | undefined, path: string): unknown {
  if (!obj) return undefined;
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export class SchemaVerifier extends BaseVerifier {
  private readonly strict: boolean;

  constructor(private readonly opts: SchemaVerifierOptions) {
    super({
      id: verifierId('schema', opts.id ?? 'zod'),
      family: 'schema',
      target: 'episode',
      threshold: opts.threshold ?? 1,
      weight: opts.weight,
    });
    this.strict = opts.partialScoring !== true;
  }

  protected override async score(input: { content: string; structured?: Record<string, unknown> }) {
    const payload = readPath(input.structured, this.opts.payloadPath ?? 'output');
    if (payload === undefined && input.content.length === 0) {
      return { score: 0, message: 'no payload to validate', evidence: {} };
    }
    const candidate = payload !== undefined ? payload : this.tryParseJson(input.content);
    const parsed = this.opts.schema.safeParse(candidate);
    if (parsed.success) {
      return { score: 1, message: 'schema conformance ok', evidence: {} };
    }
    const issues = flattenIssues(parsed.error);
    if (this.strict) {
      return { score: 0, message: `${issues.length} schema violations`, evidence: { issues } };
    }
    // Partial scoring: denominator = satisfied candidate fields + violations,
    // so a candidate missing required fields still earns partial credit while
    // a candidate whose present fields all violate earns zero.
    const topLevel = candidate !== null && typeof candidate === 'object' ? Math.max(1, Object.keys(candidate as object).length) : 1;
    const score = Math.max(0, topLevel / (topLevel + issues.length));
    return { score, message: `${issues.length} schema violations (partial score)`, evidence: { issues } };
  }

  /** Best-effort JSON parse of free-text output (non-throwing). */
  private tryParseJson(content: string): unknown {
    try {
      return JSON.parse(content);
    } catch {
      return content;
    }
  }
}
