"use client";

import { ChevronRight, FileText, Folder, Search } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — File-tree skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the workspace file tree: a search field, then rows with real
   indentation depth (0/0/0/1/1/2/1/0), muted chevron + folder/file icon
   placeholders, and name bones whose widths track the real file names.
   MOTION WAVE IV — the search field is still being typed (a caret breathes
   at its edge), and the tree labels mostly wash in tide with the occasional
   cascade falling down a rail-like row.
   ========================================================================= */

export interface FileTreeSkeletonProps {
  className?: string;
}

const TREE_ROWS: { depth: number; width: number }[] = [
  { depth: 0, width: 188 },
  { depth: 0, width: 148 },
  { depth: 0, width: 176 },
  { depth: 1, width: 156 },
  { depth: 1, width: 132 },
  { depth: 2, width: 124 },
  { depth: 1, width: 144 },
  { depth: 0, width: 192 },
];

/* the dialects a tree label may speak — tide-leaning, the occasional cascade */
const TREE_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "cascade",
  "tide",
  "sheen",
] as const;

export function FileTreeSkeleton({ className }: FileTreeSkeletonProps) {
  return (
    <div className={cn("w-full", className)}>
      {/* search field — a query still being typed */}
      <StreamText
        seed={boneSeed("filetree", "search", 0)}
        className="mb-3 flex h-8 w-full items-center rounded-[4px] px-2.5"
      >
        <Search className="h-3.5 w-3.5 text-muted-foreground" />
      </StreamText>

      <div className="space-y-2">
        {TREE_ROWS.map((row, i) => {
          const IconGlyph = row.depth === 0 ? Folder : FileText;
          const rowSeed = boneSeed("filetree", `node:${row.depth}`, i);
          const dialect = pickVariant(rowSeed, TREE_DIALECTS);
          return (
            <div
              key={i}
              className="flex items-center gap-1.5"
              style={{ paddingLeft: row.depth * 12 }}
            >
              <ChevronRight
                className="h-3 w-3 shrink-0 text-muted-foreground/80"
                aria-hidden
              />
              <IconGlyph
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80"
                aria-hidden
              />
              <ShimmerBone
                variant={dialect}
                seed={`${rowSeed}:name`}
                className="h-2.5 shrink-0"
                rounded="sm"
                delay={i * 0.06}
                style={{ width: row.width }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
