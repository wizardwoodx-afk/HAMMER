/* ============================================================================
   SESSION INSPECTOR — MCP & skill entries for the plugboard
   ----------------------------------------------------------------------------
   Pure derivation over the workspace's real registries: saved MCP servers
   (with their live status and tool count) and installed skills. Connector
   toolkits are not MCP servers and stay in the Connectors module.
   ========================================================================= */

import type { McpServerConfig, McpServerStatus } from "@shared/types";
import type { OsAgent, OsSkill } from "@/lib/types/selfimpulse";
import type { SkillEntry } from "./mcps-skills-view";

/** The fields the plugboard actually reads (full records satisfy these). */
type SkillLike = Pick<OsSkill, "id" | "slug" | "name" | "description" | "official">;
type AgentLike = Pick<OsAgent, "name" | "skills">;

export function mcpStatusLabel(
  server: McpServerConfig,
  live: McpServerStatus | undefined,
): string {
  if (live?.status === "ready") return "connected";
  if (live?.status === "error") return "error";
  if (live?.status === "starting") return "starting";
  if (live?.status === "stopped") return server.enabled ? "disconnected" : "paused";
  return server.enabled ? "enabled" : "paused";
}

/**
 * Saved MCP servers first (name, endpoint, live status, tool count), then the
 * first four installed skills. Every meta label is a real backend value (live
 * status, tool count, bundle origin, or the agent that declares the skill
 * slug) — no event counters or version strings are invented. A glance, not a
 * directory.
 */
export function deriveSkillEntries(
  skills: SkillLike[],
  agents: AgentLike[],
  mcpServers: McpServerConfig[],
  mcpStatuses: ReadonlyMap<string, McpServerStatus>,
): SkillEntry[] {
  const mcps: SkillEntry[] = mcpServers.slice(0, 4).map((server) => {
    const live = mcpStatuses.get(server.id);
    const remote = server.transport === "http" || server.transport === "sse";
    const detail = remote
      ? (server.url ?? "no endpoint URL")
      : [server.command, ...server.args].filter(Boolean).join(" ");
    const toolCount = live?.tools.length ?? 0;
    return {
      id: `mcp:${server.id}`,
      name: server.name || server.id,
      kind: "mcp",
      detail,
      meta: [mcpStatusLabel(server, live), toolCount > 0 ? `${toolCount} tools` : ""]
        .filter(Boolean)
        .join(" · "),
      enabled: live ? live.status === "ready" : server.enabled,
    };
  });

  const skillEntries: SkillEntry[] = skills.slice(0, 4).map((skill) => {
    const owner = agents.find((a) => a.skills.includes(skill.slug));
    return {
      id: skill.id,
      name: skill.name,
      kind: "skill",
      detail: skill.description,
      meta: owner ? `agent: ${owner.name}` : skill.official ? "bundled" : "",
      enabled: true,
    };
  });

  return [...mcps, ...skillEntries].slice(0, 8);
}
