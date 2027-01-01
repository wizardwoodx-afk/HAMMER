"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Editor skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a document editor: a tab row (the active tab breathing, the rest
   washing), a toolbar of blinking tools, a gutter of quiet line numbers, and
   the body — content lines speaking mixed dialects, the final line still
   being typed with a caret breathing at its edge. The document is not blank,
   not frozen — it is mid-composition, the way every real document is.
   ========================================================================= */

export interface EditorSkeletonProps {
  className?: string;
  /** content lines in the body (default 10, max 22) */
  lines?: number;
}

const BODY_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "drift",
] as const;
/* indented code rhythm — nesting you can read with the eye shut */
const INDENTS = [0, 2, 2, 4, 2, 0, 0, 3, 3, 1, 0, 2, 4, 4, 2, 0, 1, 2, 3, 0, 0, 2] as const;

export function EditorSkeleton({ className, lines = 10 }: EditorSkeletonProps) {
  const count = Math.max(1, Math.min(lines, 22));
  const last = count - 1;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)]",
        className
      )}
      role="status"
      aria-label="Loading editor"
    >
      {/* ——— tabs — the active one breathes, the rest wash ——— */}
      <div className="flex items-center gap-1 border-b border-border px-2 pt-2">
        {[0, 1, 2].map((i) => (
          <ShimmerBone
            key={i}
            variant={i === 0 ? "breathe" : "tide"}
            seed={boneSeed("editor", "tab", i)}
            className={cn(
              "h-6 rounded-t-[6px]",
              i === 0 ? "w-24" : "w-16"
            )}
            rounded="sm"
          />
        ))}
      </div>

      {/* ——— toolbar — tools blinking at their own frequencies ——— */}
      <div className="flex items-center gap-2.5 border-b border-border px-3 py-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <ShimmerBone
            key={i}
            variant="blink"
            seed={boneSeed("editor", "tool", i)}
            className="size-3.5 shrink-0"
            rounded="sm"
          />
        ))}
        <ShimmerBone
          variant="tide"
          seed={boneSeed("editor", "tool:label", 0)}
          className="ml-2 h-2 w-20"
          rounded="sm"
        />
        <ShimmerBone
          variant="pulse"
          seed={boneSeed("editor", "tool:meta", 0)}
          className="ml-auto h-2 w-14"
          rounded="sm"
        />
      </div>

      {/* ——— the body — gutter numbers quiet, content lines in dialects ——— */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* the gutter — line numbers, settled, the past does not move */}
        <div className="flex shrink-0 flex-col gap-[7px] border-r border-border/60 px-2.5 py-3">
          {Array.from({ length: count }, (_, i) => (
            <ShimmerBone
              key={i}
              variant="pulse"
              seed={boneSeed("editor", "gutter", i)}
              className="h-1.5 w-3.5"
              rounded="sm"
            />
          ))}
        </div>
        {/* the content — mixed dialects, the last line still being typed */}
        <div className="flex min-w-0 flex-1 flex-col gap-[7px] px-3 py-3">
          {Array.from({ length: count }, (_, i) => {
            if (i === last) {
              return (
                <StreamText
                  key={i}
                  seed={boneSeed("editor", "body:typing", i)}
                  className="h-2.5 rounded-[2px]"
                  style={{
                    width: `${[46, 58, 38][i % 3]}%`,
                    marginLeft: `${INDENTS[i] * 14}px`,
                  }}
                />
              );
            }
            const lineSeed = boneSeed("editor", "body", i);
            const dialect = pickVariant(lineSeed, BODY_DIALECTS);
            return (
              <ShimmerBone
                key={i}
                variant={dialect}
                seed={`${lineSeed}:line`}
                className="h-2.5 rounded-[2px]"
                style={{
                  width: `${[86, 72, 94, 64, 78, 55, 90, 68][i % 8]}%`,
                  marginLeft: `${INDENTS[i] * 14}px`,
                }}
              />
            );
          })}
        </div>
      </div>

      {/* ——— the status bar — position + language, quietly certain ——— */}
      <div className="flex items-center gap-3 border-t border-border px-3 py-2">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("editor", "status:pos", 0)}
          className="h-2 w-16"
          rounded="sm"
        />
        <ShimmerBone
          variant="blink"
          seed={boneSeed("editor", "status:lang", 0)}
          className="h-2 w-12"
          rounded="sm"
        />
        <ShimmerBone
          variant="breathe"
          seed={boneSeed("editor", "status:save", 0)}
          className="ml-auto h-2 w-20"
          rounded="sm"
        />
      </div>
    </div>
  );
}
