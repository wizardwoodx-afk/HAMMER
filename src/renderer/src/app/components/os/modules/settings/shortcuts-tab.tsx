"use client";

/* ============================================================================
   SETTINGS · SHORTCUTS — the keyboard, catalogued
   ----------------------------------------------------------------------------
   The whole keyboard law in one searchable surface: every binding from the
   shortcuts catalog (the same law the ? overlay and the palette run under),
   grouped navigation → composer → session → workspace → terminal → palette
   → view, each row carrying its key chips (the Kbd primitive the rest of the
   OS uses), the honest description, and — where a binding lands in exactly
   one module — a jump chip that goes there. Search matches descriptions,
   keys, module names, and group labels.
   ========================================================================= */

import { useMemo, useState } from "react";
import { ArrowUpRight, Search, SearchX } from '@/components/ui/icons';
import type { ModuleId } from "@/lib/types/selfimpulse";
import { NAV_BY_MODULE } from "@/lib/nav";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { EmptyState, Kbd } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  SHORTCUTS,
  shortcutsByGroup,
  type ShortcutDef,
} from "@/lib/data/company/shortcuts";
import { SettingsSection, SettingRow } from "./shared";

/* ————————————————————————————————————————————————————————
   Module labels — the navigation's own names, so every real module
   gets a jump chip and no binding links to a module that does not exist
   ———————————————————————————————————————————————————————— */

function moduleLabel(id: string): string | undefined {
  if (!(id in NAV_BY_MODULE)) return undefined;
  return NAV_BY_MODULE[id as ModuleId]?.label;
}

/* ————————————————————————————————————————————————————————
   Search — descriptions, keys, modules, and group labels
   ———————————————————————————————————————————————————————— */

function matchesShortcut(def: ShortcutDef, groupLabel: string, q: string): boolean {
  return (
    def.description.toLowerCase().includes(q) ||
    def.keys.join(" ").toLowerCase().includes(q) ||
    (def.module ? (moduleLabel(def.module) ?? def.module).toLowerCase().includes(q) : false) ||
    groupLabel.toLowerCase().includes(q)
  );
}

/* ————————————————————————————————————————————————————————
   One row — the description, the key chips, the jump chip
   ———————————————————————————————————————————————————————— */

function ShortcutRow({ def }: { def: ShortcutDef }) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const label = def.module ? moduleLabel(def.module) : undefined;

  return (
    <SettingRow
      title={def.description}
      control={
        <>
          <span className="flex shrink-0 items-center gap-1">
            {def.keys.map((key, i) => (
              <Kbd key={i}>{key}</Kbd>
            ))}
          </span>
          {label && (
            <button
              type="button"
              onClick={() => {
                useWindowStore.getState().setWindowsMode(false);
                setModule(def.module as ModuleId);
              }}
              title={`Open ${label}`}
              className={cn(
                "inline-flex min-h-7 shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2 py-1",
                "text-[length:var(--t-12)] font-medium text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out",
                "hover:bg-accent/50 hover:text-foreground active:scale-[0.97]",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              )}
            >
              {label}
              <ArrowUpRight className="size-2.5" strokeWidth={2.2} aria-hidden />
            </button>
          )}
        </>
      }
    />
  );
}

/* ————————————————————————————————————————————————————————
   The tab
   ———————————————————————————————————————————————————————— */

export function ShortcutsTab() {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  /* groups in display order, filtered when a query is live — empty groups
     drop out entirely rather than rendering a heading with nothing under it */
  const groups = useMemo(() => {
    const all = shortcutsByGroup();
    if (!q) return all;
    return all
      .map((g) => ({
        label: g.label,
        group: g.group.filter((def) => matchesShortcut(def, g.label, q)),
      }))
      .filter((g) => g.group.length > 0);
  }, [q]);

  const shown = groups.reduce((sum, g) => sum + g.group.length, 0);

  return (
    <div className="space-y-5">
      {/* ——— the search — calm by design: no ring on focus ——— */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 max-w-sm flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Search keys, descriptions, modules…"
            aria-label="Search keyboard shortcuts"
            className="h-9 w-full rounded-lg border border-border bg-secondary/50 pl-8 pr-3.5 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
          />
        </div>
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {q ? `${shown} of ${SHORTCUTS.length} bindings` : `${SHORTCUTS.length} bindings`}
        </span>
      </div>

      {/* ——— the groups ——— */}
      {groups.length === 0 ? (
        <div className="rounded-xl border border-border/50 bg-card/50">
          <EmptyState
            icon={SearchX}
            title={`No binding matches “${query.trim()}”`}
            description="Search reaches descriptions, key chips, module names, and group labels. If it is not here, it is not in the product — the catalog and the keyboard are one source."
            actionLabel="Clear search"
            onAction={() => setQuery("")}
          />
        </div>
      ) : (
        groups.map(({ label, group }) => (
          <SettingsSection key={label} label={label} hint={`${group.length}`}>
            {group.map((def) => (
              <ShortcutRow key={def.id} def={def} />
            ))}
          </SettingsSection>
        ))
      )}

      <p className="px-1 pb-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        The letters mirror the live GOTO_KEYS map in the navigation — when the map moves, this
        catalog moves with it. G with nothing after it cancels with Esc; the same Esc that backs out
        of everywhere else.
      </p>
    </div>
  );
}
