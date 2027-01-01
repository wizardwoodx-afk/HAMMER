"use client";

/* ============================================================================
   ORBIT ↔ ISLAND-V2 BRIDGE
   ----------------------------------------------------------------------------
   Maps Orbit's live, deduplicated `IslandActivity[]` (approvals, org approvals,
   running coworkers, finished notices) directly into the real `island-v2`
   `ActivityEngine` store so the new Dynamic Island v2 surface stays 100%
   driven by SelfImpulse's real backend stores without duplicating state.
   ========================================================================= */

import { useEffect, useRef } from "react";
import { Island } from "../island-v2/Island";
import { IslandProvider, useIslandSurfaceStore } from "../island-v2/IslandProvider";
import type { IslandActivity } from "./orbit";

export interface OrbitIslandV2Props {
  activities: readonly IslandActivity[];
  className?: string;
}

function OrbitIslandV2Sync({ activities }: { activities: readonly IslandActivity[] }) {
  const store = useIslandSurfaceStore();
  const activeIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const api = store.getState();
    const nextIds = new Set<string>();

    for (const act of activities) {
      nextIds.add(act.id);
      const existing = api.activities.find((entry) => entry.id === act.id);

      if (act.kind === "waiting" || act.kind === "org-approval") {
        const label =
          act.kind === "waiting" ? act.item.title || "Approval needed" : act.approval.action || "Approval needed";
        const payload = {
          kind: "alert" as const,
          title: label,
          subtitle: act.kind === "waiting" ? "Waiting for your decision" : "Workspace approval",
          icon: "alert" as const,
        };
        if (existing) {
          api.updateActivity(act.id, payload);
        } else {
          api.startActivity({ id: act.id, kind: "system", priority: 100 }, payload);
        }
      } else if (act.kind === "notice") {
        const payload = {
          kind: "notice" as const,
          title: act.notice.title || "Update",
          subtitle: act.notice.detail || "",
          icon: act.notice.tone === "error" ? ("alert" as const) : ("check" as const),
        };
        if (existing) {
          api.updateActivity(act.id, payload);
        } else {
          api.startActivity({ id: act.id, kind: "system", priority: act.urgent ? 85 : 40 }, payload);
        }
      }
    }

    for (const prevId of activeIdsRef.current) {
      if (!nextIds.has(prevId)) {
        api.endActivity(prevId, "dismissed");
      }
    }
    activeIdsRef.current = nextIds;
  }, [activities, store]);

  return null;
}

export function OrbitIslandV2({ activities, className }: OrbitIslandV2Props) {
  return (
    <IslandProvider>
      <OrbitIslandV2Sync activities={activities} />
      <Island className={className} />
    </IslandProvider>
  );
}
