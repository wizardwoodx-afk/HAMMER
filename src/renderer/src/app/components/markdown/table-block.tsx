"use client";

import { useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "@/components/ui/icons";

export interface TableBlockProps {
  /** `thead` / `tbody` elements handed down by react-markdown's `table:` renderer. */
  children?: ReactNode;
}

/**
 * Clean editorial GFM table wrapped in a rounded card with lifted header,
 * crisp hairline row dividers, tabular numerals, and a hover copy button.
 */
const TABLE_CLASSES = [
  "w-full border-collapse text-[length:var(--t-13)] tabular-nums",
  "[&_thead]:bg-secondary/50",
  "[&_th]:px-4 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap",
  "[&_th]:border-b [&_th]:border-border",
  "[&_th]:text-[length:var(--t-12)] [&_th]:font-medium [&_th]:text-muted-foreground",
  "[&_th]:leading-[1.4]",
  "[&_tbody_tr]:transition-colors [&_tbody_tr]:duration-120",
  "[&_tbody_tr:hover_td]:bg-secondary/35",
  "[&_tbody_td]:px-4 [&_tbody_td]:py-3",
  "[&_tbody_td]:border-b [&_tbody_td]:border-border/55",
  "[&_tbody_tr:last-child_td]:border-0",
  "[&_tbody_td:first-child]:font-medium [&_tbody_td:first-child]:text-foreground",
].join(" ");

export function TableBlock({ children }: TableBlockProps) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

  const copyTable = async () => {
    const el = tableRef.current;
    if (!el || !navigator.clipboard) return;
    const rows = Array.from(el.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td"))
        .map((cell) => cell.textContent?.trim() ?? "")
        .join("\t"),
    );
    try {
      await navigator.clipboard.writeText(rows.join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard denied — stay silent */
    }
  };

  return (
    <div className="group/table relative my-4 overflow-hidden rounded-2xl border border-border bg-card">
      <div className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within/table:opacity-100 group-hover/table:opacity-100">
        <button
          type="button"
          onClick={() => void copyTable()}
          aria-label="Copy table"
          title={copied ? "Copied!" : "Copy table"}
          className="pointer-events-auto inline-flex size-7 items-center justify-center rounded-lg border border-border bg-background/90 text-muted-foreground transition-colors duration-150 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {copied ? (
            <Check className="size-3.5 text-foreground" strokeWidth={2.2} aria-hidden />
          ) : (
            <Copy className="size-3.5" strokeWidth={1.8} aria-hidden />
          )}
        </button>
      </div>
      <div className="scrollbar-minimal overflow-x-auto">
        <table ref={tableRef} className={TABLE_CLASSES}>
          {children}
        </table>
      </div>
    </div>
  );
}
