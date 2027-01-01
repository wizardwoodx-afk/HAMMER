/**
 * SelfImpulse OS — profiles/home/profile
 *
 * The Home space's runtime profile as typed constants — the YAML-profile
 * equivalent the contract asks for, with the TS modules as the single
 * source of truth: system prompt, memory rules, the full tool allow list
 * (derived from the Home tool suite itself, so it can never drift) and the
 * presentation identity from the kernel's SPACE_PROFILES.
 */

import { SPACE_PROFILES } from "@/main/os/kernel/space";
import { HOME_TOOLS } from "@/main/os/tools/home";
import { HOME_SYSTEM_PROMPT } from "./prompt";
import { HOME_MEMORY_CONFIG, type HomeMemoryConfig } from "./memory";
import { HOME_POLICY_OVERRIDES, type PolicyOverrides } from "./policy";

/** The Home space's runtime profile. */
export interface HomeProfile {
  /** The space this profile boots. */
  readonly space: "home";
  /** Presentation label ("Home"). */
  readonly label: string;
  /** Presentation tagline ("Your private life engine"). */
  readonly tagline: string;
  /** First-person launcher promise. */
  readonly promise: string;
  /** The system prompt for the Home runtime. */
  readonly systemPrompt: string;
  /** Memory product laws (mirrors the memory service's enforced rules). */
  readonly memoryRules: HomeMemoryConfig;
  /** Every Home tool name the runtime may advertise. */
  readonly toolAllowList: readonly string[];
  /** Policy level overrides pinned at the profile level. */
  readonly policyOverrides: PolicyOverrides;
  /** Home speaks in the warm voice. */
  readonly voice: "warm";
  /** Home hides first on screen share (kernel shareHideDefault). */
  readonly shareHideDefault: true;
}

/** The allow list: every Home tool name, sorted, derived — never hand-maintained. */
export const HOME_TOOL_ALLOW_LIST: readonly string[] = HOME_TOOLS.map((tool) => tool.name).sort();

/** The Home space's runtime profile. */
export const HOME_PROFILE: HomeProfile = {
  space: "home",
  label: SPACE_PROFILES.home.label,
  tagline: SPACE_PROFILES.home.tagline,
  promise: SPACE_PROFILES.home.promise,
  systemPrompt: HOME_SYSTEM_PROMPT,
  memoryRules: HOME_MEMORY_CONFIG,
  toolAllowList: HOME_TOOL_ALLOW_LIST,
  policyOverrides: HOME_POLICY_OVERRIDES,
  voice: "warm",
  shareHideDefault: true,
};

/**
 * The tools.yaml-equivalent for the Home space: a YAML text rendered from
 * the live TS constants (debug/tooling surface only — the constants above
 * remain the single source of truth at runtime).
 */
export const HOME_TOOLS_YAML: string = renderHomeToolsYaml();

/** Render the YAML-equivalent tool manifest from HOME_TOOLS. */
function renderHomeToolsYaml(): string {
  const lines: string[] = ["space: home", "tools:"];
  for (const tool of HOME_TOOLS) {
    lines.push(
      `  - name: ${tool.name}`,
      `    title: ${yamlScalar(tool.title)}`,
      `    level: ${tool.level}`,
      `    reversible: ${tool.reversible}`,
      `    external: ${tool.externalSideEffect ?? false}`,
    );
  }
  return lines.join("\n");
}

/** Minimal YAML scalar quoting for the title strings. */
function yamlScalar(value: string): string {
  return /[:#\n]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}
