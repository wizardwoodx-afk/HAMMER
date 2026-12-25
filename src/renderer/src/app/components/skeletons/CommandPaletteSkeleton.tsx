"use client";

import { BookOpen, FileText, Globe, Settings, Terminal, Zap } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Command-palette skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the command palette: search row (icon bone + input bone), two
   micro group labels, and six command rows — real muted icon placeholders,
   name bones of varied width, and kbd chip bones on the right.
   MOTION WAVE IV — the query is still being typed (a caret breathes in
   the input), the group labels wash in tide, the result names speak
   mixed dialects, and the kbd chips blink like distant lights.
   ========================================================================= */

export interface CommandPaletteSkeletonProps {
  className?: string;
}

interface CommandRow {
  icon: LucideIcon;
  /** name bone width in px (110–170) */
  width: number;
  kbd: 1 | 2;
}

const COMMAND_ROWS: CommandRow[] = [
  { icon: FileText, width: 152, kbd: 1 },
  { icon: Terminal, width: 118, kbd: 2 },
  { icon: Globe, width: 170, kbd: 1 },
  { icon: Zap, width: 132, kbd: 2 },
  { icon: BookOpen, width: 162, kbd: 1 },
  { icon: Settings, width: 110, kbd: 2 },
];

/* the dialects a command name may speak — mixed deterministically per row */
const PALETTE_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "drift",
] as const;

function CommandRowBone({ row, index }: { row: CommandRow; index: number }) {
  const delay = index * 0.05;
  const rowSeed = boneSeed("palette", "cmd", index);
  const IconGlyph = row.icon;
  return (
    <div className="flex items-center gap-2.5 px-1 py-1.5">
      <IconGlyph
        className="h-4 w-4 shrink-0 text-muted-foreground/80"
        aria-hidden
      />
      <ShimmerBone
        variant={pickVariant(rowSeed, PALETTE_DIALECTS)}
        seed={`${rowSeed}:name`}
        className="h-2.5 shrink-0"
        rounded="sm"
        delay={delay}
        style={{ width: row.width }}
      />
      <span className="min-w-4 flex-1" aria-hidden />
      <div className="flex gap-1">
        {Array.from({ length: row.kbd }, (_, k: number) => (
          <ShimmerBone
            key={k}
            variant="blink"
            seed={`${rowSeed}:kbd:${k}`}
            className="h-5 w-7"
            rounded="sm"
            delay={delay + k * 0.05}
          />
        ))}
      </div>
    </div>
  );
}

export function CommandPaletteSkeleton({
  className,
}: CommandPaletteSkeletonProps) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card/40",
        className
      )}
    >
      {/* search row — a query still being typed */}
      <div className="flex items-center gap-3 border-b border-border px-3 py-2.5">
        <ShimmerBone
          variant="blink"
          seed={boneSeed("palette", "search:icon", 0)}
          className="h-4 w-4 shrink-0"
          rounded="sm"
        />
        <StreamText
          seed={boneSeed("palette", "search:query", 0)}
          className="h-6 flex-1 rounded-[4px]"
        />
      </div>

      {/* groups + commands */}
      <div className="p-2">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("palette", "group:0", 0)}
          className="h-2 w-[56px]"
          rounded="sm"
        />
        <div className="mt-1.5">
          {COMMAND_ROWS.slice(0, 3).map((row, i) => (
            <CommandRowBone key={i} row={row} index={i} />
          ))}
        </div>
        <ShimmerBone
          variant="tide"
          seed={boneSeed("palette", "group:1", 0)}
          className="mt-2 h-2 w-[56px]"
          rounded="sm"
          delay={0.12}
        />
        <div className="mt-1.5">
          {COMMAND_ROWS.slice(3).map((row, i) => (
            <CommandRowBone key={i} row={row} index={i + 3} />
          ))}
        </div>
      </div>
    </div>
  );
}
