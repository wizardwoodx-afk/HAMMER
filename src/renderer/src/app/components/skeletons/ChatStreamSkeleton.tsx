"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import {
  OrbitBone,
  StreamText,
  boneSeed,
  pickVariant,
} from "./motion";

/* ============================================================================
   SELFIMPULSE — ChatStream skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a conversation mid-stream: a settled user message (right-leaning,
   calm pulse — the past does not move), an agent reply arriving in mixed
   dialects with an avatar in orbit (an identity at work), a tool card whose
   spine carries a travelling packet of light (the wire is live), a block
   still being typed (a caret breathing at its edge), and a composer dock
   at the bottom with a reply line still forming.
   ========================================================================= */

export interface ChatStreamSkeletonProps {
  className?: string;
}

const BODY_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
] as const;

export function ChatStreamSkeleton({ className }: ChatStreamSkeletonProps) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-5 overflow-hidden p-4 sm:p-6",
        className
      )}
      role="status"
      aria-label="Loading conversation"
    >
      {/* ——— the user message — settled, the past does not move ——— */}
      <div className="flex justify-end">
        <div className="w-4/5 max-w-md space-y-2 rounded-2xl rounded-br-md border border-border bg-secondary/40 px-4 py-3 shadow-[var(--shadow-tint)] sm:w-3/5">
          <ShimmerBone
            variant="tide"
            seed={boneSeed("stream", "user:line1", 0)}
            className="h-2.5 w-[88%]"
            rounded="sm"
          />
          <ShimmerBone
            variant="pulse"
            seed={boneSeed("stream", "user:line2", 0)}
            className="h-2.5 w-[54%]"
            rounded="sm"
          />
        </div>
      </div>

      {/* ——— the agent reply — an identity at work, a body in dialects ——— */}
      <div className="flex items-start gap-3">
        <OrbitBone
          seed={boneSeed("stream", "agent:avatar", 0)}
          className="mt-0.5 size-8 shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-2.5 pt-1">
          {[0, 1, 2].map((i) => {
            const lineSeed = boneSeed("stream", "agent:line", i);
            const dialect = pickVariant(lineSeed, BODY_DIALECTS);
            return (
              <ShimmerBone
                key={i}
                variant={dialect}
                seed={`${lineSeed}:body`}
                className="h-2.5"
                rounded="sm"
                style={{ width: `${[94, 82, 46][i]}%` }}
              />
            );
          })}

          {/* ——— the tool card — a live wire down its spine ——— */}
          <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card/45 shadow-[var(--shadow-tint)]">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              <ShimmerBone
                variant="blink"
                seed={boneSeed("stream", "tool:glyph", 0)}
                className="size-3 shrink-0"
                rounded="sm"
              />
              <ShimmerBone
                variant="tide"
                seed={boneSeed("stream", "tool:label", 0)}
                className="h-2 w-24"
                rounded="sm"
              />
              {/* the state chip — breathing */}
              <ShimmerBone
                variant="breathe"
                seed={boneSeed("stream", "tool:state", 0)}
                className="ml-auto h-4 w-16 rounded-full"
                rounded="full"
              />
            </div>
            {/* the wire — light travelling its length */}
            <div className="space-y-2 px-3 py-2.5">
              {[0, 1].map((i) => (
                <ShimmerBone
                  key={i}
                  variant="signal"
                  seed={boneSeed("stream", "tool:wire", i)}
                  className="h-2 w-full"
                  rounded="sm"
                />
              ))}
            </div>
          </div>

          {/* ——— the block still being typed — a caret at its edge ——— */}
          <StreamText
            seed={boneSeed("stream", "agent:typing", 0)}
            className="h-2.5 w-2/3 rounded-[2px]"
          />
        </div>
      </div>

      {/* ——— a second user message, shorter — history settling ——— */}
      <div className="flex justify-end">
        <div className="w-3/5 max-w-sm space-y-2 rounded-2xl rounded-br-md border border-border bg-secondary/40 px-4 py-3 shadow-[var(--shadow-tint)] sm:w-2/5">
          <ShimmerBone
            variant="tide"
            seed={boneSeed("stream", "user2:line", 0)}
            className="h-2.5 w-[76%]"
            rounded="sm"
          />
        </div>
      </div>

      {/* ——— the composer — a reply still forming ——— */}
      <div className="mt-auto flex h-14 items-center gap-3 rounded-2xl border border-border bg-card/45 px-3 shadow-[var(--shadow-tint)]">
        <ShimmerBone
          variant="blink"
          seed={boneSeed("stream", "composer:glyph", 0)}
          className="size-6 shrink-0"
          rounded="full"
        />
        <StreamText
          seed={boneSeed("stream", "composer:line", 0)}
          className="h-3 min-w-0 flex-1 rounded-[2px]"
        />
        <ShimmerBone
          variant="blink"
          seed={boneSeed("stream", "composer:send", 0)}
          className="size-7 shrink-0"
          rounded="full"
        />
      </div>
    </div>
  );
}
