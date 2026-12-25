"use client";

/* ============================================================================
   DRIVE module — the file explorer
   ----------------------------------------------------------------------------
   Two clearly separated sources:

     This computer  real filesystem browsing through the preload file bridge
                    (listDirectory / readWorkspaceFile / the folder picker).
     Work files     the files a signed-in work account reports, metadata only.

   The source switch is explicit and each surface renders its own source; the
   two are never merged into one tree. All state lives in the source surfaces.
   ========================================================================= */

import { useState } from "react";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { useLocalExplorer, LocalExplorer } from "./local-explorer";
import { WorkExplorer } from "./work-explorer";

type Source = "local" | "work";

const SOURCES: { id: Source; label: string }[] = [
  { id: "local", label: "This computer" },
  { id: "work", label: "Work files" },
];

export function DriveModule() {
  const { driveRoots: roots, driveFolders: folders, agents } = useBootData();
  const driveReady = useOsBoot((s) => s.loaded.drive);
  const local = useLocalExplorer();
  const [source, setSource] = useState<Source>("local");

  const workAvailable = roots.length > 0;
  const active: Source = source === "work" && workAvailable ? "work" : "local";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* one source needs no switch */}
      {workAvailable && (
        <div className="shrink-0 border-b border-border px-3 py-2 sm:px-4">
          <ViewTabs
            panels
            label="File source"
            tabs={SOURCES}
            value={active}
            onChange={setSource}
          />
        </div>
      )}

      <div
        role="tabpanel"
        aria-label={active === "local" ? "This computer files" : "Work account files"}
        className="min-h-0 flex-1"
      >
        {active === "local" ? (
          <LocalExplorer local={local} />
        ) : (
          <WorkExplorer roots={roots} folders={folders} agents={agents} ready={driveReady} />
        )}
      </div>
    </div>
  );
}

export default DriveModule;
