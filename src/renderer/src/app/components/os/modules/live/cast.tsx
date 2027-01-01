"use client";

/* Who an agent id belongs to: its name and its face, from the same roster the
   sidebar draws. */

import { useMemo } from "react";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWorkRuns, type WorkRun } from "@/lib/work-record";
import { AgentAvatar, type AgentPresence } from "../agents/agent-avatar";
import { shapeForSeed, colourForRegistryHue, fnv1a } from "../agents/agent-avatar-data";
import { agentToRow, mergeAgentRows, teammateToRow, type AgentRowModel } from "../agents/agent-sidebar-row";
import { useTeammates } from "../agents/teammates";

export type Person = Pick<AgentRowModel, "id" | "name" | "colour" | "shape" | "face">;

/** A chat started without choosing anyone. Its own header gives it to the main
 *  agent, so everything else must too. */
const UNASSIGNED = "agent-local";

export function useCast(): { people: readonly Person[]; who: (id: string) => Person } {
  const manifest = useBootData().agents;
  const { teammates } = useTeammates();
  return useMemo(() => {
    const people = mergeAgentRows(manifest.map((agent) => agentToRow(agent)), teammates.map((view) => teammateToRow(view)));
    const byId = new Map<string, Person>(people.map((person) => [person.id, person]));
    /* the same order the chat header goes by */
    const main =
      manifest.find((agent) => agent.isPrimary) ??
      teammates.find((view) => view.isPrimary) ??
      manifest[0] ??
      teammates[0];
    const standIn = main ? byId.get(main.id) : undefined;
    return {
      people,
      who: (id) =>
        byId.get(id) ??
        (id === UNASSIGNED ? standIn : undefined) ?? {
          id: id || "assistant",
          name: "SelfImpulse",
          colour: colourForRegistryHue(fnv1a(id || "assistant") % 360).id,
          shape: shapeForSeed(id || "assistant"),
        },
    };
  }, [manifest, teammates]);
}

/** What the agents did, each run under the agent it is shown as. */
export function useCastRuns(): { runs: WorkRun[]; ready: boolean } & ReturnType<typeof useCast> {
  const { runs, ready } = useWorkRuns();
  const cast = useCast();
  const { who } = cast;
  const owned = useMemo(
    () =>
      runs.map((run) => {
        const { id } = who(run.agentId || UNASSIGNED);
        return id === run.agentId ? run : { ...run, agentId: id };
      }),
    [runs, who],
  );
  return { ...cast, runs: owned, ready };
}

export function Face({ person, size, status }: { person: Person; size: 18 | 24 | 30 | 44 | 64 | 104; status?: AgentPresence }) {
  return (
    <AgentAvatar
      size={size}
      seed={person.id}
      shape={person.shape}
      colour={person.colour}
      face={person.face}
      gaze="track"
      {...(status ? { status } : {})}
    />
  );
}
