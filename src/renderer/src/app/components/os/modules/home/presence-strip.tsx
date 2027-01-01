"use client";

/* ============================================================================
   HOME — active crew rail
   ----------------------------------------------------------------------------
   Replaces the old repetitive "resting resting resting" text box with a calm,
   tactile row of squircle agent tiles carrying each agent's REAL face, name,
   and a subtle live status dot only when working or waiting.
   ========================================================================= */

import { useEffect, useState } from "react";
import { Plus } from "@/components/ui/icons";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { AgentAvatar } from "@/components/os/modules/agents/agent-avatar";
import { faceForName, writeFace } from "@/components/os/modules/agents/faces/spec";
import { cn } from "@/lib/utils";

const MAX_SHOWN = 6;

function statusWord(status: string | undefined): string {
  switch (status) {
    case "working":
    case "running":
    case "active":
    case "busy":
      return "working";
    case "waiting":
    case "needs_attention":
    case "blocked":
      return "waiting on you";
    default:
      return "ready";
  }
}

function presenceOf(status: string | undefined): "running" | "attention" | undefined {
  const word = statusWord(status);
  if (word === "working") return "running";
  if (word === "waiting on you") return "attention";
  return undefined;
}

export function HomePresenceStrip() {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setAgentsCreateOpen = useSelfImpulse((s) => s.setAgentsCreateOpen);
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const { teammates, loading, available, refresh } = useTeammates();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (activeModule === "home") refresh();
  }, [activeModule, refresh]);

  if (!mounted || loading || !available) return null;
  const shown = teammates.slice(0, MAX_SHOWN);
  const extra = teammates.length - shown.length;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
      {shown.length === 0 ? (
        <button
          type="button"
          onClick={() => {
            setAgentsCreateOpen(true);
            setModule("agents");
          }}
          className="si-depth-card flex w-full items-center gap-3 rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-left text-[length:var(--t-13)] text-muted-foreground transition-[background-color,border-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border hover:bg-secondary/40 hover:text-foreground active:scale-[0.99] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary/60 text-foreground">
            <Plus className="size-4" strokeWidth={1.8} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-foreground">Create your first agent</span>
            <span className="block truncate text-[length:var(--t-12)] text-muted-foreground">
              Give it a name, face, and role to get started.
            </span>
          </span>
        </button>
      ) : (
        <ul
          aria-label="Your agents"
          className="flex flex-wrap items-center justify-center gap-2"
        >
          {shown.map((agent) => {
            const word = statusWord(agent.status);
            const presence = presenceOf(agent.status);
            const face = agent.avatarFace || writeFace(faceForName(agent.name), true);
            return (
              <li key={agent.id}>
                <button
                  type="button"
                  title={agent.job ? `${agent.name} — ${agent.job}` : agent.name}
                  aria-label={`${agent.name}, ${agent.job || "agent"}, ${word}. Open ${agent.name}.`}
                  onClick={() => {
                    setActiveAgentId(agent.id);
                    setModule("agents");
                  }}
                  className={cn(
                    "group inline-flex h-10 items-center gap-2 rounded-full border border-border/70 bg-card/70 pl-1.5 pr-3.5 text-[length:var(--t-12)] font-medium text-foreground/90",
                    "shadow-[inset_0_1px_0_oklch(1_0_0/0.06)] transition-[background-color,border-color,transform] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    "hover:border-foreground/22 hover:bg-secondary/60 hover:text-foreground active:scale-[0.96]",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  )}
                >
                  <AgentAvatar
                    size={26}
                    seed={agent.id}
                    face={face}
                    status={presence}
                    gaze="track"
                    statusRingClassName="ring-card"
                  />
                  <span className="max-w-[116px] truncate tracking-[-0.01em]">
                    {agent.name}
                  </span>
                </button>
              </li>
            );
          })}
          {extra > 0 && (
            <li>
              <button
                type="button"
                onClick={() => setModule("agents")}
                className="inline-flex h-10 items-center rounded-full border border-border/60 bg-secondary/35 px-3.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-[background-color,color,border-color] duration-150 hover:border-border hover:bg-secondary/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                +{extra} more
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
