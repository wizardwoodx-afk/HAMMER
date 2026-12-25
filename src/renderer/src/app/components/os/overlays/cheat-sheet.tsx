"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Map, MessagesSquare, Search } from '@/components/ui/icons';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/os/primitives";
import {
  SHORTCUTS,
  findShortcut,
  shortcutsByGroup,
} from "@/lib/data/company/shortcuts";
import { startTour } from "./tour/tour-entry-points";
import { CHEAT_SHEET_EVENT_NAME } from "./cheat-sheet-entry";
import { shortcutLabel } from "@/lib/shortcut-label";

/* ============================================================================
   SELFIMPULSE — Cheat sheet overlay
   ----------------------------------------------------------------------------
   The operator manual, whole: every key the OS speaks, grouped from the same
   catalog the palette renders (shortcuts.ts — one entry per real binding, one
   source of truth), searchable chip by chip, with the guided walks a click
   away in the footer.

   Opening — the plain "?" key, with no modifiers, when no input, textarea or
   contenteditable holds focus and no dialog or menu is open. The listener is
   registered in the CAPTURE phase on purpose: the sheet owns "?" on the way
   down, and stopPropagation keeps an older bubble-phase binding (the legacy
   os-shortcuts-overlay's own "?" listener, mounted in the page) from opening
   a second manual on top of this one. The legacy manual stays reachable from
   the rail's key icon — untouched, out of scope here — but its keybinding
   now belongs to this sheet. While any dialog or menu is open the "?" is
   swallowed entirely (preventDefault + stopPropagation, no toggle): an open
   overlay owns the keys.

   Closing — Esc, click-outside, or the X; the Dialog handles all three, and
   the filter resets so the sheet opens fresh next time.
   ========================================================================= */

export function CheatSheetOverlay() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  /* ——— openers: the "?" key and the openCheatSheet() doorbell ——— */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      /* ⌘/ toggles the manual from anywhere (spec §24) — including from
         inside the filter field while it is open. It never stacks on an
         overlay that already owns the keys: another dialog or menu
         swallows it, exactly like "?" below. */
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        const openOverlay = document.querySelector('[role="dialog"], [role="menu"]');
        if (openOverlay && !openOverlay.hasAttribute("data-cheat-sheet")) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setOpen((o) => !o);
        return;
      }
      if (e.key !== "?") return;
      /* plain "?" only — the shift it rides on US keyboards is welcome */
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target;
      if (target instanceof HTMLElement) {
        /* typing is typing — the "?" belongs to the field, not the sheet */
        const tag = target.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) {
          return;
        }
        /* focus inside a dialog or menu — that overlay owns the keys */
        if (target.closest('[role="dialog"], [role="menu"]')) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      /* any open overlay still owns the keys — the sheet never stacks */
      if (document.querySelector('[role="dialog"], [role="menu"]')) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      /* the sheet opens, and the older bubble-phase binding never hears
         the keypress — see the file header for the full story */
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(CHEAT_SHEET_EVENT_NAME, onOpen);
    return () => window.removeEventListener(CHEAT_SHEET_EVENT_NAME, onOpen);
  }, []);

  /* ——— the filter — same catalog as the palette, grouped for the manual ——— */

  const sections = useMemo(() => {
    const ids = new Set(findShortcut(query).map((s) => s.id));
    return shortcutsByGroup()
      .map(({ group, label }) => ({
        label,
        rows: group.filter((s) => ids.has(s.id)),
      }))
      .filter((section) => section.rows.length > 0);
  }, [query]);

  /* ——— closing: reset the filter so the next open starts fresh ——— */

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  /* the footer's walks: close the manual, start the walk */
  const launchTour = (id: string) => {
    handleOpenChange(false);
    startTour(id);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-cheat-sheet=""
        className="gap-0 overflow-hidden p-0 sm:max-w-[720px]"
        onOpenAutoFocus={(e) => {
          /* the filter is the point of entry — focus it, not the X */
          e.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {/* ——— header ——— */}
        <div className="flex items-center gap-2.5 border-b border-border px-4 py-3 pr-12">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ring/12 text-ring">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden
            >
              <rect x="2" y="6" width="20" height="12" rx="2" />
              <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M8 14h8" />
            </svg>
          </span>
          <div className="min-w-0">
            <DialogTitle className="text-sm font-semibold tracking-tight">
              Every key the OS speaks
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-[length:var(--t-12)]">
              {SHORTCUTS.length} bindings, grouped — type to filter, or take a
              walk from the footer.
            </DialogDescription>
          </div>
        </div>

        {/* ——— the filter — a quiet pill, no ring glow, ever ——— */}
        <div className="border-b border-border px-4 py-2.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.7}
              aria-hidden
            />
            <Input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter shortcuts"
              aria-label="Filter shortcuts"
              className="h-9 rounded-[var(--shape-control)] bg-card pl-8 text-[length:var(--t-13)] focus-visible:ring-0"
            />
          </div>
        </div>

        {/* ——— the manual — sections in a two-column grid, micro-caps
            headers with counts, description left, chips right ——— */}
        {sections.length > 0 ? (
          <div className="scrollbar-minimal max-h-[58vh] overflow-y-auto overscroll-contain p-4">
            <div className="grid grid-cols-1 items-start gap-x-8 gap-y-5 sm:grid-cols-2">
              {sections.map((section) => (
                <section key={section.label} aria-label={section.label}>
                  <p className="mb-2 flex items-baseline gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                    {section.label}
                    <span className="text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
                      {section.rows.length}
                    </span>
                  </p>
                  <ul className="space-y-1">
                    {section.rows.map((s) => (
                      <li
                        key={s.id}
                        className="flex items-baseline justify-between gap-3 text-[length:var(--t-13)]"
                      >
                        <span className="min-w-0 pr-1 leading-snug text-muted-foreground">
                          {s.description}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {s.keys.map((k, i) => (
                            <Kbd key={`${s.id}-${i}`}>{k}</Kbd>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        ) : (
          /* ——— the empty state — the filter is honest, not cruel ——— */
          <div className="px-4 py-12 text-center">
            <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
              No binding matches “{query}” — the law is strict.
              <br />
              Try a key chip (<Kbd>{shortcutLabel("⌘")}</Kbd> <Kbd>K</Kbd>) or a module name.
            </p>
          </div>
        )}

        {/* ——— the footer — the G law, and the two walks ——— */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-surface px-4 py-3">
          <p className="min-w-0 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            The company runs on <span className="font-medium text-foreground">G</span>{" "}
            — press it, then a module letter, anywhere in the app.{" "}
            <Kbd>?</Kbd> or <Kbd>{shortcutLabel("⌘")}</Kbd> <Kbd>/</Kbd> reopens this sheet.
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => launchTour("welcome")}
              className="h-7 gap-1.5 px-2.5 text-[length:var(--t-12)]"
            >
              <Map className="size-3.5" strokeWidth={1.7} aria-hidden />
              Welcome tour
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => launchTour("first-session")}
              className="h-7 gap-1.5 px-2.5 text-[length:var(--t-12)]"
            >
              <MessagesSquare className="size-3.5" strokeWidth={1.7} aria-hidden />
              First session
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
