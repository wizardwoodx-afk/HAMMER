"use client";

/* ============================================================================
   AGENTS module — settings row grammar
   ----------------------------------------------------------------------------
   The house pattern from the Settings module, mirrored locally so the agents
   module keeps its own folder boundary: a small caps label above a grouped
   card, hairline dividers, one title + one muted line + one right-aligned
   control per row. A disabled row always says WHY it cannot be changed
   instead of pretending to work.
   ========================================================================= */

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Lock, type LucideIcon } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Group card
   ———————————————————————————————————————————————————————— */

/**
 * A labelled group of setting rows. The label is the small muted caps line
 * above the card; the card is a tone step with hairline dividers. A group can
 * be an anchor (`id`) and can collapse: the label then becomes a disclosure
 * button carrying aria-expanded/aria-controls, and the body stays mounted but
 * hidden so an in-page jump can always find its rows.
 */
export function SettingsGroup({
  id,
  label,
  hint,
  children,
  footer,
  className,
  collapsible = false,
  expanded = true,
  onToggle,
  highlighted = false,
}: {
  id?: string;
  label?: string;
  hint?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  highlighted?: boolean;
}) {
  const bodyId = id ? `${id}-body` : undefined;
  return (
    <section
      id={id}
      className={cn("scroll-mt-4 space-y-2", className)}
      aria-label={label}
      data-revealed={highlighted || undefined}
      hidden={!collapsible && !expanded}
    >
      {label && !(id && !collapsible) && (
        <h3 className="flex items-baseline gap-2 px-1 text-[length:var(--t-12)] font-semibold tracking-[0.02em] text-muted-foreground">
          {collapsible ? (
            <button
              type="button"
              aria-label={label}
              aria-expanded={expanded}
              aria-controls={bodyId}
              onClick={onToggle}
              className={cn(
                "group flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--shape-control)] text-left",
                "transition-colors duration-150 hover:text-foreground",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              )}
            >
              <ChevronDown
                className={cn(
                  "size-3.5 shrink-0 self-center transition-transform duration-200 motion-reduce:transition-none",
                  !expanded && "-rotate-90",
                )}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="truncate">{label}</span>
              {hint && (
                <span className="truncate text-[length:var(--t-11)] font-normal tracking-normal text-muted-foreground">
                  {hint}
                </span>
              )}
            </button>
          ) : (
            <>
              {label}
              {hint && (
                <span className="text-[length:var(--t-11)] font-normal tracking-normal text-muted-foreground">
                  {hint}
                </span>
              )}
            </>
          )}
        </h3>
      )}
      <div
        id={bodyId}
        hidden={!expanded}
        className={cn(
          id && !collapsible ? "si-room-body" : "si-sheet transition-[box-shadow] duration-300",
          highlighted && "ring-2 ring-ring/40",
        )}
      >
        <div className="agent-settings-list">{children}</div>
        {footer && <div className="border-t border-border/50 px-4 py-3">{footer}</div>}
      </div>
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   One row
   ———————————————————————————————————————————————————————— */

/**
 * One setting row: optional leading icon, title (medium), one muted line,
 * and a right-aligned control. `children` render below the row inside the
 * same card cell (editors, toggles, pickers). An anchored row is focusable
 * programmatically (tabIndex -1) so a search jump can always land somewhere,
 * and `highlighted` is the brief flash after such a jump.
 */
export function SettingsRow({
  anchor,
  highlighted = false,
  icon: Icon,
  title,
  description,
  control,
  children,
  disabled = false,
  disabledReason,
  loud = false,
  className,
  controlClassName,
}: {
  anchor?: string;
  highlighted?: boolean;
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  /** the line under the title is a problem to be read now, not a help text */
  loud?: boolean;
  className?: string;
  controlClassName?: string;
}) {
  /* a row is its name and its value. What it means is one press away, stays in
     the page for screen readers, and shows by itself when it matters. */
  const [told, setTold] = useState(false);
  const telling = told || loud || highlighted || Boolean(children);
  return (
    <div
      id={anchor}
      data-settings-id={anchor}
      data-revealed={highlighted || undefined}
      tabIndex={anchor ? -1 : undefined}
      className={cn(
        "relative px-3.5 py-2 transition-colors duration-500 focus:outline-none",
        highlighted && "bg-ring/10",
        className,
      )}
      data-disabled={disabled || undefined}
    >
      <div className="flex min-h-6 items-center gap-3">
        {Icon && (
          <Icon
            className={cn(
              "size-4 shrink-0",
              disabled ? "text-muted-foreground/50" : "text-muted-foreground",
            )}
            strokeWidth={1.7}
            aria-hidden
          />
        )}
        <div
          className={cn(
            "min-w-0 flex-1",
            disabled && "opacity-70",
            (description || disabledReason) && "cursor-help",
          )}
          onClick={() => setTold((open) => !open)}
        >
          <p className="text-[length:var(--t-13)] font-medium leading-snug text-foreground">
            {title}
          </p>
          {description && (
            <p className={cn("text-[length:var(--t-12)] leading-relaxed text-muted-foreground", telling ? "mt-0.5" : "sr-only")}>
              {description}
            </p>
          )}
          {disabled && disabledReason && (
            <p className={cn("text-[length:var(--t-12)] leading-relaxed text-muted-foreground", telling ? "mt-1" : "sr-only")}>
              {disabledReason}
            </p>
          )}
        </div>
        {control && (
          <div
            className={cn(
              "flex shrink-0 items-center justify-end gap-2",
              disabled && "opacity-60",
              controlClassName,
            )}
          >
            {control}
          </div>
        )}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Anchored field block
   ———————————————————————————————————————————————————————— */

/**
 * A stacked field (label + editor) that is also a search anchor: same id,
 * flash and programmatic focus contract as `SettingsRow`, for fields that are
 * not rows themselves.
 */
export function SettingsField({
  anchor,
  highlighted = false,
  className,
  children,
}: {
  anchor?: string;
  highlighted?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={anchor}
      data-settings-id={anchor}
      data-revealed={highlighted || undefined}
      tabIndex={anchor ? -1 : undefined}
      className={cn(
        "rounded-lg transition-colors duration-500 focus:outline-none",
        highlighted && "bg-ring/10",
        className,
      )}
    >
      {children}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Controls
   ———————————————————————————————————————————————————————— */

/** A right-aligned read-only value for a row's control slot. */
export function ValueText({
  children,
  mono = false,
  tone = "muted",
  className,
  title,
}: {
  children: ReactNode;
  mono?: boolean;
  tone?: "muted" | "foreground" | "success" | "warning" | "danger";
  className?: string;
  title?: string;
}) {
  const toneClass =
    tone === "foreground"
      ? "text-foreground"
      : tone === "success"
        ? "text-success"
        : tone === "warning"
          ? "text-warning"
          : tone === "danger"
            ? "text-destructive"
            : "text-muted-foreground";
  return (
    <span
      title={title}
      className={cn(
        "inline-block max-w-[170px] items-center truncate text-[length:var(--t-13)] tabular-nums",
        mono && "font-mono",
        toneClass,
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The chevron that opens a real surface (a module, a settings tab, a detail
 * tab) or expands an inline editor. Disabled when the surface is not there.
 */
export function RowLink({
  label,
  onClick,
  disabled = false,
  expanded,
}: {
  label: string;
  /** Omitted when a surrounding popover trigger supplies the click. */
  onClick?: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground",
        "transition-[background-color,color,transform] duration-200 ease-out motion-reduce:transition-none",
        "hover:bg-accent/60 hover:text-foreground active:scale-90 active:duration-100",
        "disabled:pointer-events-none disabled:opacity-40",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
      )}
    >
      <ChevronRight
        className={cn(
          "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
          expanded && "rotate-90",
        )}
        strokeWidth={1.7}
        aria-hidden
      />
    </button>
  );
}

/** A locked fact: the engine choice that cannot be changed after creation. */
export function LockedPill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
      <Lock className="size-3" strokeWidth={1.7} aria-hidden />
      {children}
    </span>
  );
}

/** The one text field style; read-only fields say so by staying disabled. */
const FIELD_CLASS =
  "w-full rounded-lg border border-border bg-secondary/50 px-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 focus:border-ring/40 focus:outline-none";

/** A manifest field the operator cannot edit here. */
export function ReadOnlyField({
  id,
  label,
  value,
  multiline = false,
  rows = 3,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
}) {
  return multiline ? (
    <textarea
      id={id}
      aria-label={label}
      readOnly
      disabled
      rows={rows}
      value={value}
      placeholder={placeholder}
      className={cn(FIELD_CLASS, "min-h-16 resize-none py-2 leading-relaxed")}
    />
  ) : (
    <input
      id={id}
      aria-label={label}
      readOnly
      disabled
      value={value}
      placeholder={placeholder}
      className={cn(FIELD_CLASS, "h-8")}
    />
  );
}
