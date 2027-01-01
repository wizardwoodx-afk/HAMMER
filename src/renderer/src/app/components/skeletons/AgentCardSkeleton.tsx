"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone } from "./ShimmerBone";
import { OrbitBone, boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — Agent-card skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the roster card. Bone widths are fixed proportions of the card
   rather than calibrated against a seeded roster (there is none).
   MOTION WAVE IV — the avatar carries an orbiting satellite while the agent
   works, the status pill breathes, and the molten progress run carries a
   travelling packet of light: work in flight, not a metronome.
   ========================================================================= */

export interface AgentCardSkeletonProps {
  className?: string;
}

/* name / role bone widths at the card's scale */
const NAME_WIDTH = 100;
const ROLE_WIDTH = 80;

export function AgentCardSkeleton({ className }: AgentCardSkeletonProps) {
  return (
    <div className={cn("rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)] p-4", className)}>
      <div className="flex items-start gap-3">
        {/* avatar — 36px, a satellite circling the identity at work */}
        <OrbitBone
          seed={boneSeed("agentcard", "avatar", 0)}
          className="h-9 w-9 shrink-0"
        />
        {/* name + role */}
        <div className="min-w-0 flex-1 space-y-2 pt-0.5">
          <ShimmerBone
            variant="tide"
            seed={boneSeed("agentcard", "name", 0)}
            className="h-3.5"
            rounded="sm"
            style={{ width: NAME_WIDTH }}
          />
          <ShimmerBone
            variant="sheen"
            seed={boneSeed("agentcard", "role", 0)}
            className="h-2"
            rounded="sm"
            delay={0.1}
            style={{ width: ROLE_WIDTH }}
          />
        </div>
        {/* status pill — breathing */}
        <ShimmerBone
          variant="breathe"
          seed={boneSeed("agentcard", "status", 0)}
          className="h-5 w-[52px] shrink-0"
          rounded="sm"
          delay={0.2}
        />
      </div>

      {/* progress hairline — indeterminate 40% run of molten work */}
      <div className="relative mt-4 h-0.5">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("agentcard", "track", 0)}
          className="h-full w-full"
          rounded="full"
        />
        <ShimmerBone
          variant="signal"
          seed={boneSeed("agentcard", "run", 0)}
          className="absolute inset-y-0 left-0 w-2/5 bg-primary/70"
          rounded="full"
        />
      </div>
    </div>
  );
}
