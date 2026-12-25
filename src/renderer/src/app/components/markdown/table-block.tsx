"use client";

import type { ReactNode } from "react";

export interface TableBlockProps {
  /** `thead` / `tbody` elements handed down by react-markdown's `table:` renderer. */
  children?: ReactNode;
}

/**
 * Editorial GFM table. Styling is fully self-contained: the children arrive as
 * plain `thead`/`tbody` elements from react-markdown, so every row/cell rule is
 * expressed through arbitrary-variant selectors scoped to this table.
 *
 * (Header cells replicate the `.text-micro` recipe — `font-mono text-[length:var(--t-11)]
 * ` — because custom classes can't be applied
 * through variant selectors.)
 */
const TABLE_CLASSES = [
  "w-full border-collapse text-sm",
  // Header row
  "[&_thead]:bg-muted/40",
  "[&_th]:px-4 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap",
  "[&_th]:border-b [&_th]:border-border",
  "[&_th]:text-[length:var(--t-12)] [&_th]:font-medium",
  "[&_th]:leading-[1.4]",
  // Body rows — zebra stripes on even rows, amber wash on hover
  "[&_tbody_tr:nth-child(even)]:bg-muted/20",
  "[&_tbody_tr:hover_td]:bg-accent/40",
  // Cells
  "[&_tbody_td]:px-4 [&_tbody_td]:py-3 [&_tbody_td]:transition-colors",
  "[&_tbody_td]:border-b [&_tbody_td]:border-border/60",
  "[&_tbody_tr:last-child_td]:border-0",
  "[&_tbody_td:first-child]:font-medium",
].join(" ");

export function TableBlock({ children }: TableBlockProps) {
  return (
    <div className="panel-inset my-4 overflow-x-auto">
      <table className={TABLE_CLASSES}>{children}</table>
    </div>
  );
}
