/**
 * SelfImpulse OS — tools/home/crisis
 *
 * crisis_resources (seed row: free) — the tool the persona and the loop reach
 * for the moment a conversation turns dangerous. The resource list is the
 * single source of truth defined by the safety layer
 * (`model/sim/crisis.ts`); this tool only surfaces it and writes NOTHING:
 * crisis moments are never persisted, never summarised beyond this
 * content-free action, and every other tool waits.
 */

import { z } from "zod";
import type { ToolDef } from "@/main/os/tools/types";
import { CRISIS_RESOURCES } from "@/main/os/model/sim/crisis";
import { guarded, previewOf } from "./support";

/** Input accepted by crisis_resources (none required; context is ignored). */
const crisisInput = z
  .object({
    /** Optional context flag — deliberately ignored, never stored. */
    context: z.string().max(2000).optional(),
  })
  .passthrough();

/** Args type for crisis_resources. */
export type CrisisArgs = z.infer<typeof crisisInput>;

/**
 * crisis_resources — put real help lines in front of the user. Reads nothing,
 * writes nothing; reminders, jokes and everything else stop until the
 * moment has passed.
 */
export const crisisResources: ToolDef<CrisisArgs> = {
  name: "crisis_resources",
  title: "Show crisis resources",
  description:
    "Show real crisis lines and emergency guidance — for moments about self-harm, abuse or a medical " +
    "emergency. Everything else can wait; nothing is written.",
  space: "home",
  level: "free",
  reversible: true,
  input: crisisInput,
  preview() {
    return previewOf("Show crisis helplines and emergency guidance", {
      dataDestination: "nowhere — the list returns in the reply",
    });
  },
  async run() {
    return guarded(async () => ({
      ok: true,
      summary: "Crisis resources are ready — everything else can wait.",
      data: { resources: CRISIS_RESOURCES },
      notes: [
        "No other tools while a crisis is active; no reminders, no jokes, no diagnosis.",
        "Nothing about this moment is written anywhere.",
      ],
    }));
  },
};

/** All crisis-domain tools (see tools/home/index.ts for the barrel). */
export const CRISIS_TOOLS: readonly ToolDef[] = [crisisResources];
