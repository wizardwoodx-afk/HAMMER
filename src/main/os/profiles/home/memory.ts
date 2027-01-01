/**
 * SelfImpulse OS — profiles/home/memory
 *
 * The Home space's memory configuration as typed constants: which memory
 * families Home may propose, the consent/off-record product laws, and the
 * TTL policy for derived (connector) data. These mirror the rules the
 * memory service enforces in code; the profile re-states them so the
 * context builder, the memory screen and the seeds agree on one shape.
 */

import type { MemoryType } from "@/main/os/schemas/shared";

/** Memory families Home is allowed to remember. */
export const HOME_MEMORY_TYPES: readonly MemoryType[] = [
  "people",
  "life_fact",
  "sensitive",
  "record",
  "moment",
  "preference",
] as const;

/** The Home memory configuration (product laws, not prompt guidance). */
export interface HomeMemoryConfig {
  /** Memory families Home may propose; everything else is Desk-side. */
  readonly typesAllowed: readonly MemoryType[];
  /** Sensitive Home data is ask-first (plan §3.5: "Ask before saving"). */
  readonly sensitiveAskFirst: true;
  /** Off-record conversations write nothing — ever. */
  readonly offRecordWritesNothing: true;
  /**
   * TTL for derived (connector) memories in days; null = no derivation
   * TTL configured at the profile level (Home reads nothing derived yet).
   */
  readonly derivedTtlDays: null;
  /** Default recall window offered to the context builder. */
  readonly recallWindow: number;
}

/** The Home memory configuration. */
export const HOME_MEMORY_CONFIG: HomeMemoryConfig = {
  typesAllowed: HOME_MEMORY_TYPES,
  sensitiveAskFirst: true,
  offRecordWritesNothing: true,
  derivedTtlDays: null,
  recallWindow: 8,
};
