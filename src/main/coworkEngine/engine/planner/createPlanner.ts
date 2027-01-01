// planner/createPlanner.ts — factory wiring planner defaults.

/**
 * The planner factory: wires defaults for everything the caller does not
 * inject, validates what it cannot default, and returns a ready
 * {@link Planner}.
 *
 * Defaults wired here:
 *
 * - `clock` — an ISO wall clock. The engine's determinism rule (never call
 *   `Date.now()` inline) still holds for the planner core: the default is
 *   injected HERE, at the composition boundary, exactly like the default
 *   random source in `shared/randomSource.ts`. Replays and tests inject a
 *   fixed clock through the same parameter.
 * - `events` — a no-op sink (`{}`); the runtime injects the ledger-backed
 *   sink for auditable runs.
 * - `policyCheck` — a permissive check (zero violations). Production always
 *   injects the governance engine's check; the permissive default keeps the
 *   planner usable in tests and degraded modes (the permission gate at
 *   execution time still applies regardless).
 * - `registry` — NOT defaulted (there is no meaningful empty-tool registry
 *   here); planning without a registry is degraded but functional: the
 *   prompt says "no tools registered" and validation skips tool checks.
 */

import type { IGateway } from "../shared/gateway";
import type { ToolRegistry } from "../shared/tool";
import { ValidationError } from "../shared/errors";
import { Planner } from "./generate";
import type { PlannerDeps, PlannerEvents, PlanPolicyCheck } from "./types";

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/**
 * Default wall clock: ISO timestamp from the platform clock. Injected at
 * the composition boundary (this factory) so the planner core stays
 * clock-free and replayable; mirrors the `shared/randomSource.ts` precedent
 * for boundary defaults.
 *
 * @returns the current time as an ISO 8601 string.
 */
export function defaultPlannerClock(): string {
  return new Date().toISOString();
}

/**
 * The permissive policy pre-check: every plan passes. Used as the factory
 * default so the planner works without governance wiring; the governance
 * module injects the real check in production.
 */
export const permissivePolicyCheck: PlanPolicyCheck = {
  evaluate(): { violations: [] } {
    return { violations: [] };
  },
};

/**
 * A no-op event sink. Callbacks are optional on {@link PlannerEvents}, so
 * the empty object IS a valid sink — this named constant makes the intent
 * explicit at call sites.
 */
export const noOpPlannerEvents: PlannerEvents = {};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Everything `createPlanner` accepts: the gateway is required; every other
 * capability is optional and defaulted (see module doc).
 */
export interface CreatePlannerInit {
  /** The model gateway port — the one thing that cannot be defaulted. */
  gateway: IGateway;
  /** Ledger-backed event sink; defaults to {@link noOpPlannerEvents}. */
  events?: PlannerEvents;
  /** Injectable clock (ISO string); defaults to {@link defaultPlannerClock}. */
  clock?: () => string;
  /** Tool registry for prompts + validation; optional (degraded without). */
  registry?: ToolRegistry;
  /** Policy pre-check; defaults to {@link permissivePolicyCheck}. */
  policyCheck?: PlanPolicyCheck;
}

/**
 * Create a {@link Planner} with defaults wired.
 *
 * @param init - gateway (required) plus any optional capabilities.
 * @returns a ready planner instance.
 * @throws {ValidationError} when `init` is malformed or the gateway is
 *   missing/not a callable port — wiring errors are programmer errors.
 * @example
 * ```ts
 * const planner = createPlanner({ gateway, registry, events: ledgerSink });
 * ```
 */
export function createPlanner(init: CreatePlannerInit): Planner {
  if (init === null || typeof init !== "object") {
    throw new ValidationError("planner.bad_init", "createPlanner requires an init object");
  }
  if (
    init.gateway === null ||
    typeof init.gateway !== "object" ||
    typeof init.gateway.call !== "function"
  ) {
    throw new ValidationError(
      "planner.bad_init",
      "createPlanner requires a gateway implementing IGateway (with call())",
    );
  }

  const deps: PlannerDeps = {
    gateway: init.gateway,
    events: init.events ?? noOpPlannerEvents,
    clock: init.clock ?? defaultPlannerClock,
    registry: init.registry,
    policyCheck: init.policyCheck ?? permissivePolicyCheck,
  };
  return new Planner(deps);
}
