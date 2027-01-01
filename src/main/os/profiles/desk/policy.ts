/**
 * SelfImpulse OS — profiles/desk/policy
 *
 * The Desk profile's policy posture: which tools exist for this agent (the
 * allow list — unknown tools do not exist), the merged name → level view
 * (seed + supplement), and the structurally sealed names the profile never
 * exposes. Single source of truth: `tools/desk` owns the rows, this module
 * only reads them.
 */

import { DESK_POLICY_SEED } from "@/main/os/policy/registry";
import type { PolicyLevel } from "@/main/os/policy/types";
import type { ToolPolicyTable } from "@/main/os/policy/engine";
import { DESK_TOOLS, DESK_POLICY_SUPPLEMENT } from "@/main/os/tools/desk";

/** Tools the Desk agent is allowed to see — every registered Desk tool. */
export const DESK_TOOL_ALLOW_LIST: readonly string[] = DESK_TOOLS.map((tool) => tool.name);

/** Names structurally sealed at 'never' — never exposed to the model. */
export const DESK_SEALED_TOOLS: readonly string[] = ["self_permission_edit", "audit_log_edit"];

/** The merged policy view: curated seed rows + the supplement rows. */
export const DESK_TOOL_LEVELS: Readonly<Record<string, PolicyLevel>> = {
  ...Object.fromEntries(
    Object.entries(DESK_POLICY_SEED).map(([name, row]) => [name, row.level] as const)
  ),
  ...Object.fromEntries(
    Object.entries(DESK_POLICY_SUPPLEMENT).map(([name, row]) => [name, row.level] as const)
  ),
};

/** The merged policy table (seed + supplement) for engine construction. */
export const DESK_PROFILE_POLICY_TABLE: ToolPolicyTable = {
  ...DESK_POLICY_SEED,
  ...DESK_POLICY_SUPPLEMENT,
};

/** Level lookup for one tool name ('never' when unknown — default deny). */
export function deskLevelOf(name: string): PolicyLevel {
  return DESK_TOOL_LEVELS[name] ?? "never";
}
