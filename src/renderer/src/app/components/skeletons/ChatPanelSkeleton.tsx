"use client";

import { Maximize2, MoreHorizontal, Settings2 } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ComposerSkeleton } from "./ComposerSkeleton";
import { MessageSkeleton } from "./MessageSkeleton";
import { ShimmerBone } from "./ShimmerBone";
import { ToolCallSkeleton } from "./ToolCallSkeleton";
import { OrbitBone, boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — Chat-panel skeleton (living edition)
   ----------------------------------------------------------------------------
   The full chat composition — used while initial history hydrates. Header,
   transcript (two agent turns → tool call → user turn) fading at the rails,
   and the composer docked at the bottom. Title bone width is calibrated to
   the live roster's codename (AGENTS) so the ghost header matches the real
   one. MOTION WAVE IV — the header avatar carries an orbiting satellite,
   the title washes in tide, and the header actions blink on detuned clocks.
   ========================================================================= */

export interface ChatPanelSkeletonProps {
  className?: string;
}

const HEADER_ACTIONS = [Settings2, Maximize2, MoreHorizontal] as const;

/* header title bone width at the header's scale */
const TITLE_WIDTH = 100;

export function ChatPanelSkeleton({ className }: ChatPanelSkeletonProps) {
  return (
    <div
      className={cn(
        "panel-surface flex h-full min-h-[440px] flex-col overflow-hidden",
        className
      )}
      role="status"
      aria-label="Loading chat panel"
    >
      {/* panel header */}
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <OrbitBone
          seed={boneSeed("chatpanel", "header:avatar", 0)}
          className="h-8 w-8 shrink-0"
        />
        <ShimmerBone
          variant="tide"
          seed={boneSeed("chatpanel", "header:title", 0)}
          className="h-3 shrink-0"
          rounded="sm"
          style={{ width: TITLE_WIDTH }}
        />
        <div className="ml-auto flex items-center gap-1.5">
          {HEADER_ACTIONS.map((IconGlyph, i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("chatpanel", "header:action", i)}
              className="flex h-7 w-7 items-center justify-center"
              rounded="md"
              delay={i * 0.08}
            >
              <IconGlyph
                className="h-3.5 w-3.5 text-muted-foreground/80"
                aria-hidden
              />
            </ShimmerBone>
          ))}
        </div>
      </div>

      {/* transcript hydrating */}
      <div className="fade-edges-y flex-1 space-y-4 overflow-hidden p-4 md:p-6">
        <MessageSkeleton role="agent" count={2} />
        <ToolCallSkeleton />
        <MessageSkeleton role="user" />
      </div>

      {/* composer dock */}
      <div className="border-t border-border p-4">
        <ComposerSkeleton />
      </div>
    </div>
  );
}
