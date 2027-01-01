// Governance & Security Core — cross-cutting ports and dependency contracts (Spec §3.4 F4).
/**
 * Governance module contracts: the event-emission port, the human-in-the-loop
 * prompt port, and the dependency bundle injected by the composition root.
 *
 * Everything in `governance/` is deny-by-default (Spec §7.6). The module never
 * touches the environment directly: persistence flows through
 * `storage/ports.ts`, crypto and time through `host/types.ts`, and user
 * interaction through the {@link UserPromptPort} defined here.
 *
 * Event payloads are typed by picking entries from `EventPayloadMap`
 * (`events/schema.ts`) so the shapes can NEVER drift from the catalog —
 * if a payload schema changes, this file fails to compile rather than
 * silently emitting malformed events into the hash-chained ledger.
 */

import type { EventPayloadMap } from "../events/schema";
import type { HostCrypto, HostTime } from "../host/types";
import type { PrincipalInfo } from "../shared/run";
import type { PermissionAnswer, PermissionQuestion } from "../shared/tool";
import type { ApprovalStore, PolicyStore, RedactionVaultStore } from "../storage/ports";

// ---------------------------------------------------------------------------
// Governance events port
// ---------------------------------------------------------------------------

/**
 * Callback port through which governance components surface events.
 *
 * Each method corresponds 1:1 to an event in the catalog
 * (`events/schema.ts`); the payload parameter is the catalog's inferred type,
 * so emission sites are compile-time checked against the zod schema that the
 * ledger validates at append time. The engine's composition root bridges
 * these callbacks to the run's `EventLedger`.
 *
 * Semantics: callbacks are synchronous, must not throw to break the caller
 * (emitters wrap calls defensively where a faulty sink must not affect a
 * security decision), and must never receive secret material — payloads carry
 * digests, placeholders and human-readable reasons only.
 */
export interface GovernanceEvents {
  /** A permission question was surfaced to the human (just-in-time prompt). */
  permissionRequested(payload: EventPayloadMap["permission.requested"]): void;
  /** The human answered a permission question. */
  permissionResponded(payload: EventPayloadMap["permission.responded"]): void;
  /** A call was auto-allowed without a prompt (readonly / policy / session rule). */
  permissionAuto(payload: EventPayloadMap["permission.auto"]): void;
  /** A call was denied (policy hard-deny, user denial, or timeout). */
  permissionDenied(payload: EventPayloadMap["permission.denied"]): void;
  /** The policy engine reached a decision for a tool call. */
  policyEvaluated(payload: EventPayloadMap["policy.evaluated"]): void;
  /** The injection detector scored untrusted content at or above the warn threshold. */
  injectionSuspected(payload: EventPayloadMap["injection.suspected"]): void;
  /** A redaction pass replaced secret/PII matches with vault placeholders. */
  redactionApplied(payload: EventPayloadMap["redaction.applied"]): void;
}

/**
 * A {@link GovernanceEvents} implementation where every callback is a no-op.
 *
 * Used as the default when the composition root does not bridge governance
 * events (headless tests, replay sandboxes). Security decisions are NEVER
 * gated on event delivery — the ledger is an observer, not a participant.
 */
export function noopGovernanceEvents(): GovernanceEvents {
  return {
    permissionRequested() {},
    permissionResponded() {},
    permissionAuto() {},
    permissionDenied() {},
    policyEvaluated() {},
    injectionSuspected() {},
    redactionApplied() {},
  };
}

/**
 * Build a {@link GovernanceEvents} from a partial set of callbacks; missing
 * callbacks become no-ops.
 *
 * @param partial - callbacks the caller cares about; may be empty
 * @returns a full port implementation safe to hand to governance components
 * @example
 * ```ts
 * const events = governanceEventsFrom({
 *   permissionDenied: (p) => telemetry.count("gate.denied", p.tool),
 * });
 * ```
 */
export function governanceEventsFrom(partial: Partial<GovernanceEvents>): GovernanceEvents {
  const base = noopGovernanceEvents();
  return { ...base, ...partial };
}

// ---------------------------------------------------------------------------
// Human-in-the-loop prompt port
// ---------------------------------------------------------------------------

/**
 * The surface through which the permission gate asks a human.
 *
 * Implemented by the desktop shell (IPC-backed dialog) or by headless test
 * harnesses. Implementations SHOULD surface the question immediately and
 * resolve once the user answers; the gate enforces its own timeout
 * (default 300 s) and auto-denies when the promise does not settle in time,
 * so implementations never need their own timeout logic.
 *
 * Contract details:
 * - Resolve with an answer whose `questionId` matches the question.
 * - Never reject to mean "user said no" — resolve with `choice: "deny"`.
 * - Rejections are treated as infrastructure failures by the gate and
 *   auto-denied (deny-by-default) with the failure recorded as the reason.
 */
export interface UserPromptPort {
  /** Surface the question and resolve with the human's answer. */
  ask(question: PermissionQuestion): Promise<PermissionAnswer>;
}

// ---------------------------------------------------------------------------
// Principal resolution
// ---------------------------------------------------------------------------

/**
 * Resolves the full {@link PrincipalInfo} (roles/scopes for policy
 * evaluation) for a run.
 *
 * @param runId - the run needing identity resolution
 * @param principal - the opaque principal string from the run config
 *   (e.g. `"local:user"` or an org SSO subject) — provided as a lookup hint
 * @returns the principal info, or a promise of it
 */
export type PrincipalResolver = (
  runId: string,
  principal: string,
) => PrincipalInfo | Promise<PrincipalInfo>;

// ---------------------------------------------------------------------------
// Dependency bundle
// ---------------------------------------------------------------------------

/**
 * Dependencies injected into `createGovernance` (see `governance/index.ts`).
 *
 * All ports are required except the interaction ones: `events` defaults to a
 * no-op sink, `userPrompt` may be absent (headless mode — consult decisions
 * then auto-deny with a clear reason instead of blocking forever), and
 * `principalResolver` may be absent (policies then evaluate against a
 * zero-role, zero-scope principal — the restrictive default).
 */
export interface GovernanceDeps {
  /** Policy documents (org + workspace scopes), upsert/list/remove. */
  policyStore: PolicyStore;
  /** Permission questions and their resolutions (audit trail of asks). */
  approvalStore: ApprovalStore;
  /** Reversible redaction mappings (placeholder → ciphertext). */
  redactionVault: RedactionVaultStore;
  /** Injected crypto: digests, timing-safe compare, base64, randomness. */
  crypto: HostCrypto;
  /** Injected clock: wall time for records, monotonic time for durations. */
  clock: HostTime;
  /** Optional event bridge (defaults to no-op). */
  events?: GovernanceEvents;
  /** Optional user prompt; absent ⇒ consult decisions auto-deny in headless mode. */
  userPrompt?: UserPromptPort;
  /** Optional identity resolver for policy role/scope attributes. */
  principalResolver?: PrincipalResolver;
}

// ---------------------------------------------------------------------------
// Shared decision vocabulary
// ---------------------------------------------------------------------------

/**
 * The three-valued policy verdict (Spec §3.4).
 *
 * - `"allow"` — a matching `permit` rule won; no prompt needed.
 * - `"deny"` — a matching `forbid` rule won; the call is refused, never retried blindly.
 * - `"consult"` — no rule took responsibility (or a `consult` rule matched);
 *   the human prompt is the default fallback. Deny-by-default applies only to
 *   SILENT allows: nothing is silently allowed without a rule or a human.
 */
export type PolicyVerdict = "allow" | "deny" | "consult";

/** Surface a piece of text was redacted on — feeds the `redaction.applied` event. */
export type RedactionSurface = "tool_args" | "observation" | "prompt" | "trace";

/** Where untrusted content came from — feeds injection-detection weighting. */
export type InjectionSource = "tool_output" | "web_content" | "file_content" | "user_message";

/** Action prescribed by the injection detector for a piece of content. */
export type InjectionAction = "pass" | "warn" | "quarantine";
