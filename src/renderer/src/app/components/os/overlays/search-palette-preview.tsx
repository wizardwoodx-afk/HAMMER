"use client";

import { NAV_ICONS, NAV_ITEMS } from "@/lib/nav";
import { Boxes, type LucideIcon } from "@/components/ui/icons";
import type { ModuleId } from "@/lib/types/selfimpulse";

/* ============================================================================
   SELFIMPULSE — Search palette preview pane
   The right-hand room of the palette (~45% of the panel; the results take
   the left ~55%): the highlighted row's glyph in a tinted tile, its title,
   where it leads — the destination kind in tracked caps — a two-line
   preview of what waits there, and the keys that take the step. A door
   stated before it is walked through. Hidden below a ~640px panel (the
   small window keeps its single column), keyed on the panel's own width
   via the palette's @container root, never the viewport.
   ========================================================================= */

/** The preview pane's view of a palette row — only the fields the pane
    states. `previewText`/`previewMeta` are derived where the row is built
    (a session's last-message preview; its relative time and space) from
    real fields only — never invented copy. */
export interface PalettePreviewEntry {
  id: string;
  label: string;
  group: string;
  hint?: string;
  kbd?: string;
  previewIcon?: LucideIcon;
  moduleId?: ModuleId;
  previewText?: string;
  previewMeta?: string;
}

export function PalettePreviewPane({ entry }: { entry: PalettePreviewEntry }) {
  const Icon = entry.previewIcon ?? (entry.moduleId ? NAV_ICONS[entry.moduleId] : undefined);
  const navDescription = entry.moduleId
    ? NAV_ITEMS.find((n) => n.id === entry.moduleId)?.description
    : undefined;
  /* Nav rows lead with the registry description; every other row leads
     with the hint it carries — unless the row was built with a real
     preview body of its own (a session's last message), which leads both.
     Keying the nav test on group === "Go to" was the empty-pane bug:
     Recent copies of nav rows have their group rewritten to "Recent",
     and modules missing from hintFor (e.g. profile) carry no hint at all
     — so "Profile / RECENT" rendered a header over nothing. Nav rows are
     identified by id, not by their display group. */
  const isNavRow = entry.id.startsWith("nav-");
  const description =
    entry.previewText?.trim() ||
    (isNavRow ? navDescription ?? entry.hint : entry.hint ?? navDescription) ||
    fallbackPreviewText(entry);

  return (
    <aside
      aria-hidden
      className="hidden w-[45%] shrink-0 flex-col gap-3 border-l border-border/60 bg-secondary/25 p-4 @min-[640px]:flex"
    >
      <div className="flex size-11 items-center justify-center rounded-[10px] border border-border/70 bg-accent text-accent-foreground">
        {Icon ? (
          <Icon className="size-5" strokeWidth={1.5} />
        ) : (
          <Boxes className="size-5" strokeWidth={1.5} />
        )}
      </div>
      <div className="min-w-0">
        <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">{entry.label}</p>
        <p className="mt-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
          {entry.group}
        </p>
      </div>
      {description && (
        <p className="line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{description}</p>
      )}
      {entry.previewMeta && (
        <p className="-mt-1.5 truncate text-[length:var(--t-11)] text-muted-foreground">{entry.previewMeta}</p>
      )}
      <div className="mt-auto flex items-center gap-1.5">
        <span className="os-kbd">↵</span>
        <span className="text-[length:var(--t-11)] text-muted-foreground">open</span>
        {entry.kbd && (
          <>
            <span className="os-kbd ml-1.5">{entry.kbd}</span>
            <span className="text-[length:var(--t-11)] text-muted-foreground">direct</span>
          </>
        )}
      </div>
    </aside>
  );
}

/** Honest minimal body for a row that carries neither hint nor registry
    description — the pane states the destination kind instead of staying
    blank under its header. */
function fallbackPreviewText(entry: PalettePreviewEntry): string {
  if (entry.id.startsWith("session-")) return "Open this session.";
  if (entry.id.startsWith("agent-")) return "Open this agent.";
  if (entry.id.startsWith("cr-")) return "Open this change request for review.";
  if (entry.id.startsWith("action-")) return "Run this action now.";
  return `No preview details for this item — press Enter to open it in ${entry.group}.`;
}
