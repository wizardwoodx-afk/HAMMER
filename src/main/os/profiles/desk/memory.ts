/**
 * SelfImpulse OS — profiles/desk/memory
 *
 * The Desk memory rules: which memory families exist in the work space, how
 * compartments behave, and the TTL policy for connector-derived data
 * (Google-derived rows expire within 30 days — enforced by the memory
 * service's expiry sweep, configured here).
 */

/** Desk-native memory families (the "what" of work memory). */
export const DESK_MEMORY_TYPES = [
  "client",
  "project",
  "method",
  "technical",
  "open_loop",
] as const;

/** Union of Desk memory family names. */
export type DeskMemoryType = (typeof DESK_MEMORY_TYPES)[number];

/**
 * Desk memory behaviour: work data is NOT ask-first (policy levels gate the
 * writes instead — sensitiveAskFirst is a Home-only rule), and data derived
 * from connectors carries a 30-day TTL so disconnected sources decay.
 */
export interface DeskMemoryRules {
  /** Home asks before saving sensitive data; Desk relies on policy levels. */
  sensitiveAskFirst: boolean;
  /** TTL for connector-sourced (derived) memories, in days. */
  derivedTtlDays: number;
}

/** The Desk memory rules (see the interface doc above). */
export const DESK_MEMORY_RULES: DeskMemoryRules = {
  sensitiveAskFirst: false,
  derivedTtlDays: 30,
};

/**
 * Compartment discipline for Desk memories: every client owns a `cli_…`
 * compartment; project memories live in the owning client's compartment;
 * method/technical/preference rows may be unscoped (visible everywhere in
 * the space); open loops live with their client. Never mix clients.
 */
export const DESK_COMPARTMENT_RULES: Readonly<Record<DeskMemoryType, "client-scoped" | "optional">> = {
  client: "client-scoped",
  project: "client-scoped",
  method: "optional",
  technical: "optional",
  open_loop: "client-scoped",
};
