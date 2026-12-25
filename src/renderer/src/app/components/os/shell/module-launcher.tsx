"use client";

/* ============================================================================
   SELFIMPULSE — Module launcher (the 9-dot directory)
   ----------------------------------------------------------------------------
   The one menu entry point for every workspace module, grouped by the
   registry's own sections (Workspace / Workforce / Customize / System).
   Same registry, same G-keys, no invented status: a row badges only when a
   real count exists (unread inbox messages, open change requests).

   Anatomy: a compact header (mark · title · chord), an optional filter line
   that appears while typing, the grouped rows (30px, icon · label · G-key,
   hairline under each section label), and a key legend footer. The active
   module wears one accent tick; the keyboard-focused row wears a wash and an
   inset ring. Nothing else is colored.

   Keyboard model: search-on-type filters as you type (Backspace edits,
   Escape clears then closes), ↑/↓ move with wrap-around, Home/End jump,
   Enter opens, and the popover returns focus to its trigger on close
   (Radix's own focus scope does the return). ⌘⇧M toggles it from anywhere.
   ========================================================================= */

import { LayoutGrid } from "@/components/ui/icons";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";
import { Search, X } from "../../ui/icons";
import { GOTO_KEYS, NAV_BY_MODULE, NAV_SECTIONS, navIcon } from "../../../lib/nav";
import { countUnread, openReviews, useBootData } from "../../../lib/stores/os-boot-store";
import { useKeyboardShortcut } from "../../../hooks/use-foundry";
import { cn } from "../../../lib/utils";
import type { ModuleId } from "../../../lib/types/selfimpulse";
import { shortcutLabel } from "@/lib/shortcut-label";

/** The launcher's chord. Unclaimed elsewhere in the shell's key map. */
const LAUNCHER_SHORTCUT = "mod+shift+m";
const LAUNCHER_SHORTCUT_LABEL = shortcutLabel("⌘⇧M");

/** Reverse chord map: module → the letter G jumps with (nav.tsx is law). */
const MODULE_GKEY = Object.fromEntries(
  Object.entries(GOTO_KEYS).map(([key, id]) => [id, key.toUpperCase()]),
) as Partial<Record<ModuleId, string>>;

interface ModuleStatus {
  count: number;
  /** what the count means, for the screen reader ("3 unread") */
  label: string;
}

export interface ModuleLauncherProps {
  /** Drawn as the last tab of the column\'s foot. */
  tab?: boolean;
  /** The open page is one that only this menu leads to. */
  current?: boolean;
  side: "right" | "bottom" | "top";
  activeModule: ModuleId;
  onSelect: (id: ModuleId) => void;
}

export function ModuleLauncher({ side, activeModule, onSelect, tab = false, current = false }: ModuleLauncherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusedId, setFocusedId] = useState<ModuleId | null>(null);
  const rowRefs = useRef(new Map<ModuleId, HTMLButtonElement>());
  const listRef = useRef<HTMLDivElement | null>(null);
  const data = useBootData();
  const baseId = useId();

  /* the detail route counts as its list module (same rule as the sidebar) */
  const activeId: ModuleId = activeModule === "session" ? "sessions" : activeModule;

  const statuses = useMemo(() => {
    const out: Partial<Record<ModuleId, ModuleStatus>> = {};
    const inbox = countUnread(data);
    const review = openReviews(data);
    if (inbox > 0) out.inbox = { count: inbox, label: "unread" };
    if (review > 0) out.review = { count: review, label: "open" };
    return out;
  }, [data]);

  const needle = query.trim().toLowerCase();

  const sections = useMemo(
    () =>
      NAV_SECTIONS.map((section) => ({
        ...section,
        modules: section.modules.filter((id) => {
          if (!needle) return true;
          const item = NAV_BY_MODULE[id];
          if (!item) return false;
          return `${item.label} ${item.description} ${section.label} ${id}`
            .toLowerCase()
            .includes(needle);
        }),
      })).filter((section) => section.modules.length > 0),
    [needle],
  );

  const flatIds = useMemo(
    () => sections.flatMap((section) => section.modules),
    [sections],
  );

  const focusRow = (id: ModuleId | undefined) => {
    if (!id) {
      listRef.current?.focus();
      setFocusedId(null);
      return;
    }
    const row = rowRefs.current.get(id);
    if (row) {
      row.focus();
      setFocusedId(id);
    }
  };

  /* closing gives the key its focus back; that is not someone asking what
     the key is, so its label stays away until the pointer or Tab returns */
  const justClosed = useRef(false);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    justClosed.current = !next;
    if (!next) {
      setQuery("");
      setFocusedId(null);
    }
  };

  /* ⌘⇧M, the launcher's own chord (ignored while typing in a field) */
  useKeyboardShortcut(
    LAUNCHER_SHORTCUT,
    (event) => {
      event.preventDefault();
      handleOpenChange(!open);
    },
    { ignoreInputs: true },
  );

  /* the shell may move under the menu: a module change or the search
     palette (⌘K) always wins over a parked popover */
  useEffect(() => {
    setOpen(false);
  }, [activeModule]);
  useEffect(() => {
    if (!open) return;
    const onPalette = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        handleOpenChange(false);
      }
    };
    window.addEventListener("keydown", onPalette);
    return () => window.removeEventListener("keydown", onPalette);
  }, [open]);

  /* while filtering, focus follows the surviving rows; an empty result set
     parks focus on the list itself so typing can still be undone */
  useEffect(() => {
    if (!open) return;
    if (focusedId && flatIds.includes(focusedId)) return;
    focusRow(flatIds[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  const moveFocus = (delta: 1 | -1) => {
    if (!flatIds.length) return;
    const index = focusedId ? flatIds.indexOf(focusedId) : -1;
    const next =
      index === -1
        ? delta > 0
          ? 0
          : flatIds.length - 1
        : (index + delta + flatIds.length) % flatIds.length;
    focusRow(flatIds[next]);
  };

  const select = (id: ModuleId) => {
    handleOpenChange(false);
    onSelect(id);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    /* chords belong to the shell (⌘K, ⌘B…), never to the filter */
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    const swallow = () => {
      event.preventDefault();
      event.stopPropagation();
    };

    if (key === "ArrowDown") {
      swallow();
      moveFocus(1);
      return;
    }
    if (key === "ArrowUp") {
      swallow();
      moveFocus(-1);
      return;
    }
    if (key === "Home") {
      swallow();
      focusRow(flatIds[0]);
      return;
    }
    if (key === "End") {
      swallow();
      focusRow(flatIds[flatIds.length - 1]);
      return;
    }
    if (key === "Enter") {
      if (focusedId) {
        swallow();
        select(focusedId);
      }
      return;
    }
    if (key === "Backspace") {
      if (query) {
        swallow();
        setQuery((current) => current.slice(0, -1));
      }
      return;
    }
    if (key === " ") {
      /* a space is filter text only once a filter is being written */
      if (query) {
        swallow();
        setQuery((current) => `${current} `);
      }
      return;
    }
    if (key.length === 1) {
      swallow();
      setQuery((current) => current + key);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {/* the tooltip yields while the menu is open: two floating layers on
          one trigger would overlap at the panel's edge and hide its content */}
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger
          asChild
          onFocus={(event) => {
            if (justClosed.current) event.preventDefault();
          }}
          onBlur={() => {
            justClosed.current = false;
          }}
        >
          <PopoverTrigger asChild>
            {tab ? (
              <button
                type="button"
                aria-label="More places"
                aria-current={current ? "page" : undefined}
                className="si-tab focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <NineDotGlyph className="size-[18px]" />
                <span>More</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label="More places"
                className={cn(
                  "flex size-9 items-center justify-center rounded-xl transition-[background-color,color,transform] duration-200 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  open
                    ? "bg-sidebar-accent text-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                )}
              >
                <LayoutGrid className="size-4" strokeWidth={1.7} aria-hidden />
              </button>
            )}
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side={side} sideOffset={8}>
          All places <span className="os-kbd os-kbd-on-primary ml-1">{LAUNCHER_SHORTCUT_LABEL}</span>
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side={side}
        align="start"
        sideOffset={8}
        collisionPadding={8}
        aria-label="All places"
        onKeyDown={handleKeyDown}
        /* Radix listens for Escape at document capture, before React's bubble
           handler: clearing the filter has to intercept there, not below. */
        onEscapeKeyDown={(event) => {
          if (query) {
            event.preventDefault();
            setQuery("");
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusRow(flatIds.includes(activeId) ? activeId : flatIds[0]);
        }}
        className="si-atlas"
      >
        {/* what you type narrows the list; there is no field to click first */}
        <div className="si-atlas-head">
          <Search className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0 flex-1 truncate" data-typed={query ? true : undefined}>
            {query || "Type to find a place"}
          </span>
          {query ? (
            <button type="button" aria-label="Clear filter" onClick={() => setQuery("")} className="flex size-6 items-center justify-center rounded-md hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30">
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>

        <div
          ref={listRef}
          tabIndex={-1}
          className="si-atlas-list scrollbar-minimal"
        >
          <p aria-live="polite" className="sr-only">
            {query
              ? `${flatIds.length} ${flatIds.length === 1 ? "place matches" : "places match"} ${query}`
              : ""}
          </p>

          {sections.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
              <Search className="size-4 text-muted-foreground/40" aria-hidden />
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                No place matches{" "}
                <span className="text-foreground">“{query.trim()}”</span>
              </p>
              <button
                type="button"
                onClick={() => setQuery("")}
                className="rounded-[4px] text-[length:var(--t-11)] text-muted-foreground underline underline-offset-2 transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
              >
                Show all places
              </button>
            </div>
          ) : (
            <nav aria-label="All places">
              {sections.map((section) => {
                const headingId = `${baseId}-${section.id}`;
                return (
                  <section key={section.id} aria-labelledby={headingId}>
                    <h3 id={headingId}>{section.label}</h3>
                    <ul className="space-y-px">
                      {section.modules.map((id) => {
                        const item = NAV_BY_MODULE[id];
                        if (!item) return null;
                        const Icon = navIcon(id);
                        const active = activeId === id;
                        const focused = focusedId === id;
                        const gkey = MODULE_GKEY[id];
                        const status = statuses[id];
                        return (
                          <li key={id}>
                            <button
                              ref={(element) => {
                                if (element) rowRefs.current.set(id, element);
                                else rowRefs.current.delete(id);
                              }}
                              type="button"
                              tabIndex={focused ? 0 : -1}
                              aria-current={active ? "page" : undefined}
                              onClick={() => select(id)}
                              onFocus={() => setFocusedId(id)}
                              className={cn(
                                "si-atlas-row",
                                focused && "bg-foreground/[0.07] text-foreground",
                              )}
                            >
                              <Icon className="size-[17px] shrink-0" strokeWidth={1.6} aria-hidden />
                              <span className="min-w-0 flex-1 truncate">
                                {/* the visual match split would fragment the
                                    accessible name, so the label is spoken
                                    whole from the sr-only copy */}
                                <span aria-hidden>
                                  {needle ? (
                                    <Highlight text={item.label} match={needle} />
                                  ) : (
                                    item.label
                                  )}
                                </span>
                                <span className="sr-only">{item.label}</span>
                              </span>
                              {status ? (
                                <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground/[0.07] px-1 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                                  <span aria-hidden>
                                    {status.count > 99 ? "99+" : status.count}
                                  </span>
                                  <span className="sr-only">
                                    {status.count} {status.label}
                                  </span>
                                </span>
                              ) : null}
                              {gkey ? <kbd aria-hidden>G {gkey}</kbd> : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </nav>
          )}
        </div>

      </PopoverContent>
    </Popover>
  );
}

/** The typed part of a label stays full-contrast while the row is muted. */
function Highlight({ text, match }: { text: string; match: string }) {
  const index = text.toLowerCase().indexOf(match);
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <span className="text-foreground">{text.slice(index, index + match.length)}</span>
      {text.slice(index + match.length)}
    </>
  );
}

/** The 9-dot launcher glyph — the company grid, flat and uniform. */
export function NineDotGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      {[
        [4, 4],
        [12, 4],
        [20, 4],
        [4, 12],
        [12, 12],
        [20, 12],
        [4, 20],
        [12, 20],
        [20, 20],
      ].map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={2.1} />
      ))}
    </svg>
  );
}
