"use client";

/* The one sentence under the composer: who does the work, where, how freely
   and with what. Each part that can change is a key inside the sentence. */

import type { ReactNode } from "react";
import { toast } from "@/lib/orbit-toast";
import type { ComposerPermission } from "@/lib/stores/os-store";
import type { OsAgent, OsModel } from "@/lib/types/selfimpulse";
import { ModelPicker, PERMISSION_WORDS, PermissionKey, WorkspaceChip } from "../modules/home/composer-controls";
import { SessionAgentPicker } from "../modules/session/session-agent-picker";

type ModelProps = Pick<
  Parameters<typeof ModelPicker>[0],
  "selected" | "defaultRoute" | "onSelect" | "onMakeDefault" | "disabled" | "pending"
>;

export function HowItWorks({
  agents,
  agentId,
  onAgent,
  permission,
  onPermission,
  model,
  aside,
  compact = false,
}: {
  agents: OsAgent[];
  agentId: string | null;
  onAgent: (id: string) => void;
  permission: ComposerPermission;
  onPermission?: (permission: ComposerPermission) => void;
  model?: Omit<ModelProps, "onMakeDefault"> & { onMakeDefault: (model: OsModel) => void };
  /** what the keys do right now, or how long the draft is */
  aside?: ReactNode;
  /** Round eleven (home): permission and model live as pills inside the
      composer card's own bar, so the sentence under the card speaks them
      as plain words instead of repeating the keys. The session composer
      keeps the full sentence — its bar has no pills. */
  compact?: boolean;
}) {
  return (
    <div className="si-how">
      <div>
        {agents.length > 0 ? (
          <>
            <SessionAgentPicker agents={agents} selectedId={agentId} onSelect={onAgent} words />
            {" works "}
          </>
        ) : (
          "Works "
        )}
        <span className="whitespace-nowrap">
          <WorkspaceChip words />
          {", "}
        </span>
        {compact ? (
          <span className="font-medium text-foreground/75">{PERMISSION_WORDS[permission]}.</span>
        ) : (
          <>
            <PermissionKey value={permission} onChange={onPermission ?? (() => undefined)} words />
            {agents.length > 0 ? " and uses " : ", using "}
            {model && <ModelPicker {...model} words />}
          </>
        )}
      </div>
      {aside && <aside>{aside}</aside>}
    </div>
  );
}

/** Pick a folder and make it the one the work happens in. */
export function chooseWorkFolder(): void {
  const api = window.selfimpulse as
    | (typeof window.selfimpulse & { pickFolder?: () => Promise<string | null> })
    | undefined;
  if (typeof api?.pickFolder !== "function") {
    toast.error("Folders can only be chosen in the desktop app");
    return;
  }
  void api.pickFolder().then((picked) => {
    if (!picked) return;
    try {
      localStorage.setItem("selfimpulse:workspace-folder", picked);
      window.dispatchEvent(new CustomEvent("selfimpulse:workspace-folder-changed"));
    } catch {
      /* storage unavailable */
    }
  });
}

export function chooseFiles(pick: () => Promise<unknown> | void): void {
  if (typeof window.selfimpulse?.pickFiles !== "function") {
    toast.error("Files can only be chosen in the desktop app");
    return;
  }
  void pick();
}
