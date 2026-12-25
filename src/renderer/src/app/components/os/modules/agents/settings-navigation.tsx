"use client";

/* ============================================================================
   AGENTS module — settings search field, results and rooms
   ----------------------------------------------------------------------------
   The search box sits above the panel body. While it has a query the dock
   of rooms is replaced by ranked results (place above row title); opening a
   result is handled by the panel, which opens the room, scrolls the row into
   view, flashes it and focuses its control.
   ========================================================================= */

import type { KeyboardEvent } from "react";
import {
  Bell,
  BookOpen,
  CircleUserRound,
  Cpu,
  Search,
  ShieldCheck,
  Trash2,
  X,
  Zap,
  type LucideIcon,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import {
  SETTINGS_SECTIONS,
  sectionAnchor,
  sectionFor,
  type SettingsSearchEntry,
  type SettingsSearchHit,
  type SettingsSectionId,
} from "./settings-search";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

export function SettingsSearchField({
  id,
  value,
  onChange,
  onKeyDown,
  placeholder = "Search settings",
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
}) {
  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70"
        strokeWidth={1.7}
        aria-hidden
      />
      <input
        id={id}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label="Search agent settings"
        className={cn(
          "h-8 w-full rounded-[var(--shape-control)] border border-border bg-secondary/40 pl-8 pr-8 text-[length:var(--t-12)] text-foreground",
          "placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none",
          FOCUS_RING,
        )}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className={cn(
            "absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground",
            "transition-colors duration-150 hover:bg-accent/60 hover:text-foreground",
            FOCUS_RING,
          )}
        >
          <X className="size-3" strokeWidth={1.8} aria-hidden />
        </button>
      )}
    </div>
  );
}

export function SettingsSearchResults({
  hits,
  query,
  onOpen,
}: {
  hits: readonly SettingsSearchHit[];
  query: string;
  onOpen: (entry: SettingsSearchEntry) => void;
}) {
  if (hits.length === 0) {
    return (
      <p className="px-1 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
        No setting matches “{query.trim()}”.
      </p>
    );
  }
  return (
    <ul aria-label="Settings search results" className="max-h-64 space-y-0.5 overflow-y-auto scrollbar-minimal">
      {hits.map(({ entry }) => (
        <li key={entry.id}>
          <button
            type="button"
            aria-label={`Open ${entry.title} setting`}
            onClick={() => onOpen(entry)}
            data-search-result={entry.id}
            className={cn(
              "flex w-full min-w-0 items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left",
              "transition-colors duration-150 hover:bg-accent/60",
              FOCUS_RING,
            )}
          >
            <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
              {sectionFor(entry.sectionId).label}
            </span>
            <span className="truncate text-[length:var(--t-12)] font-medium text-foreground">
              {entry.title}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* Seven rooms, one dock. The open one says its name; the rest are glyphs. */
const ROOM_ICON: Record<SettingsSectionId, LucideIcon> = {
  identity: CircleUserRound,
  brain: Cpu,
  knows: BookOpen,
  does: Zap,
  rules: ShieldCheck,
  notifications: Bell,
  danger: Trash2,
};

export function SettingsDock({ room, onRoom }: { room: SettingsSectionId; onRoom: (id: SettingsSectionId) => void }) {
  return (
    <nav aria-label="Settings sections" className="si-rooms">
      {SETTINGS_SECTIONS.map(({ id, label }) => {
        const Icon = ROOM_ICON[id];
        return (
          <button
            key={id}
            type="button"
            aria-label={label}
            title={room === id ? undefined : label}
            aria-expanded={room === id}
            aria-controls={`${sectionAnchor(id)}-body`}
            onClick={() => onRoom(id)}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.6} aria-hidden />
            <span aria-hidden>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
