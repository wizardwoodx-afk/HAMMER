"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { OrbitBone, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Message skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a transcript turn: agent answers carry an identity block + body
   lines; user turns are right-aligned bubbles. Widths follow the real
   message rhythm — long, medium, short tail. MOTION WAVE IV — the agent
   avatar carries an orbiting satellite while it works, codenames wash in
   tide, and body lines speak mixed dialects so no two bones ever march in
   lockstep.
   ========================================================================= */

export interface MessageSkeletonProps {
  role?: "user" | "agent";
  /** number of stacked turns (vertical, 12px gap, 0/0.15s alternating shimmer) */
  count?: number;
  className?: string;
}

/* the dialects a message body line may speak — mixed deterministically per line */
const BODY_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
  "breathe",
] as const;

function AgentMessageBone({ delay, turn }: { delay: number; turn: number }) {
  const turnSeed = boneSeed("message", "agent:turn", turn);
  return (
    <div className="flex gap-3">
      {/* agent avatar — a satellite circles the identity while it works */}
      <OrbitBone seed={`${turnSeed}:avatar`} className="h-8 w-8 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2.5">
        {/* codename line — .text-micro sized, washing in tide */}
        <ShimmerBone
          variant="tide"
          seed={`${turnSeed}:codename`}
          className="h-2.5 w-[90px]"
          rounded="sm"
          delay={delay}
        />
        {/* body — 100 / 85 / 45%, each line speaking its own dialect */}
        {[100, 85, 45].map((w, i) => {
          const lineSeed = `${turnSeed}:body:${i}`;
          return (
            <ShimmerBone
              key={i}
              variant={pickVariant(lineSeed, BODY_DIALECTS)}
              seed={lineSeed}
              className="h-3"
              rounded="sm"
              delay={delay + i * 0.05}
              style={{ width: `${w}%` }}
            />
          );
        })}
      </div>
    </div>
  );
}

function UserMessageBone({ delay, turn }: { delay: number; turn: number }) {
  const turnSeed = boneSeed("message", "user:turn", turn);
  return (
    <div className="flex justify-end">
      <div className="max-w-[78%] rounded-2xl border border-border bg-muted/30 px-4 py-3">
        <div className="space-y-2">
          <ShimmerBone
            variant="tide"
            seed={`${turnSeed}:line:0`}
            className="h-3 w-[85%]"
            rounded="sm"
            delay={delay}
          />
          <ShimmerBone
            variant={pickVariant(`${turnSeed}:line:1`, BODY_DIALECTS)}
            seed={`${turnSeed}:line:1`}
            className="h-3 w-[55%]"
            rounded="sm"
            delay={delay + 0.15}
          />
        </div>
      </div>
    </div>
  );
}

export function MessageSkeleton({
  role = "agent",
  count = 1,
  className,
}: MessageSkeletonProps) {
  const total = Math.max(1, count);
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {Array.from({ length: total }, (_, i) =>
        role === "user" ? (
          <UserMessageBone key={i} delay={i * 0.15} turn={i} />
        ) : (
          <AgentMessageBone key={i} delay={i * 0.15} turn={i} />
        )
      )}
    </div>
  );
}
