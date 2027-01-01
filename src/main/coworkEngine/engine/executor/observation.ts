// Observation hygiene (Spec §3.3 / U1): full output → run store, digest → context.
/**
 * An observation is a tool result recorded once and referenced many times.
 *
 * The contract (Spec §3.1 + §5.1 U1 "restorable compression"):
 * - the FULL result envelope is written to the {@link ArtifactStore} under
 *   `steps/<stepId>/attempt<N>` and referenced by the returned `resultRef`
 *   (the ReWOO trick — bulky values live outside the context);
 * - a COMPACT digest (one line: ok flag, primary-value digest, duration)
 *   is what flows into events and prompts;
 * - `truncated` flags whenever the digest had to clip content, so consumers
 *   know the digest is lossy and the full output is one `fs.read` away.
 *
 * The digest must be DETERMINISTIC (CONVENTIONS §4): the same tool result
 * serializes byte-identically on every machine, via `stableStringify`.
 */

import { clipLines, estimateTokens, oneLineDigest, truncateWithMarker } from "../shared/text";
import { stableStringify } from "../shared/json";
import type { ToolResult } from "../shared/tool";
import type { ArtifactStore } from "../storage/ports";
import { fnvDigest16 } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Inputs for {@link buildObservation}. */
export interface ObservationInputs {
  runId: string;
  stepId: string;
  /** Tool name (or `llm.reason`) — carried into the event payload. */
  tool: string;
  /** 1-based attempt number; artifacts are per-attempt. */
  attempt: number;
  /** The raw tool result envelope. */
  toolResult: ToolResult<unknown>;
  /** Measured duration of the tool call (ms). */
  durationMs: number;
  /** Where the full output is persisted. */
  artifacts: ArtifactStore;
}

/** The built observation — digest + pointer + the payload for the event. */
export interface Observation {
  /** One-line compact digest (the prompt-facing summary). */
  digest: string;
  /** Run-store pointer to the full output; `null` when persistence failed. */
  resultRef: string | null;
  /** The exact full JSON written to the store (already persisted). */
  fullOutput: string;
  /** True when the digest clipped content (Spec §3.3 observation hygiene). */
  truncated: boolean;
  /** The primary result value (binding source; never serialized to events). */
  result: unknown;
  /** Payload matching `step.observation` in the event catalog EXACTLY. */
  payload: ObservationPayload;
}

/** Structural alias of the `step.observation` payload (kept in sync by test). */
export interface ObservationPayload {
  stepId: string;
  tool: string;
  ok: boolean;
  digest: string;
  resultRef: string | null;
  durationMs: number;
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** Max chars of a string primary value inside the digest line. */
const DIGEST_VALUE_MAX_CHARS = 160;
/** Max lines of an object primary value inside the digest line. */
const DIGEST_VALUE_MAX_LINES = 6;
/** Overall digest line ceiling — event payloads stay one line, always. */
const DIGEST_LINE_MAX_CHARS = 400;

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

/**
 * Persist a tool result to the run store and build its compact observation.
 *
 * Behavior:
 * 1. `stableStringify(toolResult)` → the canonical full output (deterministic,
 *    key-sorted — the same result is byte-identical everywhere).
 * 2. `artifacts.write(runId, "steps/<stepId>/attempt<N>", full)` — the ref
 *    from the written record becomes `resultRef`. Persistence failure is an
 *    operational condition, NOT a step failure: the observation degrades to
 *    `resultRef: null` with a `persist:failed` note in the digest, and the
 *    step proceeds (checks may still pass; the replanner sees the note).
 * 3. The digest line is composed of the ok flag, a one-line rendering of the
 *    primary value (string → `oneLineDigest`+clip; object → stable JSON
 *    clipped by lines; error → code + message), and the duration.
 *
 * @param inputs - see {@link ObservationInputs}.
 * @returns the observation (never throws — persistence errors are captured
 *   into `resultRef: null` + a digest note).
 *
 * @example
 * ```ts
 * const obs = await buildObservation({
 *   ...deps, stepId: "s3", tool: "fs.read", attempt: 1, durationMs: 12,
 *   artifacts: deps.artifacts,
 *   toolResult: { ok: true, result: { path: "a.ts", content: "…" } },
 * });
 * await events["step.observation"](obs.payload);
 * ```
 */
export async function buildObservation(inputs: ObservationInputs): Promise<Observation> {
  const { stepId, tool, toolResult, durationMs } = inputs;

  const fullOutput = stableStringify(toolResult);
  const resultRef = await persistFullOutput(inputs, fullOutput);

  const primary = digestPrimaryValue(toolResult, resultRef);
  const errorNote = toolResult.ok ? null : digestErrorNote(toolResult);
  const persistNote = resultRef === null ? "persist:failed" : null;

  const parts = [
    toolResult.ok ? "ok" : "FAILED",
    primary,
    errorNote,
    persistNote,
    `${durationMs}ms`,
  ].filter((part): part is string => part !== null);

  let digest = parts.join(" · ");
  let truncated = toolResult.meta?.truncated === true;
  if (digest.length > DIGEST_LINE_MAX_CHARS) {
    const clipped = truncateWithMarker(digest, DIGEST_LINE_MAX_CHARS, resultRef ?? "run store");
    digest = clipped.text.replace(/\s+/g, " ");
    truncated = true;
  }

  return {
    digest,
    resultRef,
    fullOutput,
    truncated,
    result: toolResult.result,
    payload: {
      stepId,
      tool,
      ok: toolResult.ok,
      digest,
      resultRef,
      durationMs,
      truncated,
    },
  };
}

/** Artifact key for one attempt's full output (Spec §5.1 scratchpad layout). */
export function attemptArtifactKey(stepId: string, attempt: number): string {
  return `steps/${stepId}/attempt${attempt}`;
}

/**
 * Write the full output to the artifact store; `null` on any failure.
 *
 * WHY not throw: observation persistence is telemetry-adjacent — a broken
 * store must not fail an otherwise-successful step (Spec §4 error policy:
 * operational failures are values). The `persist:failed` digest note keeps
 * the loss visible to the replanner and the trace console.
 */
async function persistFullOutput(inputs: ObservationInputs, fullOutput: string): Promise<string | null> {
  const key = attemptArtifactKey(inputs.stepId, inputs.attempt);
  try {
    const record = await inputs.artifacts.write(inputs.runId, key, fullOutput);
    return record.ref;
  } catch {
    return null;
  }
}

/**
 * Deterministic ref format for an artifact when only run + key are known
 * (used by resume paths that must address an observation without re-reading
 * the store): `<runId>/<key>`. Matches the storage adapters' composite ref.
 *
 * @param runId - the owning run.
 * @param key - the artifact key inside the run.
 * @returns the stable ref string.
 */
export function artifactRefFor(runId: string, key: string): string {
  return `${runId}/${key}`;
}

// ---------------------------------------------------------------------------
// Digest rendering
// ---------------------------------------------------------------------------

/**
 * Render the primary result value for the digest line.
 *
 * - `undefined` result → `no result` (e.g. fire-and-forget tools);
 * - strings → whitespace-collapsed one-liner (Spec §3.3: one-line digest),
 *   with an explicit pointer when clipped;
 * - objects/arrays → stable JSON clipped to a few lines (keys sorted —
 *   deterministic digest for the same content);
 * - numbers/booleans → literal.
 *
 * @param toolResult - the envelope whose `result` is rendered.
 * @param resultRef - pointer appended when clipping happened (pointer, not
 *   the blob — Spec §3.3).
 * @returns the rendered fragment, always single-line.
 */
function digestPrimaryValue(toolResult: ToolResult<unknown>, resultRef: string | null): string {
  const value = toolResult.result;
  if (value === undefined) return "no result";
  if (value === null) return "null";

  // Direct typeof checks so TypeScript narrows `value` per branch (an
  // intermediate `const t = typeof value` would lose the narrowing).
  if (typeof value === "string") {
    if (value.length > DIGEST_VALUE_MAX_CHARS) {
      const collapsed = oneLineDigest(value, DIGEST_VALUE_MAX_CHARS);
      return `${collapsed} … (full: ${resultRef ?? "unpersisted"})`;
    }
    return oneLineDigest(value, DIGEST_VALUE_MAX_CHARS);
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return "non-serializable result";
  }

  // Container: stable JSON, clipped by lines, marker points at the store.
  const stable = stableStringify(value);
  const clipped = clipLines(stable, DIGEST_VALUE_MAX_LINES, resultRef ?? undefined);
  return clipped.text.replace(/\s+/g, " ").trim();
}

/**
 * Render the structured error of a failed tool result for the digest line:
 * `error <code>: <message>` with the message one-lined.
 *
 * @param toolResult - a failed envelope (`ok === false`).
 * @returns the rendered fragment.
 */
function digestErrorNote(toolResult: ToolResult<unknown>): string {
  const error = toolResult.error;
  if (!error) return "error: (no error payload)";
  const message = oneLineDigest(error.message, 120);
  return `error ${error.code}: ${message}`;
}

/**
 * Content digest of an observation's full output — used by `diff_reviewed`
 * checks and change detection. Deterministic FNV-16 (see {@link fnvDigest16});
 * NOT cryptographic — tamper-evidence comes from the ledger hash chain.
 *
 * @param fullOutput - the stable-stringified envelope.
 * @returns 16-char hex digest.
 */
export function observationDigest(fullOutput: string): string {
  return fnvDigest16(fullOutput);
}

// ---------------------------------------------------------------------------
// Prompt-facing previews (context budget)
// ---------------------------------------------------------------------------

/** Token-cost picture of an observation for the context budget (U5). */
export interface ObservationCost {
  /** Token estimate of the digest line (what enters the prompt tail). */
  digestTokens: number;
  /** Token estimate of the full output (what a re-read would cost). */
  fullOutputTokens: number;
  /** Compression ratio digest/full, rounded to 3 decimals; >1 means the
   * digest is MORE expensive (tiny outputs) — callers keep the full value. */
  ratio: number;
}

/**
 * Estimate the token cost of an observation (Spec §5.1 U1: "restorable
 * compression" only pays when the stub is much cheaper than the blob). The
 * context engine consults this before deciding between digest-only and
 * re-read strategies.
 *
 * @param observation - the observation to price.
 * @returns token estimates for digest vs full output.
 */
export function observationCost(observation: Observation): ObservationCost {
  const digestTokens = estimateTokens(observation.digest);
  const fullOutputTokens = estimateTokens(observation.fullOutput);
  return {
    digestTokens,
    fullOutputTokens,
    ratio: fullOutputTokens === 0 ? 1 : Math.round((digestTokens / fullOutputTokens) * 1000) / 1000,
  };
}

/**
 * Short prompt-facing preview of an observation's primary value — the
 * context engine's "key figures" line under the digest. Falls back to the
 * digest when the primary value is not a string/object worth quoting.
 *
 * @param observation - the observation to preview.
 * @param maxChars - preview ceiling (default 120).
 * @returns single-line preview (possibly empty).
 */
export function shortResultPreview(observation: Observation, maxChars = 120): string {
  const value = observation.result;
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return oneLineDigest(value, maxChars);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const stable = stableStringify(value);
  return oneLineDigest(stable, maxChars);
}
