// $ref binding — the ReWOO trick (Spec §6.5): bind placeholder values at dispatch.
/**
 * Plans are written before values exist. The planner emits `$ref` placeholders
 * like `$s3.result.invoiceId`; the executor binds them from dependency
 * results at dispatch time. Two rules are absolute (Spec §6.5):
 *
 * 1. **Never guess.** An unbindable ref is a hard error — the model never
 *    invents a value it has not observed. This is what keeps ReWOO cheap AND
 *    honest: no re-reading, no hallucinated ids.
 * 2. **Results stay in the run store.** Binding pulls from the in-memory
 *    result envelopes (hydrated from `resultRef` artifacts on resume); only
 *    the bound VALUES flow into tool args, never into events.
 *
 * Supported syntax (see `shared/ids.parseRefToken`):
 * - `$s3.result.invoiceId` → `results.get("s3")` then `getPath(_, "result.invoiceId")`
 * - `$s1.ok` → bind a boolean from the envelope itself
 * - embedded `$s2.result.functions` inside a longer string → interpolated
 *   in place (template text); missing embedded tokens are hard errors too
 * - `$$anything` → ESCAPE: the literal string `"$anything"` (shell args that
 *   legitimately start with `$`, e.g. env expansions, survive verbatim)
 *
 * Malformed refs (`$noDot`, `$.`), unknown steps, and missing paths all raise
 * {@link BindingError} — AFTER the full binding report has been collected, so
 * the `step.binding_resolved` event can show every missing ref at once
 * instead of failing one at a time (better replan input, Spec §6.6).
 */

import { contentFingerprint, deepTransform, getPath, stableStringify } from "../shared/json";
import { BindingError } from "../shared/errors";
import { isRefToken, parseRefToken } from "../shared/ids";
import { oneLineDigest } from "../shared/text";
import type { StepResultValue } from "./types";

// ---------------------------------------------------------------------------
// Report shapes
// ---------------------------------------------------------------------------

/** One row of the binding report carried by `step.binding_resolved`. */
export interface BindingReportEntry {
  /** The raw ref as it appeared in args, e.g. `$s3.result.invoiceId`. */
  ref: string;
  /** Compact description of the bound value (digest for objects, literal for
   * scalars). Present exactly when `status === "bound"`. */
  resolvedTo?: string;
  status: "bound" | "missing";
  /**
   * Human-actionable cause for `missing` refs — names the available fields
   * so the replanner's reflection can fix the plan instead of guessing
   * again (Spec §6.6: failures are kept in context, with substance).
   */
  reason?: string;
}

/** Full resolution outcome for one step's args. */
export interface ResolvedArgs {
  /** The args tree with every ref replaced by its bound value. */
  value: Record<string, unknown>;
  /** Every ref encountered, in deterministic walk order. */
  report: BindingReportEntry[];
  /** The subset of {@link report} with `status === "missing"`. */
  missing: BindingReportEntry[];
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve every `$ref` placeholder in an args tree against completed step
 * results (Spec §6.5).
 *
 * The walk collects a FULL report first — bound and missing refs alike — and
 * only then throws {@link BindingError} when anything is missing, with the
 * complete report attached under `details.report` so
 * {@link ./step.executeOneStep} can emit `step.binding_resolved` and fail the
 * step with the whole picture. Non-string leaves pass through untouched;
 * `$$`-escaped strings decode to their literal `$…` form.
 *
 * @param args - the step's args (may contain refs at any depth, inside
 *   arrays and nested objects).
 * @param results - completed step results keyed by step id. Steps skipped or
 *   not yet run are simply absent — a ref pointing at them is "missing".
 * @returns the resolved tree plus the binding report.
 * @throws {BindingError} when at least one ref is malformed or unbindable.
 *   `details.missingRefs` lists every failing ref; `details.report` carries
 *   the full report.
 *
 * @example
 * ```ts
 * const results = new Map([["s3", { ok: true, result: { invoiceId: "inv-9" } }]]);
 * const { value } = resolveArgs(
 *   { body: { invoice: "$s3.result.invoiceId", shell: "$$HOME" } },
 *   results,
 * );
 * // value === { body: { invoice: "inv-9", shell: "$HOME" } }
 * ```
 */
export function resolveArgs(
  args: Readonly<Record<string, unknown>>,
  results: ReadonlyMap<string, StepResultValue>,
): ResolvedArgs {
  const report: BindingReportEntry[] = [];
  const missing: BindingReportEntry[] = [];

  // SAFETY: deepTransform over a Record<string, unknown> rebuilds objects as
  // objects (containers pass through fn unchanged); the result keeps the
  // input's record shape with refs replaced by their bound values.
  const value = deepTransform(args, (leaf) => {
    if (typeof leaf !== "string") return leaf;

    // Embedded refs: tokens like $s2.result.functions inside a longer string
    // (template text for fs.write content, report bodies). Each well-formed
    // token is interpolated with its bound value; an unbindable token is a
    // real missing ref (recorded, thrown after the walk) — never guessed.
    // Strings that merely CONTAIN a `$` (prices, shell vars without the
    // $s<digits>.<field> shape) pass through untouched.
    if (!leaf.startsWith("$") && !leaf.startsWith("$$")) {
      const out = interpolateEmbeddedRefs(leaf, results, report, missing);
      return out;
    }
    if (!leaf.startsWith("$")) return leaf;

    // Escape hatch: `$$…` is the literal `$…` string.
    if (leaf.startsWith("$$")) return leaf.slice(1);

    const parsed = parseRefToken(leaf);
    if (!parsed) {
      const entry: BindingReportEntry = {
        ref: leaf,
        status: "missing",
        resolvedTo: undefined,
        reason: describeMissingRef(leaf, null, results),
      };
      report.push(entry);
      missing.push(entry);
      return undefined; // placeholder; the throw below is what matters
    }

    const envelope = results.get(parsed.step);
    if (envelope === undefined) {
      const entry: BindingReportEntry = {
        ref: leaf,
        status: "missing",
        reason: describeMissingRef(leaf, parsed, results),
      };
      report.push(entry);
      missing.push(entry);
      return undefined;
    }

    const bound = getPath(envelope, parsed.path);
    if (bound === undefined) {
      const entry: BindingReportEntry = {
        ref: leaf,
        status: "missing",
        reason: describeMissingRef(leaf, parsed, results),
      };
      report.push(entry);
      missing.push(entry);
      return undefined;
    }

    report.push({ ref: leaf, status: "bound", resolvedTo: describeBoundValue(bound) });
    return bound;
  }) as Record<string, unknown>;

  if (missing.length > 0) {
    // Enriched per-ref causes: WHICH field was wrong and what existed —
    // this text reaches the replanner's reflection via the step failure and
    // is the difference between a self-correcting loop and a guessing loop.
    const lines = missing.map((m) => `- ${m.ref}: ${m.reason ?? "unbindable"}`);
    throw new BindingError(
      `Unbound $ref placeholder(s) — never guessed (Spec §6.5):\n${lines.join("\n")}`,
      {
        missingRefs: missing.map((m) => m.ref),
        report,
        hint: "Refs must point at a completed step and an existing path in its result envelope (Spec §6.5: never guess).",
      },
    );
  }
  return { value, report, missing: [] };
}



// ---------------------------------------------------------------------------
// Missing-ref diagnosis
// ---------------------------------------------------------------------------

/**
 * Explain WHY a ref is unbindable, naming the concrete alternatives — the
 * replanner reflection consumes this text and can then emit a corrected
 * plan instead of repeating the same hallucinated field (design review:
 * the difference between a self-correcting loop and a guessing loop).
 */
function describeMissingRef(
  ref: string,
  parsed: { step: string; path: string } | null,
  results: ReadonlyMap<string, StepResultValue>,
): string {
  if (parsed === null) return `malformed ref token (expected $s<digits>.<field.path>)`;
  const envelope = results.get(parsed.step);
  if (envelope === undefined) {
    const completed = [...results.keys()].sort().join(", ");
    return `step ${parsed.step} is not completed yet (completed: ${completed || "none"}) — a ref must point at a DONE step`;
  }
  return `step ${parsed.step} result has no field "${parsed.path}" — available: ${listEnvelopeFields(envelope)}`;
}

/** Compact field listing for a result envelope: root keys + result.* keys. */
function listEnvelopeFields(envelope: StepResultValue): string {
  const fields: string[] = [];
  for (const key of Object.keys(envelope)) {
    if (envelope[key as keyof StepResultValue] !== undefined) fields.push(key);
  }
  if (envelope.result !== null && typeof envelope.result === "object") {
    for (const key of Object.keys(envelope.result as Record<string, unknown>)) {
      fields.push(`result.${key}`);
    }
  }
  if (envelope.error) fields.push(`error.${Object.keys(envelope.error).join("/error.")}`);
  return fields.slice(0, 24).join(", ") || "(empty envelope)";
}

// ---------------------------------------------------------------------------
// Embedded interpolation
// ---------------------------------------------------------------------------

/** Well-formed embedded ref token: `$s2.result.functions` inside longer text. */
const EMBEDDED_REF = /\$s\d+\.[A-Za-z_][A-Za-z0-9_.[\]]*/g;

/**
 * Interpolate embedded `$ref` tokens inside a template string (Spec §6.5,
 * extended to embedded positions by design review: fs.write `content` args
 * are templates, and models naturally embed refs in prose). Bound values
 * render compactly: scalars verbatim, objects/arrays as one-line JSON.
 *
 * Missing tokens are pushed to `missing` — the caller's post-walk throw
 * surfaces them with the full report. Strings without tokens return as-is.
 */
function interpolateEmbeddedRefs(
  text: string,
  results: ReadonlyMap<string, StepResultValue>,
  report: BindingReportEntry[],
  missing: BindingReportEntry[],
): string {
  const tokens = [...text.matchAll(EMBEDDED_REF)].map((m) => m[0]!);
  if (tokens.length === 0) return text;
  let out = text;
  for (const token of tokens) {
    const parsed = parseRefToken(token);
    if (!parsed) continue; // SAFETY: EMBEDDED_REF shape guarantees parse; belt+braces
    const envelope = results.get(parsed.step);
    const bound = envelope === undefined ? undefined : getPath(envelope, parsed.path);
    if (bound === undefined) {
      const entry: BindingReportEntry = {
        ref: token,
        status: "missing",
        reason: describeMissingRef(token, parsed, results),
      };
      report.push(entry);
      missing.push(entry);
      continue;
    }
    report.push({ ref: token, status: "bound", resolvedTo: describeBoundValue(bound) });
    out = out.split(token).join(renderBoundValue(bound));
  }
  return out;
}

/** Render a bound value for interpolation inside template text. */
function renderBoundValue(bound: unknown): string {
  if (bound === null || bound === undefined) return "";
  if (typeof bound === "string") return bound;
  if (typeof bound === "number" || typeof bound === "boolean") return String(bound);
  return oneLineDigest(stableStringify(bound), 400);
}

/**
 * Collect the binding report for a step WITHOUT resolving (or throwing).
 *
 * Used by plan pre-flight inspection and by the step handler after a
 * {@link BindingError} to reconstruct the report for the
 * `step.binding_resolved` event: when `resolveArgs` throws, the report is
 * attached to `error.details.report` — this helper re-derives it from the
 * same inputs when only the error message survived.
 *
 * @param args - the step's args.
 * @param results - completed step results keyed by step id.
 * @returns the report plus the would-be resolution; never throws.
 */
export function inspectBindings(
  args: Readonly<Record<string, unknown>>,
  results: ReadonlyMap<string, StepResultValue>,
): ResolvedArgs {
  try {
    return resolveArgs(args, results);
  } catch (error) {
    if (error instanceof BindingError && Array.isArray(error.details["report"])) {
      // SAFETY: resolveArgs attaches BindingReportEntry[] under details.report.
      const report = error.details["report"] as BindingReportEntry[];
      const missing = report.filter((entry) => entry.status === "missing");
      return { value: {}, report, missing };
    }
    return { value: {}, report: [], missing: [] };
  }
}

/**
 * Extract the binding report from a {@link BindingError} thrown by
 * {@link resolveArgs}. Returns an empty report when the error carries none
 * (defensive — the executor still emits a well-formed event).
 *
 * @param error - the caught error.
 * @returns the report rows attached at throw time.
 */
export function reportFromError(error: unknown): BindingReportEntry[] {
  if (error instanceof BindingError && Array.isArray(error.details["report"])) {
    // SAFETY: attached by resolveArgs above; shape checked at construction.
    return error.details["report"] as BindingReportEntry[];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Value description
// ---------------------------------------------------------------------------

/** Max chars of a scalar's `resolvedTo` description. */
const RESOLVED_TO_MAX = 80;

/**
 * Describe a bound value for the binding report — compact, deterministic,
 * secret-safe enough for an INFO event (values are already redacted upstream
 * of the result envelope; we still never emit large blobs).
 *
 * Scalars render as JSON literals (clipped); containers render as a stable
 * fingerprint so byte-identical values describe identically across machines
 * (CONVENTIONS §4).
 *
 * @param value - the bound value.
 * @returns short human-readable description.
 */
export function describeBoundValue(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string") {
    const literal = JSON.stringify(value) ?? String(value);
    return oneLineDigest(literal, RESOLVED_TO_MAX);
  }
  if (t === "number" || t === "boolean" || t === "bigint") {
    return String(value);
  }
  if (t === "undefined") return "undefined";
  // Containers (objects, arrays): fingerprint, never the body.
  return `object#${contentFingerprint(stableStringify(value))}`;
}

/**
 * List every ref token appearing anywhere in an args tree, resolved or not.
 * Deterministic walk order. Useful for plan validation
 * ("which steps must complete before this one can bind?").
 *
 * @param args - args tree to scan.
 * @returns unique ref tokens in first-appearance order (`$$` escapes excluded).
 */
export function listRefTokens(args: Readonly<Record<string, unknown>>): string[] {
  const seen = new Set<string>();
  deepTransform(args, (leaf) => {
    if (typeof leaf === "string" && leaf.startsWith("$") && !leaf.startsWith("$$") && isRefToken(leaf)) {
      seen.add(leaf);
    }
    return leaf;
  });
  return [...seen];
}

// ---------------------------------------------------------------------------
// Pre-flight inspection (scheduler diagnostics)
// ---------------------------------------------------------------------------

/** One step's pre-flight binding forecast. */
export interface PreflightStep {
  stepId: string;
  /** Refs this step's args contain (unique, walk order). */
  refs: string[];
  /** Refs bindable RIGHT NOW (producing step has a result with that path). */
  bindable: string[];
  /** Refs not bindable yet, each with the blocking step id. */
  blocked: Array<{ ref: string; blockedBy: string }>;
}

/** Outcome of {@link preflightBindings}. */
export interface PreflightReport {
  steps: PreflightStep[];
  /** True when every non-terminal step's refs are bindable or blocked only
   * by steps that are still pending (i.e. the DAG can make progress). */
  progressPossible: boolean;
}

/**
 * Forecast `$ref` bindability across a whole plan — the scheduler's deadlock
 * diagnostic. For every step that has not settled, list its refs, which are
 * bindable against the CURRENT results map, and which producing step blocks
 * the rest. A plan where no step has all-nullable blockers and nothing is
 * bindable is dead (a producer failed or was skipped without a result) — the
 * runner surfaces exactly this as its deadlock reason instead of spinning.
 *
 * Pure: reads the plan + results, emits nothing, throws nothing.
 *
 * @param plan - the plan revision to inspect.
 * @param results - completed step results (the binding source).
 * @returns the per-step forecast plus a progress verdict.
 *
 * @example
 * ```ts
 * const report = preflightBindings(plan, results);
 * if (!report.progressPossible) {
 *   const dead = report.steps.filter((s) => s.blocked.length > 0 && s.bindable.length === 0);
 *   // surface dead.map((s) => s.stepId) to the replanner
 * }
 * ```
 */
export function preflightBindings(
  plan: Readonly<{ steps: ReadonlyArray<{ id: string; args: Record<string, unknown>; status: string }> }>,
  results: ReadonlyMap<string, StepResultValue>,
): PreflightReport {
  const steps: PreflightStep[] = [];

  for (const step of plan.steps) {
    if (step.status === "done" || step.status === "failed" || step.status === "skipped") continue;
    const refs = listRefTokens(step.args);
    if (refs.length === 0) {
      steps.push({ stepId: step.id, refs: [], bindable: [], blocked: [] });
      continue;
    }
    const bindable: string[] = [];
    const blocked: PreflightStep["blocked"] = [];
    for (const ref of refs) {
      const parsed = parseRefToken(ref);
      if (!parsed) {
        blocked.push({ ref, blockedBy: "(malformed ref)" });
        continue;
      }
      const envelope = results.get(parsed.step);
      if (envelope === undefined) {
        blocked.push({ ref, blockedBy: parsed.step });
        continue;
      }
      if (getPath(envelope, parsed.path) === undefined) {
        blocked.push({ ref, blockedBy: parsed.step });
        continue;
      }
      bindable.push(ref);
    }
    steps.push({ stepId: step.id, refs, bindable, blocked });
  }

  const progressPossible = steps.some((step) => step.blocked.length === 0);
  return { steps, progressPossible };
}
