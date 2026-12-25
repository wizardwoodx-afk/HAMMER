"use client";

/* ============================================================================
   SPACES & DOCUMENTS — nested page tree
   ----------------------------------------------------------------------------
   One ARIA tree over the library's flat page list: a roving tab stop, arrow
   keys to move / expand / collapse, Home and End, Enter or Space to open. A
   missing parent can never hide a page (it surfaces at the root), and the
   selected page's ancestors are opened automatically when selection changes.
   ========================================================================= */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { LibraryPage } from "@shared/library";
import { ChevronRight, FileText } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ancestorsToExpand, buildVisibleTree, indexPages } from "./lib";

export interface PageTreeProps {
  pages: LibraryPage[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function PageTree({ pages, selectedId, onSelect }: PageTreeProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const lastAutoExpanded = useRef<string | null>(null);

  const rows = useMemo(() => buildVisibleTree(pages, expanded), [pages, expanded]);

  /* opening a page opens the path to it, once per selection */
  useEffect(() => {
    if (!selectedId || lastAutoExpanded.current === selectedId) return;
    lastAutoExpanded.current = selectedId;
    const chain = ancestorsToExpand(selectedId, indexPages(pages));
    if (chain.length === 0) return;
    setExpanded((previous) => {
      const next = new Set(previous);
      for (const id of chain) next.add(id);
      return next;
    });
  }, [selectedId, pages]);

  const selectedVisible =
    selectedId !== null && rows.some((row) => row.page.id === selectedId);
  const effectiveFocusId =
    focusedId && rows.some((row) => row.page.id === focusedId)
      ? focusedId
      : selectedVisible
        ? selectedId
        : (rows[0]?.page.id ?? null);

  const toggle = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const moveFocus = (index: number): void => {
    if (rows.length === 0) return;
    const clamped = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[clamped];
    if (!row) return;
    setFocusedId(row.page.id);
    itemRefs.current.get(row.page.id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>, index: number): void => {
    const row = rows[index];
    if (!row) return;
    const { page, hasChildren } = row;
    const isExpanded = expanded.has(page.id);

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveFocus(index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        moveFocus(index - 1);
        break;
      case "Home":
        event.preventDefault();
        moveFocus(0);
        break;
      case "End":
        event.preventDefault();
        moveFocus(rows.length - 1);
        break;
      case "ArrowRight":
        event.preventDefault();
        if (hasChildren && !isExpanded) toggle(page.id);
        else if (hasChildren) moveFocus(index + 1);
        break;
      case "ArrowLeft": {
        event.preventDefault();
        if (hasChildren && isExpanded) {
          toggle(page.id);
          break;
        }
        const parentIndex = page.parentId
          ? rows.findIndex((item) => item.page.id === page.parentId)
          : -1;
        if (parentIndex >= 0) moveFocus(parentIndex);
        break;
      }
      case "Enter":
      case " ":
        event.preventDefault();
        onSelect(page.id);
        break;
    }
  };

  return (
    <ul role="tree" aria-label="Pages in this space" className="space-y-0.5">
      {rows.map((row, index) => {
        const { page, depth, hasChildren } = row;
        const isExpanded = expanded.has(page.id);
        const isSelected = page.id === selectedId;
        return (
          <li
            key={page.id}
            ref={(node) => {
              if (node) itemRefs.current.set(page.id, node);
              else itemRefs.current.delete(page.id);
            }}
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={isSelected}
            aria-expanded={hasChildren ? isExpanded : undefined}
            tabIndex={page.id === effectiveFocusId ? 0 : -1}
            onFocus={() => setFocusedId(page.id)}
            onClick={() => {
              setFocusedId(page.id);
              onSelect(page.id);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
            style={{ paddingLeft: 6 + depth * 14 }}
            className={cn(
              "group flex cursor-pointer items-center gap-1.5 rounded-md py-1.5 pr-2 text-[length:var(--t-13)] outline-none transition-colors duration-150",
              "focus-visible:ring-[3px] focus-visible:ring-ring/40",
              isSelected
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <span
              aria-hidden
              onClick={(event) => {
                if (!hasChildren) return;
                event.stopPropagation();
                toggle(page.id);
              }}
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-sm",
                hasChildren ? "hover:bg-secondary" : "opacity-0",
              )}
            >
              <ChevronRight
                className={cn("size-3 transition-transform duration-150", isExpanded && "rotate-90")}
                strokeWidth={2}
              />
            </span>
            <FileText className="size-3.5 shrink-0 opacity-70" strokeWidth={1.6} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{page.title}</span>
            <span className="hidden shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground sm:block">
              r{page.revision}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
