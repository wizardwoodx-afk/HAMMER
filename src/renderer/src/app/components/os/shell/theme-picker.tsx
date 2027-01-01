"use client";

/* ============================================================================
   SELFIMPULSE — Theme picker (the shared surface palette)
   ----------------------------------------------------------------------------
   Every surface the company can wear, one popover, two front doors: the
   rail's palette dial (side right) and the top bar's surface pill (bottom,
   end). A row per theme — three honest swatch dots (canvas, surface,
   accent), the name, a one-line character sketch, a sun/moon glyph for the
   family of light, and a check on the live surface. Keyboard-first: arrows
   walk the rows, Enter picks, Escape closes, focus never escapes. The
   footer keeps the old muscle memory alive — "Next surface" cycles the
   registry exactly the way the rail dial used to.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Moon, Sun, SunMedium } from '@/components/ui/icons';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  THEMES,
  getTheme,
  isThemeId,
  nextTheme,
  type ThemeEntry,
  type ThemeId,
} from "@/lib/themes";
import { TYPEFACES, useTypeface } from "@/lib/typeface";
import { useSelfImpulse, type Radiance } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

/* the two families, in display order — six themes, told in two rows */
const FAMILIES: { key: ThemeEntry["family"]; label: string }[] = [
  { key: "dark", label: "Dark" },
  { key: "light", label: "Light" },
];

/* ============================================================================
   useActiveTheme — <html data-theme> is the single source of truth.
   The registry has many doors (this palette, the command palette, the
   terminal, settings) and they all write the same attribute, so the
   picker watches the attribute itself: whichever door turns the glaze,
   the check and the dial move with it.
   ========================================================================= */

function useActiveTheme(): ThemeEntry {
  const storeTheme = useSelfImpulse((s) => s.theme);
  const [domTheme, setDomTheme] = useState<ThemeId>(storeTheme);

  useEffect(() => {
    const el = document.documentElement;
    const sync = () => {
      const value = el.getAttribute("data-theme");
      if (isThemeId(value)) setDomTheme(value);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  return getTheme(domTheme);
}

/* ============================================================================
   useActiveRadiance — <html data-radiance> is the source of truth, the same
   law as the theme attribute: the layout bootstrap paints it pre-paint and
   the store writes the same key, so the control watches the attribute and
   always shows the live calibration.
   ========================================================================= */

function useActiveRadiance(): Radiance {
  const storeRadiance = useSelfImpulse((s) => s.radiance);
  const [domRadiance, setDomRadiance] = useState<Radiance>(storeRadiance);

  useEffect(() => {
    const el = document.documentElement;
    const sync = () => {
      const value = el.getAttribute("data-radiance");
      if (value === "standard" || value === "bright") setDomRadiance(value);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ["data-radiance"] });
    return () => observer.disconnect();
  }, []);

  return domRadiance;
}

/* the two calibrations, in display order — the sun with a little less in
   it, and the sun with everything it has */
const RADIANCE_OPTIONS: { value: Radiance; label: string; icon: React.ReactNode }[] = [
  {
    value: "standard",
    label: "Standard",
    icon: <SunMedium className="size-3" strokeWidth={1.8} aria-hidden />,
  },
  {
    value: "bright",
    label: "Bright",
    icon: <Sun className="size-3" strokeWidth={1.8} aria-hidden />,
  },
];

/* ============================================================================
   ThemePicker — the shared popover. variant picks the front door:
   "rail" (the 52px spine's palette dial) or "topbar" (the header pill).
   ========================================================================= */

export function ThemePicker({ variant }: { variant: "rail" | "topbar" }) {
  const typeface = useTypeface((state) => state.id);
  const chooseTypeface = useTypeface((state) => state.choose);
  const [open, setOpen] = useState(false);
  const active = useActiveTheme();
  const setTheme = useSelfImpulse((s) => s.setTheme);
  const toggleTheme = useSelfImpulse((s) => s.toggleTheme);

  /* ——— keyboard law: the rows, not the panel, hold the focus ——— */
  const rowsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(
    THEMES.findIndex((t) => t.id === active.id),
    0,
  );

  const focusRow = (index: number) => {
    const row = rowsRef.current[index];
    if (!row) return;
    row.focus();
    row.scrollIntoView({ block: "nearest" });
  };

  const focusedRowIndex = () => {
    const row = document.activeElement as HTMLButtonElement | null;
    const index = rowsRef.current.indexOf(row);
    return index === -1 ? activeIndex : index;
  };

  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const count = THEMES.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRow((focusedRowIndex() + 1) % count);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusRow((focusedRowIndex() - 1 + count) % count);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusRow(count - 1);
    }
  };

  /* picking a row wears the surface and closes the palette: pick →
     bloom → gone (the crossfade glaze runs behind the closing panel) */
  const pick = (id: ThemeId) => {
    setTheme(id);
    setOpen(false);
  };

  const isRail = variant === "rail";
  const upcoming = getTheme(nextTheme(active.id));

  /* the trigger — PopoverTrigger must wrap the button directly; the
     rail's tooltip sits outside it (Slot-in-Slot), the house pattern */
  const trigger = isRail ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Theme: ${active.name} — open the surface palette`}
            className="flex size-9 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90"
          >
            {/* the palette dial — a swatch of the live glaze inside a
                half-moon; one press opens the whole palette */}
            <span
              aria-hidden
              className="relative block size-[18px] overflow-hidden rounded-full border border-current/30"
            >
              <span
                className="absolute inset-0 transition-colors duration-500"
                style={{ background: active.swatches.bg }}
              />
              <span
                className="absolute bottom-0 left-0 right-0 h-1/2 transition-colors duration-500"
                style={{ background: active.swatches.accent }}
              />
            </span>
          </button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <span className="font-medium">{active.name}</span>
        {/* primary-foreground-based, not muted-foreground: the pill is
            bg-primary, which goes dark-ink in the light glazes — a muted
            color from the page would vanish on it */}
        <span className="ml-1.5 text-primary-foreground/70">· open the palette</span>
      </TooltipContent>
    </Tooltip>
  ) : (
    <PopoverTrigger asChild>
      <button
        type="button"
        aria-label={`Theme: ${active.name} — open the surface palette`}
        className={cn(
          "flex h-8 items-center gap-2 rounded-[var(--shape-control)] border border-transparent bg-secondary/60 px-2",
          "text-muted-foreground transition-[background-color,border-color,color,transform] duration-200 ease-out",
          "hover:border-border hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
        )}
      >
        {/* the live glaze — a small canvas/surface/accent trifold */}
        <span
          aria-hidden
          className="flex size-4 overflow-hidden rounded-full ring-1 ring-border"
        >
          <span className="w-1/2" style={{ background: active.swatches.bg }} />
          <span className="w-1/4" style={{ background: active.swatches.surface }} />
          <span className="w-1/4" style={{ background: active.swatches.accent }} />
        </span>
        <span className="hidden text-xs lg:inline">{active.name}</span>
      </button>
    </PopoverTrigger>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {trigger}
      <PopoverContent
        side={isRail ? "right" : "bottom"}
        align="end"
        sideOffset={10}
        aria-label="Theme surfaces"
        onOpenAutoFocus={(e) => {
          /* the active row, not the panel, receives the operator */
          e.preventDefault();
          requestAnimationFrame(() => focusRow(activeIndex));
        }}
        className={cn(
          "theme-picker-panel panel-surface w-[23rem] overflow-hidden p-0",
          "border-border shadow-[var(--shadow-tint)]",
        )}
      >
        {/* ——— header ——— */}
        <div className="border-b border-border px-3.5 py-3">
          <p className="font-mono text-[length:var(--t-11)] font-semibold text-muted-foreground">
            Surfaces
          </p>
          <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
            One geometry — {THEMES.length} themes. Pick one and get back to work.
          </p>
        </div>

        {/* ——— the rows, grouped by family, walked by arrow keys ——— */}
        <div
          role="listbox"
          aria-label="Theme surfaces"
          onKeyDown={onListKeyDown}
          className="scrollbar-minimal max-h-[24.5rem] overflow-y-auto overscroll-contain p-1.5"
        >
          {FAMILIES.map((family, fi) => (
            <div key={family.key} role="group" aria-label={family.label}>
              {fi > 0 && (
                <div className="mx-2 my-1 h-px bg-border/60" role="presentation" />
              )}
              <p className="px-2 pb-1 pt-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                {family.label}
              </p>
              {THEMES.filter((t) => t.family === family.key).map((t) => {
                const index = THEMES.findIndex((row) => row.id === t.id);
                return (
                  <ThemeRow
                    key={t.id}
                    theme={t}
                    index={index}
                    isActive={t.id === active.id}
                    register={(el) => {
                      rowsRef.current[index] = el;
                    }}
                    onPick={pick}
                  />
                );
              })}
            </div>
          ))}
        </div>

        {/* ——— the typefaces: each pair set in itself ——— */}
        <div role="radiogroup" aria-label="Typeface" className="grid grid-cols-4 gap-1 border-t border-border p-2">
          {TYPEFACES.map((pair) => (
            <button
              key={pair.id}
              type="button"
              role="radio"
              aria-checked={typeface === pair.id}
              title={pair.note}
              onClick={() => chooseTypeface(pair.id)}
              className="si-type-choice focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <span aria-hidden>
                <b style={{ fontFamily: pair.serif }}>A</b>
                <i style={{ fontFamily: pair.sans }}>a</i>
              </span>
              <span style={{ fontFamily: pair.sans }}>{pair.name}</span>
            </button>
          ))}
        </div>

        {/* ——— radiance: the light calibration ——— */}
        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
          <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            Radiance
          </span>
          <RadianceToggle />
        </div>

        {/* ——— footer: the power user's dial ——— */}
        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
          <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            {active.label}
          </span>
          <button
            type="button"
            onClick={() => toggleTheme()}
            aria-label={`Next surface — ${upcoming.name}`}
            className="group flex min-h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-2 py-1.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]"
          >
            Next surface
            <span className="text-foreground/70 transition-colors duration-200 ease-out group-hover:text-foreground">
              {upcoming.name}
            </span>
            <ArrowRight
              className="size-3 transition-transform duration-200 ease-out group-hover:translate-x-0.5"
              strokeWidth={1.8}
              aria-hidden
            />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ============================================================================
   RadianceToggle — Standard | Bright, the light calibration
   ----------------------------------------------------------------------------
   Every surface ships a second, brighter calibration (see RADIANCE in
   globals.css); this picks which one the company wears. A radiogroup, so
   the keyboard law is native: arrows walk the two stops, the state rides
   aria-checked, and the choice persists through the store exactly the way
   a theme pick does.
   ========================================================================= */

function RadianceToggle() {
  const radiance = useActiveRadiance();
  const setRadiance = useSelfImpulse((s) => s.setRadiance);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const pick = (value: Radiance, focus: boolean) => {
    setRadiance(value);
    if (focus) {
      const index = RADIANCE_OPTIONS.findIndex((option) => option.value === value);
      optionRefs.current[index]?.focus();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      pick("bright", true);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      pick("standard", true);
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label="Radiance"
      onKeyDown={onKeyDown}
      className="flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/50 p-0.5"
    >
      {RADIANCE_OPTIONS.map((option, optionIndex) => {
        const isActive = option.value === radiance;
        return (
          <button
            key={option.value}
            ref={(el) => {
              optionRefs.current[optionIndex] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={`Radiance: ${option.label}`}
            tabIndex={isActive ? 0 : -1}
            onClick={() => pick(option.value, false)}
            className={cn(
              "flex min-h-7 items-center gap-1 rounded-[var(--shape-control)] px-2.5 py-1.5 text-[length:var(--t-12)] font-medium",
              "transition-[background-color,color,transform] duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.97]",
              isActive
                ? "bg-background text-foreground shadow-[var(--shadow-tint)]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================================
   ThemeRow — one surface, honestly painted
   ============================================================================ */

function ThemeRow({
  theme,
  index,
  isActive,
  register,
  onPick,
}: {
  theme: ThemeEntry;
  index: number;
  isActive: boolean;
  register: (el: HTMLButtonElement | null) => void;
  onPick: (id: ThemeId) => void;
}) {
  return (
    <button
      ref={register}
      type="button"
      role="option"
      aria-selected={isActive}
      tabIndex={-1}
      onClick={() => onPick(theme.id)}
      style={{ animationDelay: `${Math.min(index * 16, 240)}ms` }}
      className={cn(
        "theme-picker-row flex w-full items-center gap-2.5 rounded-xl px-2.5 py-[7px] text-left",
        "transition-[background-color,transform] duration-200 ease-out hover:bg-accent/60",
        "focus-visible:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]",
      )}
    >
      {/* the trifold — canvas, surface, accent, painted for real */}
      <span
        aria-hidden
        className="flex shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border/70 bg-secondary/40 p-[3px]"
      >
        <span
          className="size-2.5 rounded-full border border-black/10"
          style={{ background: theme.swatches.bg }}
        />
        <span
          className="size-2.5 rounded-full border border-black/10"
          style={{ background: theme.swatches.surface }}
        />
        <span
          className="size-2.5 rounded-full"
          style={{ background: theme.swatches.accent }}
        />
      </span>

      {/* name, house label, character sketch */}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
            {theme.name}
          </span>
          <span className="shrink-0 truncate text-[length:var(--t-11)] text-muted-foreground">
            {theme.label}
          </span>
        </span>
        <span className="mt-0.5 block truncate text-[length:var(--t-11)] leading-snug text-muted-foreground">
          {theme.description}
        </span>
      </span>

      {/* the family of light */}
      {theme.light ? (
        <Sun
          className="size-3 shrink-0 text-muted-foreground"
          strokeWidth={1.8}
          aria-hidden
        />
      ) : (
        <Moon
          className="size-3 shrink-0 text-muted-foreground"
          strokeWidth={1.8}
          aria-hidden
        />
      )}
      <span className="sr-only">{theme.light ? "light surface" : "dark surface"}</span>

      {/* the live surface wears the check */}
      <Check
        className={cn(
          "size-3.5 shrink-0 text-ring transition-[transform,opacity] duration-200 ease-out",
          isActive ? "scale-100 opacity-100" : "scale-50 opacity-0",
        )}
        strokeWidth={2.4}
        aria-hidden
      />
    </button>
  );
}
