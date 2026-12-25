/**
 * SelfImpulse position mapping.
 *
 * Co-THINK's five surfaces correspond to places the SelfImpulse shell already
 * has. The mapping is data, not convention, so both apps agree on what
 * "continue in SelfImpulse" means.
 */

import type { SurfaceId } from "@co-think/contracts";

export type SelfImpulseRoute = "home" | "tasks" | "task" | "files" | "enterprise" | "appearance";

export interface PositionMapping {
  readonly surface: SurfaceId;
  readonly label: string;
  readonly selfimpulseRoute: SelfImpulseRoute;
  readonly selfimpulseMode: "chat" | "cowork";
  /** The part of the SelfImpulse surface a handoff should focus. */
  readonly focus: string;
}

export const SURFACE_POSITIONS: Readonly<Record<SurfaceId, PositionMapping>> = {
  home: {
    surface: "home",
    label: "Home",
    selfimpulseRoute: "home",
    selfimpulseMode: "chat",
    focus: "attention inbox and today's goals",
  },
  conversation: {
    surface: "conversation",
    label: "Conversation",
    selfimpulseRoute: "task",
    selfimpulseMode: "chat",
    focus: "the active session transcript",
  },
  plan: {
    surface: "plan",
    label: "Plan",
    selfimpulseRoute: "task",
    selfimpulseMode: "cowork",
    focus: "the plan inspector and step states",
  },
  activity: {
    surface: "activity",
    label: "Activity",
    selfimpulseRoute: "task",
    selfimpulseMode: "cowork",
    focus: "receipts, artifacts and approvals",
  },
  controls: {
    surface: "controls",
    label: "Controls",
    selfimpulseRoute: "appearance",
    selfimpulseMode: "chat",
    focus: "permissions, providers and retention",
  },
};

export function mappingFor(surface: SurfaceId): PositionMapping {
  return SURFACE_POSITIONS[surface];
}

export function validSurface(value: unknown): value is SurfaceId {
  return value === "home" || value === "conversation" || value === "plan" || value === "activity" || value === "controls";
}
