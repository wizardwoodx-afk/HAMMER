"use client";

/* ============================================================================
   SETTINGS — Shared vocabulary
   ----------------------------------------------------------------------------
   The pieces every settings section speaks: labeled panels (labels above
   inputs — this is a system of record), the three button weights, neutral
   and toggleable chips, and the destructive-confirm dialog that guards every
   irreversible-looking control in the module.
   ========================================================================= */

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { RingLoader } from "@/components/loaders/ring-loader";
import { useId, type ReactNode } from "react";
import { type LucideIcon } from '@/components/ui/icons';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Panels & fields
   ———————————————————————————————————————————————————————— */


export {
  ConfirmDialog,
  FieldLabel,
  InfoChip,
  TextInput,
  ToggleChip,
} from "../../shared/vocab";
/** A settings section: one boxed card, the same shape SettingsSection draws,
 *  so a page reads as a stack of cards however its sections were built. */
export function PanelCard({
  title,
  description,
  actions,
  children,
  tone = "neutral",
  className,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  tone?: "neutral" | "danger";
  className?: string;
}) {
  return (
    <section
      className={cn(
        "rounded-[14px] border border-border/50 bg-card/50 px-5 py-4",
        tone === "danger" && "border-destructive/35 bg-destructive/[0.04]",
        className,
      )}
    >
      {(title || actions) && (
        <div className="mb-3.5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h3 className="text-[length:var(--t-16)] font-semibold tracking-tight text-foreground">{title}</h3>
            )}
            {description && (
              <p className="mt-1.5 max-w-xl text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {actions && <div className="shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** A read-only value line — slugs, keys, anything the manifest owns. */
export function MonoValue({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2.5 py-1.5 font-mono text-[length:var(--t-12)] text-foreground/85",
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Buttons
   ———————————————————————————————————————————————————————— */

const BUTTON_BASE =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--shape-control)] px-3.5 text-[length:var(--t-13)] font-medium transition-[background-color,color,border-color,transform] duration-200 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] active:duration-100 disabled:pointer-events-none disabled:opacity-50";

/** The one accent button — used at most once per section. `chamfer` cuts the
    signature top-right corner on a fill layer, so the focus ring stays whole. */
export function PrimaryButton({
  icon: Icon,
  spinning,
  chamfer,
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  spinning?: boolean;
  chamfer?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        BUTTON_BASE,
        chamfer
          ? "group relative bg-transparent text-background hover:bg-transparent"
          : "si-key-primary bg-primary text-primary-foreground hover:bg-primary/90",
        className,
      )}
    >
      {chamfer && (
        <span
          aria-hidden
          className="absolute inset-0 rounded-[inherit] shape-chamfer bg-ring transition-colors duration-200 ease-out group-hover:bg-ring/90"
        />
      )}
      <span className="relative inline-flex items-center gap-1.5">
        {spinning ? <RingLoader size={14} /> : Icon && <Icon className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />}
        <span className={cn("inline-flex items-center gap-1.5", spinning && "shine-text")}>{children}</span>
      </span>
    </button>
  );
}

/** Ghost button — the default weight for settings actions. */
export function GhostButton({
  icon: Icon,
  spinning,
  tone = "neutral",
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  spinning?: boolean;
  tone?: "neutral" | "danger";
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        BUTTON_BASE,
        "border border-border bg-card text-foreground/85 hover:bg-accent/60 hover:text-foreground",
        tone === "danger" &&
          "border-destructive/25 text-destructive hover:bg-destructive/10 hover:text-destructive",
        className,
      )}
    >
      {spinning ? <RingLoader size={14} /> : Icon && <Icon className="size-3.5" strokeWidth={1.7} aria-hidden />}
      <span>{spinning && typeof children === "string" ? <LiveWord text={children} /> : children}</span>
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   Chips
   ———————————————————————————————————————————————————————— */

/** The intro line above each tab's content. */
export function TabIntro({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="max-w-2xl">
      <h2 className="text-[length:var(--t-20)] font-semibold leading-tight tracking-tight text-foreground">
        {title}
      </h2>
      <p className="mt-1.5 text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Row grammar
   ------------------------------------------------------------------
   Every setting is the same row: a title, one muted line that says
   what it does, and one right-aligned control. Rows live in a
   grouped card with hairline separators, under a small muted caps
   label. Controls share one right edge across the whole section.
   ———————————————————————————————————————————————————————— */

/**
 * A labelled group of setting rows. The label is the small muted caps
 * line above the card; the card is a tone step with hairline dividers,
 * never a heavy border.
 */
export function SettingsSection({
  label,
  hint,
  children,
  footer,
  className,
  cardClassName,
}: {
  label?: string;
  hint?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  cardClassName?: string;
}) {
  return (
    <section className={cn("space-y-2", className)} aria-label={label}>
      {label && (
        <h3 className="flex items-baseline gap-2 px-1 text-[length:var(--t-11)] font-semibold text-muted-foreground">
          {label}
          {hint && (
            <span className="font-normal normal-case tracking-normal text-muted-foreground">
              {hint}
            </span>
          )}
        </h3>
      )}
      <div
        className={cn(
          "overflow-hidden rounded-[14px] border border-border/50 bg-card/50",
          cardClassName,
        )}
      >
        <div className="divide-y divide-border/50">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/50 px-4 py-3">
            {footer}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * One setting row: optional leading icon, title (medium), one muted
 * line of description, and a right-aligned control. A disabled row
 * says why it cannot be changed instead of pretending to work.
 * `children` render below the row, inside the same card cell.
 */
export function SettingRow({
  icon: Icon,
  title,
  description,
  control,
  children,
  disabled = false,
  disabledReason,
  className,
  controlClassName,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  controlClassName?: string;
}) {
  return (
    <div
      className={cn("px-5 py-4 transition-colors duration-150", className)}
      data-disabled={disabled || undefined}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        {/* a fixed icon column, present with or without an icon, so titles
            line up down the whole card */}
        <span aria-hidden className="grid w-5 shrink-0 place-items-center">
          {Icon && (
            <Icon
              className={cn(
                "size-4",
                disabled ? "text-muted-foreground/50" : "text-muted-foreground",
              )}
              strokeWidth={1.7}
            />
          )}
        </span>
        <div className={cn("min-w-0 flex-1 basis-48", disabled && "opacity-70")}>
          <p className="text-[length:var(--t-13)] font-medium leading-snug text-foreground">
            {title}
          </p>
          {description && (
            <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {description}
            </p>
          )}
          {disabled && disabledReason && (
            <p className="mt-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground/70">
              {disabledReason}
            </p>
          )}
        </div>
        {control && (
          <div
            className={cn(
              "flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2",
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

/** A row whose control is a switch, wired to a real value. */
export function ToggleRow({
  icon,
  title,
  description,
  checked,
  onCheckedChange,
  disabled = false,
  disabledReason,
  ariaLabel,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
  ariaLabel?: string;
}) {
  const id = useId();
  return (
    <SettingRow
      icon={icon}
      title={title}
      description={description}
      disabled={disabled}
      disabledReason={disabledReason}
      control={
        <Switch
          id={id}
          aria-label={ariaLabel ?? title}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      }
    />
  );
}

/** A row whose control is a select of plain options. */
export function SelectRow<T extends string>({
  icon,
  title,
  description,
  value,
  onValueChange,
  options,
  placeholder,
  disabled = false,
  disabledReason,
  ariaLabel,
  controlClassName,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  value?: T;
  onValueChange?: (next: T) => void;
  options?: { value: T; label: string }[];
  placeholder?: string;
  disabled?: boolean;
  disabledReason?: string;
  ariaLabel?: string;
  controlClassName?: string;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <SettingRow
      icon={icon}
      title={title}
      description={description}
      disabled={disabled}
      disabledReason={disabledReason}
      controlClassName={controlClassName}
      control={
        children ?? (
          <Select
            value={value}
            onValueChange={(next) => onValueChange?.(next as T)}
            disabled={disabled}
          >
            <SelectTrigger
              id={id}
              aria-label={ariaLabel ?? title}
              className="h-8 w-[190px] rounded-lg border-border bg-secondary/50 text-[length:var(--t-12)]"
            >
              <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
              {(options ?? []).map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
    />
  );
}

/** A row whose control is a single action. */
export function ActionRow({
  icon,
  title,
  description,
  action,
  actionLabel,
  onAction,
  disabled = false,
  disabledReason,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  return (
    <SettingRow
      icon={icon}
      title={title}
      description={description}
      disabled={disabled}
      disabledReason={disabledReason}
      control={
        action ?? (
          <GhostButton onClick={onAction} disabled={disabled}>
            {actionLabel}
          </GhostButton>
        )
      }
    />
  );
}

/** A right-aligned read-only value for a row's control slot. */
export function SettingValue({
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
        "inline-flex max-w-[240px] items-center truncate text-[length:var(--t-12)]",
        mono && "font-mono",
        toneClass,
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The one status pill: a hairline tone, a dot, a short label. */
export function StatusPill({
  children,
  tone = "neutral",
  dot = true,
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "warning" | "danger" | "accent";
  dot?: boolean;
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: "border-border bg-secondary/50 text-muted-foreground",
    success: "border-success/30 bg-success/10 text-success",
    warning: "border-warning/40 bg-warning/10 text-warning",
    danger: "border-destructive/30 bg-destructive/10 text-destructive",
    accent: "border-ring/25 bg-ring/10 text-foreground",
  };
  const dots: Record<string, string> = {
    neutral: "bg-muted-foreground/60",
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-destructive",
    accent: "bg-ring",
  };
  return (
    <span
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full border px-2 text-[length:var(--t-11)] font-medium",
        tones[tone],
        className,
      )}
    >
      {dot && <span aria-hidden className={cn("size-1.5 rounded-full", dots[tone])} />}
      {children}
    </span>
  );
}
