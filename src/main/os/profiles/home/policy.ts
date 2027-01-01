/**
 * SelfImpulse OS — profiles/home/policy
 *
 * The Home space's policy overrides as a typed map. The curated
 * HOME_POLICY_SEED already encodes the product ladder; this map is the
 * profile-level PINNING of the rows where the product plan (§3.6) names the
 * level explicitly — the runtime applies these on top of the registry so a
 * drifted seed cannot silently soften them. Nothing here widens a level:
 * every override matches or narrows the seed.
 */

import type { PolicyLevel } from "@/main/os/policy/types";

/** A profile-level level-override map: tool name → pinned level. */
export type PolicyOverrides = Readonly<Record<string, PolicyLevel>>;

/** Tool name → pinned level. Unlisted tools inherit the registry row. */
export const HOME_POLICY_OVERRIDES: Readonly<Record<string, PolicyLevel>> = {
  // "Confirm each time: send messages, book, change calendar events" (§3.6).
  message_send: "confirm",
  trip_booking_create: "confirm",
  home_calendar_event_edit: "confirm",
  // "Confirm with unlock: payments" (§3.6).
  payment_initiate: "unlock",
  // Private writes stay notify — gentle by design, never confirmed.
  journal_entry_write: "notify",
  reminder_create: "notify",
  vault_doc_put: "notify",
};

/** Read-only view of the override map entries (for registry application). */
export const HOME_POLICY_OVERRIDE_ENTRIES: readonly (readonly [string, PolicyLevel])[] = Object.entries(
  HOME_POLICY_OVERRIDES,
);
