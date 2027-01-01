"use client";

import { AgentAvatar as GlyphAvatar } from "@/components/os/primitives";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { AgentAvatar } from "../agents/agent-avatar";
import { faceForName, writeFace } from "../agents/faces/spec";
import {
  colourAtIndex,
  colourForRegistryHue,
  shapeForGlyph,
  shapeForSeed,
} from "../agents/agent-avatar-data";
import { registryTeammate, useRegistryTeammate } from "./local-agent";

/* ============================================================================
   SESSION MODULE — the agent face
   ----------------------------------------------------------------------------
   One identity mark for every place a session names its agent (the header
   meta line, the composer's agent key, the empty state, a turn's header):
   the agents module's Blobatar face, seeded by the agent's own id, wearing
   the resolved mineral colour and silhouette. The primitive initials chip is
   kept only as the honest fallback for an identity that has no id, slug or
   name to seed a face with - never as the default.
   ========================================================================= */

/** The seed a face grows from: the agent's id, then its slug, then its name. */
export function agentFaceSeed(agent: Pick<OsAgent, "id" | "slug" | "name">): string {
  return agent.id?.trim() || agent.slug?.trim() || agent.name?.trim() || "";
}

/** The colour an agent wears: the registry accent resolved to its mineral tone. */
export function agentFaceColour(agent: Pick<OsAgent, "accentIndex">): string {
  return colourAtIndex(agent.accentIndex).id;
}

/**
 * The colour and shape to draw. An agent the person made has both stored, and
 * the sidebar draws those; drawing a seeded guess here gave one agent two
 * different faces.
 */
export function agentFaceLook(
  agent: Pick<OsAgent, "id" | "slug" | "name" | "accentIndex">,
): { colour: string; shape: string } {
  const stored = registryTeammate(agent.id);
  if (stored) {
    return {
      colour: colourForRegistryHue(stored.avatarHue).id,
      shape: shapeForGlyph(stored.avatarGlyph),
    };
  }
  return { colour: agentFaceColour(agent), shape: shapeForSeed(agentFaceSeed(agent)) };
}

/** The same look, drawn again once the registry has answered. */
export function useAgentFaceLook(agent: Parameters<typeof agentFaceLook>[0]) {
  useRegistryTeammate(agent.id);
  return agentFaceLook(agent);
}

/** The primitive chip's size ladder, for the no-identity fallback only. */
function glyphSize(size: number): "xs" | "sm" | "md" | "lg" | "xl" {
  if (size <= 18) return "xs";
  if (size <= 24) return "sm";
  if (size <= 32) return "md";
  if (size <= 44) return "lg";
  return "xl";
}

export interface AgentFaceProps {
  agent: OsAgent;
  /** One of AGENT_AVATAR_SIZES in the product (18 · 24 · 30 · 44 · 64). */
  size?: number;
  /** Accessible name; omitted means decorative (the name sits beside it). */
  label?: string;
  className?: string;
}

export function AgentFace({ agent, size = 24, label, className }: AgentFaceProps) {
  /* the registry answers after the first paint: draw again when it does */
  const stored = useRegistryTeammate(agent.id);
  const seed = agentFaceSeed(agent);
  if (!seed) {
    /* genuinely no identity to grow a face from: the initials chip stands in,
       carrying whatever the caller does know (a glyph or the name's first). */
    const glyph = agent.glyph?.trim() || agent.name?.trim().slice(0, 1).toUpperCase() || "?";
    return (
      <GlyphAvatar
        glyph={glyph}
        name={agent.name || "Agent"}
        accentIndex={agent.accentIndex}
        size={glyphSize(size)}
        className={className}
      />
    );
  }
  const look = agentFaceLook(agent);
  const face =
    stored?.avatarFace ||
    (agent as { avatarFace?: string; face?: string }).avatarFace ||
    (agent as { face?: string }).face ||
    (agent.name ? writeFace(faceForName(agent.name), true) : undefined);
  return (
    <AgentAvatar
      size={size}
      seed={seed}
      shape={look.shape}
      colour={look.colour}
      face={face}
      label={label}
      className={className}
    />
  );
}
