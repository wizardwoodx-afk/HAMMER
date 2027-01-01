/**
 * SelfImpulse OS — profiles/desk/profile
 *
 * The Desk space profile as a typed runtime object: presentation identity,
 * the system prompt (prompt.ts), the memory rules (memory.ts), the tool
 * allow list (policy.ts) and the voice. This is the single source of truth
 * a Desk runtime loads at boot — no prompt strings in routes.
 */

import { DESK_SYSTEM_PROMPT } from "./prompt";
import { DESK_MEMORY_RULES, type DeskMemoryRules } from "./memory";
import { DESK_TOOL_ALLOW_LIST } from "./policy";

/** The Desk agent's voice register (drives reply shaping in the model layer). */
export type DeskVoice = "direct";

/** The full Desk profile. */
export interface DeskProfile {
  readonly space: "desk";
  readonly label: string;
  readonly tagline: string;
  readonly systemPrompt: string;
  readonly memoryRules: DeskMemoryRules;
  /** Every tool this agent may see (unknown tools do not exist). */
  readonly toolAllowList: readonly string[];
  readonly voice: DeskVoice;
}

/** The Desk profile — work execution engine, direct voice, sealed from Home. */
export const DESK_PROFILE: DeskProfile = {
  space: "desk",
  label: "Desk",
  tagline: "Your work execution engine",
  systemPrompt: DESK_SYSTEM_PROMPT,
  memoryRules: DESK_MEMORY_RULES,
  toolAllowList: DESK_TOOL_ALLOW_LIST,
  voice: "direct",
};
