"use client";

/* ============================================================================
   READY-MADE COWORKERS GALLERY
   ----------------------------------------------------------------------------
   Lets users browse PersonalSpace companions and WorkSpace specialists,
   hire one in a single click (wired directly to `teammate.create`), or open
   it pre-filled in NewAgentPage to customize avatar, model, brief, and engine.
   ========================================================================= */

import { useMemo, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { engineDisplayName } from "@shared/engines";
import type { EngineId } from "@shared/engines";
import { Plus, SlidersHorizontal } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";
import { faceForName, writeFace } from "./faces/spec";
import { rememberFaces } from "./faces/face-store";
import { COWORKER_BLUEPRINTS, type CoworkerBlueprint } from "./coworker-blueprints";
import { teammateBridge, toTeammate, type TeammateView } from "./teammates";

type FilterMode = "all" | EngineId;

export interface CoworkerTemplatesPanelProps {
  /** Names already on the roster so users can see what they've already hired. */
  existingNames?: readonly string[];
  onHired: (created: TeammateView | null) => void;
  onCustomize: (blueprint: CoworkerBlueprint) => void;
}

const FILTER_TABS: readonly { value: FilterMode; label: string }[] = [
  { value: "all", label: "All" },
  { value: "personal", label: "PersonalSpace" },
  { value: "work", label: "WorkSpace" },
];

export function CoworkerTemplatesPanel({
  existingNames = [],
  onHired,
  onCustomize,
}: CoworkerTemplatesPanelProps) {
  const [filter, setFilter] = useState<FilterMode>("all");
  const [hiringId, setHiringId] = useState<string | null>(null);
  const hiringRef = useRef<string | null>(null);

  const normalizedExisting = useMemo(
    () => new Set(existingNames.map((n) => n.trim().toLowerCase())),
    [existingNames],
  );

  const visible = useMemo(
    () =>
      filter === "all"
        ? COWORKER_BLUEPRINTS
        : COWORKER_BLUEPRINTS.filter((bp) => bp.engineId === filter),
    [filter],
  );

  const hire = async (bp: CoworkerBlueprint) => {
    if (hiringRef.current) return;
    const bridge = teammateBridge();
    if (!bridge) {
      toast.error("Coworker service isn't available right now.");
      return;
    }
    hiringRef.current = bp.id;
    setHiringId(bp.id);
    try {
      const faceSpec = writeFace(faceForName(bp.faceSeed));
      const answer = await bridge.create({
        name: bp.name,
        purpose: bp.tagline,
        instructions: bp.brief,
        engineId: bp.engineId,
        avatarFace: faceSpec,
      });
      const created = toTeammate(answer);
      if (created) {
        rememberFaces([{ id: created.id, avatarFace: faceSpec }]);
      }
      toast.success(`${bp.name} added to ${engineDisplayName(bp.engineId)}.`);
      onHired(created);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not add coworker.";
      toast.error(message);
    } finally {
      hiringRef.current = null;
      setHiringId(null);
    }
  };

  return (
    <section
      aria-label="Ready-made coworkers"
      className="space-y-3 border-t border-border/60 pt-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            Ready-made coworkers
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
            Hire in one click or customize the avatar, model, brief, and engine first.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter coworker blueprints"
          className="inline-flex items-center rounded-lg border border-border/70 bg-muted/40 p-0.5"
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.value)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[length:var(--t-12)] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-ring/40",
                  active
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
        {visible.map((bp) => {
          const isHiring = hiringId === bp.id;
          const alreadyAdded = normalizedExisting.has(bp.name.trim().toLowerCase());
          const face = writeFace(faceForName(bp.faceSeed));
          return (
            <div
              key={bp.id}
              className="panel-surface flex flex-col gap-3 rounded-xl border border-border/70 p-3.5 transition-colors duration-150 hover:border-border"
            >
              <div className="flex items-start gap-3">
                <div className="shrink-0">
                  <AgentAvatar
                    name={bp.name}
                    face={face}
                    size={40}
                    expression="idle"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h3 className="truncate text-[length:var(--t-13)] font-semibold text-foreground">
                      {bp.name}
                    </h3>
                    {alreadyAdded && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        Added
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[length:var(--t-12)] leading-snug text-muted-foreground">
                    {bp.tagline}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground/80">
                <span>{engineDisplayName(bp.engineId)}</span>
                <span>{bp.routineHint}</span>
              </div>

              <div className="mt-auto flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={hiringId !== null}
                  onClick={() => void hire(bp)}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-foreground px-3 text-[length:var(--t-12)] font-medium text-background transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-ring/40"
                >
                  <Plus className="size-3.5" strokeWidth={1.8} />
                  {isHiring ? "Adding…" : alreadyAdded ? "Add another" : "Hire"}
                </button>
                <button
                  type="button"
                  onClick={() => onCustomize(bp)}
                  className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-border/80 bg-transparent px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors duration-150 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-ring/40"
                >
                  <SlidersHorizontal className="size-3.5" strokeWidth={1.7} />
                  Customize
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
