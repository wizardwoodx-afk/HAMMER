"use client";

import { Globe, Mic, Attachment } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ShimmerBone } from "./ShimmerBone";
import { OrbitBone, StreamText, boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — Composer skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the message composer: author avatar, an inset input well with two
   ghost lines, and a bottom rail — model pill on the left, three action
   icon bones, and the send button pulsing like it is waking up.
   MOTION WAVE IV — the author avatar carries an orbiting satellite, the
   draft line is still being typed (a caret at its edge), and every
   control keeps its own detuned clock: icons blink, the send button
   inhales.
   ========================================================================= */

export interface ComposerSkeletonProps {
  className?: string;
}

const ACTION_ICONS = [Attachment, Mic, Globe] as const;

export function ComposerSkeleton({ className }: ComposerSkeletonProps) {
  return (
    <div className={cn("flex items-start gap-3", className)}>
      {/* author avatar — a satellite circling the author at work */}
      <OrbitBone
        seed={boneSeed("composer", "avatar", 0)}
        className="h-7 w-7 shrink-0"
      />

      <div className="min-w-0 flex-1">
        {/* input well — a draft still forming */}
        <div className="panel-inset space-y-2 p-3">
          <ShimmerBone
            variant="tide"
            seed={boneSeed("composer", "draft:0", 0)}
            className="h-3 w-full"
            rounded="sm"
          />
          <StreamText
            seed={boneSeed("composer", "draft:1", 0)}
            className="h-3 w-2/3 rounded-[2px]"
          />
        </div>

        {/* bottom rail */}
        <div className="mt-2 flex items-center justify-between">
          {/* model pill */}
          <ShimmerBone
            variant="tide"
            seed={boneSeed("composer", "model", 0)}
            className="h-5 w-[70px]"
            rounded="sm"
          />
          <div className="flex items-center gap-1.5">
            {ACTION_ICONS.map((IconGlyph, i) => (
              <ShimmerBone
                key={i}
                variant="blink"
                seed={boneSeed("composer", "action", i)}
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
            {/* send button — 32px, waking up */}
            <ShimmerBone
              variant="breathe"
              seed={boneSeed("composer", "send", 0)}
              className="ml-1 h-8 w-8"
              rounded="sm"
              delay={0.3}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
