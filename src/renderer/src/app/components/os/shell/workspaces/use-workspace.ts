"use client";

import { useCallback, useMemo } from "react";
import { engineDisplayName, type EngineId } from "@shared/engines";
import { useAgentSettings } from "@/lib/agent-settings";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  WORKSPACES,
  resolveWorkspaceEngine,
  workspaceFor,
  workspaceNavSections,
  type WorkspaceDefinition,
  type WorkspaceNavSection,
} from "./definitions";

/* ============================================================================
   WORKSPACE STATE
   The active workspace is resolved once, in the shell, and handed to the
   sidebar: the engine comes from the active agent/session, and the module set,
   sections and quick actions come from the definition table.
   ========================================================================= */

export interface WorkspaceState {
  engineId: EngineId;
  definition: WorkspaceDefinition;
  /** The engine's display name, from the one engine registry. */
  displayName: string;
  /** The workspace's module launcher, already grouped by nav section. */
  sections: WorkspaceNavSection[];
}

/** The shell's workspace, resolved from live signals. */
export function useActiveWorkspace(): WorkspaceState {
  const activeSessionId = useSelfImpulse((s) => s.activeSessionId);
  const sessionMode = useSelfImpulse((s) => s.activeTask?.mode ?? null);
  const draftAgentId = useSelfImpulse((s) => s.draftAgentId);
  const activeAgentId = useSelfImpulse((s) => s.activeAgentId);
  const bootSessions = useOsBoot((s) => s.data.sessions);
  const historySessions = useChatHistoryStore((s) => s.sessions);
  const agentSettings = useAgentSettings();
  const { teammates } = useTeammates();

  /* The open session's coworker, read from the real stores: boot summaries
     first (backend tasks), then the operator's persisted history. */
  const sessionAgentId = useMemo(() => {
    if (!activeSessionId) return null;
    const boot = bootSessions.find((session) => session.id === activeSessionId);
    if (boot) return boot.agentId;
    return (
      historySessions.find((session) => session.id === activeSessionId)
        ?.agentId ?? null
    );
  }, [activeSessionId, bootSessions, historySessions]);

  /* A coworker's engine: the registry's report first, then the operator's
     remembered choice in the agent-settings store. */
  const engineOfCoworker = useCallback(
    (coworkerId: string): EngineId | undefined => {
      const mate = teammates.find((coworker) => coworker.id === coworkerId);
      return mate?.engineId ?? agentSettings.engine[coworkerId];
    },
    [teammates, agentSettings],
  );

  const engineId = resolveWorkspaceEngine(
    {
      sessionOpen: activeSessionId != null,
      sessionMode,
      sessionAgentId,
      draftAgentId,
      activeAgentId,
    },
    engineOfCoworker,
  );

  const definition = workspaceFor(engineId);
  const sections = useMemo(() => workspaceNavSections(definition), [definition]);

  return {
    engineId,
    definition,
    displayName: engineDisplayName(engineId),
    sections,
  };
}

/**
 * What a surface renders with when it is mounted outside the shell (tests,
 * isolated stories): the personal workspace. Never a second resolution - the
 * shell is the one owner inside the app.
 */
export const FALLBACK_WORKSPACE: WorkspaceState = {
  engineId: "personal",
  definition: WORKSPACES.personal,
  displayName: engineDisplayName("personal"),
  sections: workspaceNavSections(WORKSPACES.personal),
};
