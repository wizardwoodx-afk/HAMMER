"use client";

/* ============================================================================
   SELFIMPULSE — Home presence strip (round ten)
   ----------------------------------------------------------------------------
   Personal home is one quiet arrangement by design — but a brand lockup over
   an empty canvas tells a first-run owner nothing about who is here. This
   strip is the answer panel: one compact line of the agents that exist,
   their job, and a spoken status (working / waiting / resting — never colour
   alone), each a real button into that agent. At zero agents it collapses to
   a single invitation into the create flow, so the home is never an empty
   void and never a dashboard the owner didn't ask for.
   ========================================================================= */

import { useEffect, useState } from "react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { AgentAvatar } from "@/components/os/modules/agents/agent-avatar";
import { cn } from "@/lib/utils";

const MAX_SHOWN = 6;
const MAX_WIDTH = "max-w-3xl";

/** spoken status word — the dot is decoration, the word carries meaning */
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
      return "resting";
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
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const { teammates, loading, available, refresh } = useTeammates();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  /* the roster fetch runs on mount; if Home stayed mounted while an agent
     was created elsewhere (sidebar quick-create), arriving back on Home is
     the refresh signal — never a stale "zero agents" claim */
  useEffect(() => {
    if (activeModule === "home") refresh();
  }, [activeModule, refresh]);

  /* no bridge, no claim: never announce "zero agents" on a guess */
  if (!mounted || loading || !available) return null;
  const shown = teammates.slice(0, MAX_SHOWN);
  const extra = teammates.length - shown.length;

  return (
    <div className={cn("mx-auto w-full px-4 sm:px-6", MAX_WIDTH)}>
      <div className="si-presence-strip rounded-2xl border border-border/60 bg-card/40 px-3 py-2.5 backdrop-blur-sm">
        {shown.length === 0 ? (
          <button
            type="button"
            onClick={() => setModule("agents")}
            className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1 text-left text-[length:var(--t-13)] text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <span className="font-medium text-foreground">Make your first agent</span>
            <span className="truncate">
              Give it a name, a face and a job — it shows up here.
            </span>
          </button>
        ) : (
          <ul className="flex flex-wrap items-center gap-x-1 gap-y-1" aria-label="Your agents">
            {shown.map((agent) => {
              const word = statusWord(agent.status);
              return (
                <li key={agent.id}>
                  <button
                    type="button"
                    aria-label={`${agent.name}, ${agent.job || "agent"}, ${word}. Open ${agent.name}.`}
                    onClick={() => {
                      setActiveAgentId(agent.id);
                      setModule("agents");
                    }}
                    className="group flex items-center gap-2 rounded-full py-1 pl-1 pr-2.5 transition-[background-color,color] duration-150 ease-out hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    <AgentAvatar
                      seed={agent.id}
                      face={agent.avatarFace}
                      status={presenceOf(agent.status)}
                      size="sm"
                      label=""
                      gaze="track"
                    />
                    <span className="text-[length:var(--t-13)] font-medium text-foreground">
                      {agent.name}
                    </span>
                    <span className="hidden text-[length:var(--t-12)] text-muted-foreground lg:inline">
                      {agent.job}
                    </span>
                    <span
                      className={cn(
                        "text-[length:var(--t-11)] tabular-nums",
                        word === "waiting on you"
                          ? "text-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      {word}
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
                  className="rounded-full px-2 py-1 text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  +{extra} more
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}

export default HomePresenceStrip;
