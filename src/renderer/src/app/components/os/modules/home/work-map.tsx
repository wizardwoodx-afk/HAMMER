"use client";

/* ============================================================================
   SELFIMPULSE — Home work map (round eleven)
   ----------------------------------------------------------------------------
   Where the work went, as a squarified treemap: one cushion tile per agent,
   sized by turns in the last 30 days, filled with the agent's own colour.
   Labels appear whole-or-never as tiles allow (a name at ~92px, its count
   below that), every tile is a real button into its agent, and the honest
   empty state says there is no recent work instead of inventing a chart.
   Lives on the cowork home beside the KPIs and the year heatmap; personal
   home stays one quiet arrangement.
   ========================================================================= */

import { useMemo, type CSSProperties } from "react";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { nearestColourToHue } from "@/components/os/modules/agents/agent-avatar-data";
import { SectionHeading } from "@/components/os/primitives";
import { squarify, workByAgent, type AgentWork } from "./work-map-model";
import "./work-map.css";

const DAYS = 30;
/* layout space the squarifier thinks in; tiles render as percentages of it */
const BOX_W = 960;
const BOX_H = 340;

interface WorkTile extends AgentWork {
  name: string;
  hex: string;
  /** false when the work has no current agent row (for example a retired
      agent); the tile stays honest and opens the roster instead of a dead
      agent detail */
  knownAgent: boolean;
  /** the number the tile's area and labels speak — turns, or sessions when
      the engine reports no turn totals */
  value: number;
  share: number;
}

/** readable ink on a cushion tile: deep plum-brown on pale fills, warm paper on deep ones */
function inkOn(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? "#2a1c26" : "#fff6e8";
}

export function WorkMap() {
  const { sessions } = useBootData();
  const { teammates } = useTeammates();
  const setActiveAgentId = useSelfImpulse((state) => state.setActiveAgentId);
  const setModule = useSelfImpulse((state) => state.setModule);

  /* turns size the map; when an engine reports no turn totals the same
     tiles size by session count instead — the heading follows the metric
     actually drawn, so the chart never claims a number it does not show */
  const metric = useMemo<"turns" | "sessions">(() => {
    const totalTurns = workByAgent(sessions, DAYS).reduce((sum, entry) => sum + entry.turns, 0);
    return totalTurns > 0 ? "turns" : "sessions";
  }, [sessions]);

  const tiles = useMemo<WorkTile[]>(() => {
    const work = workByAgent(sessions, DAYS);
    const valueOf = (entry: AgentWork): number => (metric === "turns" ? entry.turns : entry.sessions);
    const total = work.reduce((sum, entry) => sum + valueOf(entry), 0);
    if (!total) return [];
    const byId = new Map(teammates.map((mate) => [mate.id, mate]));
    return work
      .filter((entry) => valueOf(entry) > 0)
      .map((entry) => {
        const mate = byId.get(entry.agentId);
        return {
          ...entry,
          value: valueOf(entry),
          knownAgent: Boolean(mate),
          name: mate?.name ?? "Unassigned",
          hex: nearestColourToHue(mate?.avatarHue ?? 36).hex,
          share: valueOf(entry) / total,
        };
      });
  }, [sessions, teammates, metric]);

  const rects = useMemo(() => squarify(tiles, (tile) => tile.value, BOX_W, BOX_H), [tiles]);

  const open = (tile: WorkTile): void => {
    if (tile.knownAgent) setActiveAgentId(tile.agentId);
    setModule("agents");
  };

  return (
    <section aria-label="Work map" className="mt-8">
      <SectionHeading label="Work map" count={`${metric} by agent · last ${DAYS} days`} />
      <div className="surface-list mt-3 p-4">
        {rects.length === 0 ? (
          <p className="px-1 py-6 text-center text-[length:var(--t-13)] text-muted-foreground">
            No work in the last {DAYS} days yet — the map fills as agents run.
          </p>
        ) : (
          <div className="relative aspect-[960/340] w-full overflow-hidden rounded-xl" data-work-map>
            {rects.map((rect) => {
              const tile = rect.item;
              const pct = Math.round(tile.share * 100);
              const word = tile.value === 1 ? metric.slice(0, -1) : metric;
              const showName = rect.w >= 92 && rect.h >= 40;
              const showCount = rect.w >= 92 && rect.h >= 66;
              return (
                <button
                  key={tile.agentId}
                  type="button"
                  data-work-tile={tile.agentId}
                  aria-label={`${tile.name} — ${tile.value} ${word}, ${pct}% of recent work${tile.knownAgent ? "" : ", open agents"}`}
                  title={`${tile.name} — ${tile.value} ${word} (${pct}%)`}
                  onClick={() => open(tile)}
                  className="si-work-tile group absolute flex flex-col items-start justify-end gap-0.5 overflow-hidden p-2.5 text-left"
                  style={
                    {
                      left: `calc(${(rect.x / BOX_W) * 100}% + 1.5px)`,
                      top: `calc(${(rect.y / BOX_H) * 100}% + 1.5px)`,
                      width: `calc(${(rect.w / BOX_W) * 100}% - 3px)`,
                      height: `calc(${(rect.h / BOX_H) * 100}% - 3px)`,
                      borderRadius: 10,
                      "--tile": tile.hex,
                      color: inkOn(tile.hex),
                    } as CSSProperties
                  }
                >
                  {showName && (
                    <span className="max-w-full truncate text-[length:var(--t-13)] font-semibold leading-tight">
                      {tile.name}
                    </span>
                  )}
                  {showCount && (
                    <span className="text-[length:var(--t-12)] leading-tight opacity-80">
                      {tile.value} {word} · {pct}%
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
