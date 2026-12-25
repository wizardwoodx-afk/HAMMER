// Structured output pipeline: zod schema → JSON instruction → parse → repair.
/**
 * The structured-output pipeline (Spec §4.1: `schema?: z.ZodType<Out>` —
 * structured output, validated).
 *
 * This is the heart of typed model calls: every planner/verifier/extractor
 * that needs a machine-readable result goes through here. The pipeline:
 *
 * 1. **Instruction synthesis.** {@link schemaToInstruction} walks the zod
 *    schema (object/string/number/boolean/enum/array/optional/nullable/
 *    record/union-of-literals, plus defaults, intersections, pipes and
 *    lazies) into a compact JSON-SHAPE spec. Property descriptions from
 *    `.describe()` are carried into the spec — the model sees field
 *    semantics, not just types.
 * 2. **Call.** The provider adapter executes with `jsonMode` + the built
 *    instruction (providers without native JSON support append it to the
 *    last user turn; see each adapter).
 * 3. **Extraction.** {@link extractJsonCandidate} strips code fences and
 *    finds the first balanced `{` or `[` region with a brace-depth scanner
 *    that is string-literal aware (braces inside JSON strings are ignored,
 *    escapes respected).
 * 4. **Validation.** `JSON.parse` then zod `safeParse`.
 * 5. **One repair round.** On parse/validation failure the validation issues
 *    are appended to a follow-up user message and the call repeats once.
 * 6. **Terminal failure.** Still failing → `{ kind: "invalid_output", raw }`
 *    — the caller decides (replan, degrade, surface to the user).
 *
 * Transport-level failures are NOT handled here — they propagate to the
 * gateway's retry/fallback machinery (see `retry.ts` / `call.ts`).
 */

import { z } from "zod";
import type { ZodType } from "zod";
import type { ChatMessage } from "../shared/gateway";
import type { LlmTransport } from "../host/llm";
import type { AdapterRequest, ProviderAdapter, ProviderUsage } from "./types";

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

/** Successful structured result (value validated against the schema). */
export interface StructuredSuccess<Out> {
  ok: true;
  /** The validated, typed output. */
  value: Out;
  /** Raw text of the successful attempt (diagnostics, caches). */
  text: string;
  /** 1 = first attempt, 2 = after the repair round. */
  attempts: number;
  /** e.g. `"structured_output_repaired"`, `"json_extracted_from_fenced_block"`. */
  warnings: string[];
  /** Usage of the successful attempt (the gateway still estimates gaps). */
  usage: ProviderUsage;
}

/** Terminal structured failure — the model could not produce valid output. */
export interface StructuredFailure {
  ok: false;
  failure: { kind: "invalid_output"; message: string; raw: string };
  text: string;
  attempts: number;
  warnings: string[];
  /** Usage of the final (failed) attempt — spent tokens are still spend. */
  usage: ProviderUsage;
}

/** Result of {@link completeWithSchema}. */
export type StructuredOutcome<Out> = StructuredSuccess<Out> | StructuredFailure;

// ---------------------------------------------------------------------------
// Zod schema walking (compile-time-safe structural probes at the zod boundary)
// ---------------------------------------------------------------------------

/** Maximum walk depth — guards recursive/lazy schemas from runaway specs. */
const MAX_SPEC_DEPTH = 8;

/**
 * Structural view of a zod schema's `def` block.
 *
 * SAFETY: zod's `def` shape is the documented version boundary this module
 * probes (zod 4). Every read is optional-chained and re-narrowed; a missing
 * or reshaped field degrades the spec to "any", never throws.
 */
interface ZodDefView {
  type?: string;
  format?: string;
  defaultValue?: unknown;
  left?: unknown;
  right?: unknown;
  items?: readonly unknown[];
  checks?: readonly { def?: { format?: string } }[];
}

function defView(schema: ZodType): ZodDefView {
  const def = (schema as unknown as { def?: unknown }).def;
  if (def === null || typeof def !== "object") return {};
  return def as ZodDefView;
}

/** The schema's own description from `.describe()`, when present. */
function descriptionOf(schema: ZodType): string | undefined {
  const desc = (schema as unknown as { description?: unknown }).description;
  return typeof desc === "string" && desc.length > 0 ? desc : undefined;
}

/** Literal values of a ZodLiteral (zod 4 exposes a Set via `.values`). */
function literalValues(schema: z.ZodLiteral): unknown[] {
  const values = (schema as unknown as { values?: Set<unknown> }).values;
  if (values instanceof Set) return [...values];
  const single = (schema as unknown as { value?: unknown }).value;
  return [single];
}

/**
 * Integer detection by behavioral probe: `1.5` rejected AND `1` accepted.
 * Best-effort (a union might accept both) — failure degrades to "number",
 * which is still a correct upper bound for JSON shape purposes.
 */
function isIntegerSchema(schema: ZodType): boolean {
  return !schema.safeParse(1.5).success && schema.safeParse(1).success;
}

/** Format hint for string schemas (email/uuid/date-time/...) from def checks. */
function stringFormatHint(schema: ZodType): string | undefined {
  const def = defView(schema);
  if (typeof def.format === "string") return def.format;
  for (const check of def.checks ?? []) {
    if (typeof check?.def?.format === "string") return check.def.format;
  }
  return undefined;
}

/** JSON-stringify a literal value for enum/literal specs. */
function literalSpec(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

/**
 * Re-narrow a zod 4 core `$ZodType` (what `unwrap()`/`in` return) to the
 * classic `ZodType` this module walks.
 *
 * SAFETY: documented zod-version boundary — the value is checked for the
 * classic `safeParse` surface at runtime, so a future zod reshaping fails
 * soft ("any") instead of throwing.
 */
function asClassicSchema(value: unknown): ZodType | undefined {
  if (value !== null && typeof value === "object" && typeof (value as { safeParse?: unknown }).safeParse === "function") {
    return value as ZodType;
  }
  return undefined;
}

/**
 * Render one zod schema as a compact SHAPE fragment.
 *
 * Design rules (deterministic output — CONVENTIONS §4: the same schema must
 * produce byte-identical instructions everywhere):
 * - The ROOT object renders multi-line; nested objects render inline to keep
 *   array/record specs compact.
 * - Optional properties are marked `(optional)`; defaults are shown.
 * - Descriptions from `.describe()` ride along after an ` — ` separator.
 * - Unknown/exotic types degrade to `any` rather than guessing wrong.
 *
 * @param schema - the zod schema to describe
 * @param depth - current walk depth (cycle guard)
 * @param root - true when rendering the top-level fragment (multi-line object)
 * @returns the shape fragment, e.g. `{ "a": string, "b": "x" | "y" }`
 */
export function shapeFragment(schema: ZodType, depth = 0, root = false): string {
  if (depth > MAX_SPEC_DEPTH) return "any";

  // -- Wrappers (optional/nullable/default/readonly/catch/lazy/pipe) ---------
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    const inner = asClassicSchema(schema.unwrap());
    const spec = inner ? shapeFragment(inner, depth + 1, root) : "any";
    return schema instanceof z.ZodNullable ? `${spec} | null` : spec;
  }
  if (schema instanceof z.ZodDefault) {
    const inner = asClassicSchema(schema.unwrap());
    const spec = inner ? shapeFragment(inner, depth + 1, root) : "any";
    const def = defView(schema).defaultValue;
    const defSpec = def === undefined ? "" : ` (default: ${JSON.stringify(def)})`;
    return `${spec}${defSpec}`;
  }
  if (schema instanceof z.ZodReadonly || schema instanceof z.ZodCatch) {
    const unwrap = asClassicSchema((schema as unknown as { unwrap?: () => unknown }).unwrap?.());
    return unwrap ? shapeFragment(unwrap, depth + 1, root) : "any";
  }
  if (schema instanceof z.ZodLazy) {
    const inner = asClassicSchema((schema as unknown as { unwrap?: () => unknown }).unwrap?.());
    return inner ? shapeFragment(inner, depth + 1, root) : "any";
  }
  if (schema instanceof z.ZodPipe) {
    // Transform pipelines: describe the INPUT side — that is what the model
    // must emit; the transform runs after validation.
    const input = asClassicSchema((schema as unknown as { in?: unknown }).in);
    return input ? shapeFragment(input, depth + 1, root) : "any";
  }

  // -- Primitives -------------------------------------------------------------
  if (schema instanceof z.ZodString) {
    const format = stringFormatHint(schema);
    return format ? `string (${format})` : "string";
  }
  if (schema instanceof z.ZodNumber) {
    return isIntegerSchema(schema) ? "integer" : "number";
  }
  if (schema instanceof z.ZodBoolean) return "boolean";
  if (schema instanceof z.ZodNull) return "null";
  if (schema instanceof z.ZodUndefined || schema instanceof z.ZodVoid) return "undefined";
  if (schema instanceof z.ZodDate) return "string (ISO 8601 date-time)";
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) return "any";

  // -- Literal / enum -----------------------------------------------------------
  if (schema instanceof z.ZodLiteral) {
    return literalValues(schema).map(literalSpec).join(" | ");
  }
  if (schema instanceof z.ZodEnum) {
    const options = (schema as unknown as { options?: readonly unknown[] }).options ?? [];
    return options.map(literalSpec).join(" | ");
  }

  // -- Collections --------------------------------------------------------------
  if (schema instanceof z.ZodArray) {
    // SAFETY: `.element` is core $ZodType at the type level — re-narrow
    // through the runtime-checked boundary helper.
    const elemSchema = asClassicSchema(schema.element);
    const elem = elemSchema ? shapeFragment(elemSchema, depth + 1, false) : "any";
    // Objects inline inside arrays: `{ "a": string }[]` — compact and clear.
    return `${elem}[]`;
  }
  if (schema instanceof z.ZodRecord) {
    const valueSchema = asClassicSchema(schema.valueType);
    const value = valueSchema ? shapeFragment(valueSchema, depth + 1, false) : "any";
    return `{ [string]: ${value} }`;
  }
  if (schema instanceof z.ZodTuple) {
    const items = defView(schema).items ?? [];
    const parts = items.map((item) => shapeFragment(item as ZodType, depth + 1, false));
    return parts.length > 0 ? `[${parts.join(", ")}]` : "[]";
  }

  // -- Composites ---------------------------------------------------------------
  if (schema instanceof z.ZodObject) {
    return objectSpec(schema, depth, root);
  }
  if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    // SAFETY: `.options` elements are core $ZodType at the type level —
    // re-narrow each through the runtime-checked boundary helper.
    const options = (schema as unknown as { options?: readonly unknown[] }).options ?? [];
    const parts = options.map((opt) => {
      const classic = asClassicSchema(opt);
      return classic ? shapeFragment(classic, depth + 1, false) : "any";
    });
    // Collapse literal unions: `"fast" | "deep"` stays one clean token.
    return parts.length > 0 ? parts.join(" | ") : "any";
  }
  if (schema instanceof z.ZodIntersection) {
    const def = defView(schema);
    const left = def.left as ZodType | undefined;
    const right = def.right as ZodType | undefined;
    if (left && right) {
      return `${shapeFragment(left, depth + 1, false)} & ${shapeFragment(right, depth + 1, false)}`;
    }
    return "any";
  }

  // -- Exotic (ZodSuccess, ZodTemplateLiteral, future zod types) ----------------
  const defType = defView(schema).type;
  if (defType === "string") return "string";
  if (defType === "number") return "number";
  return "any";
}

/**
 * Render an object schema's properties. Root objects go multi-line with one
 * property per line (prompt-friendly); nested objects inline.
 *
 * Property line grammar:
 * `"name": <shape>( (optional))?( — description)?,`
 */
function objectSpec(schema: z.ZodObject, depth: number, root: boolean): string {
  const shape = schema.shape as Record<string, ZodType>;
  const keys = Object.keys(shape);
  if (keys.length === 0) return "{}";

  const lines: string[] = [];
  for (const key of keys) {
    const prop = shape[key];
    if (!prop) continue;
    let spec: string;
    let optional = false;
    let description: string | undefined;

    if (prop instanceof z.ZodOptional) {
      optional = true;
      description = descriptionOf(prop);
      const inner = asClassicSchema(prop.unwrap());
      spec = inner ? shapeFragment(inner, depth + 1, false) : "any";
    } else if (prop instanceof z.ZodDefault) {
      optional = true; // input side may be omitted
      description = descriptionOf(prop);
      const innerSchema = asClassicSchema(prop.unwrap());
      const inner = innerSchema ? shapeFragment(innerSchema, depth + 1, false) : "any";
      const def = defView(prop).defaultValue;
      spec = def === undefined ? inner : `${inner} (default: ${JSON.stringify(def)})`;
    } else {
      description = descriptionOf(prop);
      spec = shapeFragment(prop, depth + 1, false);
    }
    const optionalMark = optional ? " (optional)" : "";
    const desc = description ? ` — ${description}` : "";
    lines.push(`"${key}": ${spec}${optionalMark}${desc}`);
  }

  if (root || lines.length > 6) {
    const body = lines.map((l) => `  ${l}`).join(",\n");
    return `{\n${body}\n}`;
  }
  return `{ ${lines.join(", ")} }`;
}

/**
 * Build the full strict-JSON instruction for a schema.
 *
 * The instruction is appended to the conversation's last user turn by the
 * provider adapters (or passed to native JSON mode when supported). It is
 * deterministic: the same schema always yields byte-identical text.
 *
 * @param schema - the target zod schema
 * @returns the instruction text (shape spec + hard rules)
 * @example
 * ```ts
 * schemaToInstruction(z.object({ title: z.string().describe("Short title") }));
 * // → "You must respond with ONLY a single JSON value ... { "title": string — Short title } ..."
 * ```
 */
export function schemaToInstruction(schema: ZodType): string {
  const spec = shapeFragment(schema, 0, true);
  return [
    "You must respond with ONLY a single JSON value that matches this shape exactly:",
    "",
    spec,
    "",
    "Hard rules:",
    "- Output raw JSON only: no markdown fences, no commentary, no trailing text.",
    "- Include every required property exactly once; omit properties marked (optional) unless you have a value for them.",
    '- Use null only where the shape allows it ("| null").',
    "- Do not invent extra properties. Do not wrap the JSON in prose.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// JSON candidate extraction
// ---------------------------------------------------------------------------

/**
 * Strip markdown code fences: a leading ```` ```json ```` fence (with optional
 * trailing fence) is unwrapped to its content. Non-fenced text passes through
 * unchanged. Fences in the middle of prose are left to the balanced scanner.
 *
 * @param text - raw model output
 * @returns the fence-free text (trimmed)
 */
export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes("```")) return trimmed;
  const fence = /^```[^\n]*\n([\s\S]*?)\n?```/.exec(trimmed);
  if (fence?.[1] !== undefined) {
    return fence[1].trim();
  }
  return trimmed;
}

/**
 * Find the index of the first `{` or `[` in `text` (the JSON candidate start).
 * Scanning is character-wise; anything before the first opener is treated as
 * prose ("Sure! Here's the JSON: ...").
 */
function firstJsonOpen(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "{" || ch === "[") return i;
  }
  return -1;
}

/**
 * Scan a balanced JSON region starting at `start`.
 *
 * Brace-depth scanning with string-literal awareness: inside a `"..."` string
 * (respecting `\` escapes) brackets do not count. The scan ends when depth
 * returns to zero; the returned slice is exactly the candidate.
 *
 * @param text - the full (fence-stripped) output
 * @param start - index of the opening `{` or `[`
 * @returns the balanced candidate, or null when the region never closes
 */
function scanBalanced(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      depth++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
      if (depth < 0) return null; // closer before opener — broken text
    }
  }
  return null; // unbalanced (truncated output)
}

/**
 * Extract the first JSON candidate from raw model output.
 *
 * Steps: strip code fences → find the first `{` or `[` → scan the balanced,
 * string-aware region. The result is a *candidate*: the caller still runs
 * `JSON.parse` + zod validation; a syntactically broken candidate fails
 * parsing and triggers the repair round instead of throwing here.
 *
 * @param text - raw model output (prose, fences, or bare JSON)
 * @returns the JSON candidate string, or null when no balanced region exists
 * @example
 * ```ts
 * extractJsonCandidate('Sure! ```json\n{"a": "}{"}\n```');
 * // → '{"a": "}{""}'... (the balanced region, braces inside strings ignored)
 * ```
 */
export function extractJsonCandidate(text: string): string | null {
  if (typeof text !== "string" || text.length === 0) return null;
  const stripped = stripCodeFences(text);
  const start = firstJsonOpen(stripped);
  if (start < 0) return null;
  return scanBalanced(stripped, start);
}

// ---------------------------------------------------------------------------
// Validation issue formatting (repair round payload)
// ---------------------------------------------------------------------------

/** Minimal structural view of a zod issue (version-boundary probe). */
interface IssueView {
  path: readonly PropertyKey[];
  message: string;
  code: string;
}

/** Render an issue path as `.steps[0].id` (empty path → `(root)`). */
function pathSpec(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += `.${String(seg)}`;
  }
  return out;
}

/**
 * Format zod validation issues for the repair prompt.
 *
 * @param issues - `error.issues` from a failed `safeParse`
 * @returns one `- at <path>: <message>` line per issue (max 12)
 */
export function formatValidationIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string; code: string }[],
): string {
  const lines: string[] = [];
  for (const issue of issues.slice(0, 12)) {
    lines.push(`- at ${pathSpec(issue.path)}: ${issue.message} [${issue.code}]`);
  }
  if (issues.length > 12) {
    lines.push(`- … and ${issues.length - 12} more issue(s)`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------

/**
 * Build the repair-round user message: the model's previous output plus the
 * concrete validation issues, framed as a correction request. The strict-JSON
 * instruction is NOT inlined — the provider adapter appends it to this
 * message (single source of truth, no duplication).
 */
function repairMessage(previous: string, issuesText: string): string {
  return [
    "Your previous response did not match the required JSON output shape.",
    "",
    "Previous response:",
    truncateForPrompt(previous),
    "",
    "Validation issues:",
    issuesText,
    "",
    "Respond again with ONLY the corrected JSON value that matches the required shape.",
  ].join("\n");
}

/** Keep raw outputs in repair prompts bounded (long garbage wastes tokens). */
function truncateForPrompt(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n[… truncated ${text.length - maxChars} chars]`;
}

/**
 * Execute a structured-output call: instruction → attempt → extract →
 * validate → (one repair round) → outcome.
 *
 * Transport failures propagate as exceptions (the gateway's retry/fallback
 * chain owns them). This function never throws for *content* problems —
 * those come back as `{ ok: false, failure: { kind: "invalid_output" } }`.
 *
 * @param providerAdapter - the adapter for the routed provider
 * @param transport - the provider's transport
 * @param req - the adapter request (messages, sampling params, run scope)
 * @param schema - the zod schema the output must satisfy
 * @returns success (validated value) or invalid_output with the raw text
 * @example
 * ```ts
 * const out = await completeWithSchema(adapter, transport, req, PlanSchema);
 * if (out.ok) plan = out.value; else throw new Error(out.failure.message);
 * ```
 */
export async function completeWithSchema<Out>(
  providerAdapter: ProviderAdapter,
  transport: LlmTransport,
  req: AdapterRequest,
  schema: ZodType<Out>,
): Promise<StructuredOutcome<Out>> {
  const instruction = schemaToInstruction(schema);
  const warnings: string[] = [];

  // -- Attempt 1 ---------------------------------------------------------------
  const first = await providerAdapter.complete(
    { ...req, jsonMode: true, jsonInstruction: instruction },
    transport,
  );
  const firstResult = parseAndValidate<Out>(first.text, schema);
  if (firstResult.ok) {
    if (firstResult.fenced) warnings.push("json_extracted_from_fenced_block");
    return {
      ok: true,
      value: firstResult.value,
      text: first.text,
      attempts: 1,
      warnings,
      usage: first.usage,
    };
  }

  // -- Repair round (exactly one) ----------------------------------------------
  const repairMessages: ChatMessage[] = [
    ...req.messages,
    { role: "assistant", content: truncateForPrompt(first.text) },
    {
      role: "user",
      content: repairMessage(first.text, firstResult.issuesText),
    },
  ];
  const second = await providerAdapter.complete(
    { ...req, messages: repairMessages, jsonMode: true, jsonInstruction: instruction },
    transport,
  );
  const totalUsage = mergeUsage(first.usage, second.usage);
  const secondResult = parseAndValidate<Out>(second.text, schema);
  if (secondResult.ok) {
    warnings.push("structured_output_repaired");
    if (secondResult.fenced) warnings.push("json_extracted_from_fenced_block");
    return {
      ok: true,
      value: secondResult.value,
      text: second.text,
      attempts: 2,
      warnings,
      usage: totalUsage,
    };
  }

  // -- Terminal failure --------------------------------------------------------
  return {
    ok: false,
    failure: {
      kind: "invalid_output",
      message: `Structured output failed validation after 2 attempts: ${secondResult.issuesText}`,
      raw: second.text,
    },
    text: second.text,
    attempts: 2,
    warnings,
    usage: totalUsage,
  };
}

/** Outcome of one extract+parse+validate pass (discriminated on `ok`). */
type ParseOutcome<Out> =
  | { ok: true; value: Out; fenced: boolean }
  | { ok: false; issuesText: string; fenced: boolean };

/** Sum two optional counts (undefined + n = n; undefined + undefined = undefined). */
function sumCounts(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a + b;
}

/**
 * Merge the usage of both structured attempts (initial + repair). Budget
 * accounting bills every transport call — the repair round spends tokens too.
 */
function mergeUsage(a: ProviderUsage, b: ProviderUsage | undefined): ProviderUsage {
  if (!b) return a;
  const source: ProviderUsage["source"] =
    a.source === "estimated" || b.source === "estimated" ? "estimated" : "provider";
  return {
    inputTokens: sumCounts(a.inputTokens, b.inputTokens),
    outputTokens: sumCounts(a.outputTokens, b.outputTokens),
    cachedInputTokens: sumCounts(a.cachedInputTokens, b.cachedInputTokens),
    source,
  };
}

/** Extract → JSON.parse → zod safeParse for one attempt's text. */
function parseAndValidate<Out>(text: string, schema: ZodType<Out>): ParseOutcome<Out> {
  const fenced = text.includes("```");
  const candidate = extractJsonCandidate(text);
  if (candidate === null) {
    return {
      ok: false,
      issuesText: "no JSON object or array found in the response",
      fenced,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (error) {
    return {
      ok: false,
      issuesText: `response is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      fenced,
    };
  }
  const result = schema.safeParse(parsed);
  if (result.success) {
    return { ok: true, value: result.data, fenced };
  }
  const issues = (result.error as unknown as { issues?: readonly IssueView[] }).issues ?? [];
  return {
    ok: false,
    issuesText: formatValidationIssues(issues),
    fenced,
  };
}
