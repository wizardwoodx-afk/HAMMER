"use client";

import { usePageTitle } from "./page-title";
import { useRef, Fragment, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Primitives kit
   The shared vocabulary every module speaks: page headers, stat cards,
   status badges, avatars, chips, empty states. Monochrome surfaces, hairline
   borders, one blue accent — if a module needs a piece the shell already
   has, it lives here.
   ========================================================================= */

/* ————————————————————————————————————————————————————————
   Page scaffolding
   ———————————————————————————————————————————————————————— */

export function PageScroll({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:px-6", className)}>{children}</div>;
}

export function PageHeader({
  title,
  subtitle,
  actions,
  meta,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** small meta row under the title (counts, filters summary) */
  meta?: ReactNode;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  usePageTitle(heading);
  return (
    /* flex-wrap + a floored title basis: wide action groups (e.g. the
       Analytics tab bar) drop BELOW the title block instead of crushing
       it to a word-per-line column at narrow widths. */
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between", className)}>
      <div className="min-w-0 flex-[1_1_16rem]">
        <h1 ref={heading} className="font-serif text-[1.625rem] text-balance [overflow-wrap:anywhere] font-medium leading-tight tracking-[-0.015em] text-foreground">{title}</h1>
        {subtitle && (
          <p className="mt-1 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            {subtitle}
          </p>
        )}
        {meta && <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">{meta}</div>}
      </div>
      {actions && <div className="flex min-w-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionHeading({
  label,
  count,
  actions,
  className,
}: {
  label: string;
  count?: number | string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between", className)}>
      <h2 className="flex items-baseline gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        {label}
        {count != null && (
          <span className="text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">{count}</span>
        )}
      </h2>
      {actions}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Status & identity
   ———————————————————————————————————————————————————————— */

const STATUS_TONES: Record<string, string> = {
  running: "bg-ring/12 text-ring border-ring/25",
  active: "bg-success/12 text-success border-success/25",
  working: "bg-ring/12 text-ring border-ring/25",
  done: "bg-success/12 text-success border-success/25",
  merged: "bg-success/12 text-success border-success/25",
  approved: "bg-success/12 text-success border-success/25",
  connected: "bg-success/12 text-success border-success/25",
  in_progress: "bg-ring/12 text-ring border-ring/25",
  verifying: "bg-chart-4/12 text-chart-4 border-chart-4/25",
  waiting: "bg-warning/12 text-warning border-warning/25",
  changes_requested: "bg-warning/12 text-warning border-warning/25",
  sleeping: "bg-muted text-muted-foreground border-border",
  paused: "bg-muted text-muted-foreground border-border",
  stopped: "bg-muted text-muted-foreground border-border",
  disconnected: "bg-muted text-muted-foreground border-border",
  closed: "bg-muted text-muted-foreground border-border",
  draft: "bg-muted text-muted-foreground border-border",
  queued: "bg-muted text-muted-foreground border-border",
  available: "bg-muted text-muted-foreground border-border",
  building: "bg-ring/12 text-ring border-ring/25",
  provisioning: "bg-ring/12 text-ring border-ring/25",
  waking: "bg-ring/12 text-ring border-ring/25",
  error: "bg-destructive/12 text-destructive border-destructive/25",
  failed: "bg-destructive/12 text-destructive border-destructive/25",
  degraded: "bg-warning/12 text-warning border-warning/25",
  rate_limited: "bg-warning/12 text-warning border-warning/25",
  blocked: "bg-destructive/12 text-destructive border-destructive/25",
  open: "bg-ring/12 text-ring border-ring/25",
};

const DOTS: Record<string, string> = {
  running: "bg-ring",
  working: "bg-ring",
  building: "bg-ring",
  provisioning: "bg-ring",
  waking: "bg-ring",
  in_progress: "bg-ring",
  open: "bg-ring",
  active: "bg-success",
  done: "bg-success",
  merged: "bg-success",
  approved: "bg-success",
  connected: "bg-success",
  waiting: "bg-warning",
  changes_requested: "bg-warning",
  verifying: "bg-chart-4",
  sleeping: "bg-muted-foreground/60",
  paused: "bg-muted-foreground/60",
  stopped: "bg-muted-foreground/60",
  disconnected: "bg-muted-foreground/60",
  closed: "bg-muted-foreground/60",
  draft: "bg-muted-foreground/60",
  queued: "bg-muted-foreground/60",
  available: "bg-muted-foreground/60",
  error: "bg-destructive",
  failed: "bg-destructive",
  blocked: "bg-destructive",
  /* the agents module's presence vocabulary, same dot meanings */
  idle: "bg-success",
  offline: "bg-muted-foreground/60",
  attention: "bg-warning",
  thinking: "bg-warning",
};

/** The dot tone for a status id - one presence vocabulary for every avatar. */
export function presenceDotTone(status: string): string {
  return DOTS[status] ?? "bg-muted-foreground/60";
}

export function StatusBadge({
  status,
  label,
  pulse,
  className,
}: {
  status: string;
  label?: string;
  pulse?: boolean;
  className?: string;
}) {
  const tone = STATUS_TONES[status] ?? "bg-muted text-muted-foreground border-border";
  const dot = DOTS[status] ?? "bg-muted-foreground/60";
  const shouldPulse = pulse ?? (status === "running");
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1.5 rounded-[var(--shape-control)] border px-2 text-[length:var(--t-11)] font-medium capitalize",
        tone,
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", dot, shouldPulse && "os-status-pulse")} aria-hidden />
      {label ?? status.replace(/_/g, " ")}
    </span>
  );
}

/* ——— the one avatar primitive every agent surface draws through
   ----------------------------------------------------------------------------
   One scale, seven rungs, shared by the agents module, the chat chip and every
   module that lists a worker: xs 18 (inline / tab), sm 24 (rail / header),
   md 30 (roster row / card), lg 44 (identity panel), xl 64 (card), 2xl 104
   (tile), 3xl 148 (portrait).
   A legacy numeric size snaps to the nearest rung instead of inventing one.
   The frame owns the size, the presence dot and the accessible name; the
   `variant` picks the density: face (a portrait drawing), glyph (the toned
   letter disc) or plate (the letter on a panel-inset plate). Every variant is
   `data-avatar-primitive`; only a drawn face is also `data-agent-avatar`. */

export const AGENT_AVATAR_SIZE = {
  xs: 18,
  sm: 24,
  md: 30,
  lg: 44,
  xl: 64,
  "2xl": 104,
  "3xl": 148,
} as const;

export type AgentAvatarSizeToken = keyof typeof AGENT_AVATAR_SIZE;
export type AgentAvatarSize = AgentAvatarSizeToken | number;

/** The token a size resolves to: itself, or the nearest rung for a number. */
export function agentAvatarSizeToken(size: AgentAvatarSize = "md"): AgentAvatarSizeToken {
  if (typeof size === "string" && size in AGENT_AVATAR_SIZE) return size;
  const px = typeof size === "number" && Number.isFinite(size) ? size : AGENT_AVATAR_SIZE.md;
  let best: AgentAvatarSizeToken = "md";
  for (const token of Object.keys(AGENT_AVATAR_SIZE) as AgentAvatarSizeToken[]) {
    if (Math.abs(AGENT_AVATAR_SIZE[token] - px) < Math.abs(AGENT_AVATAR_SIZE[best] - px)) {
      best = token;
    }
  }
  return best;
}

/** The px edge for a size: a rung's width, or the nearest rung's for a number. */
export function agentAvatarPixels(size: AgentAvatarSize = "md"): number {
  return AGENT_AVATAR_SIZE[agentAvatarSizeToken(size)];
}

/** The presence dot: a quarter of the avatar, never under 6px (below that it
 *  is thinner than its own ring). One formula for every surface. */
export function avatarStatusDotSize(size: AgentAvatarSize = "md"): number {
  return Math.max(6, Math.round(agentAvatarPixels(size) * 0.25));
}

const AVATAR_GLYPH_TEXT: Record<AgentAvatarSizeToken, string> = {
  xs: "text-[length:var(--t-11)]",
  sm: "text-[length:var(--t-11)]",
  md: "text-[length:var(--t-12)]",
  lg: "text-[length:var(--t-13)]",
  xl: "text-[length:var(--t-16)]",
  "2xl": "text-[length:var(--t-20)]",
  "3xl": "text-[length:var(--t-20)]",
};

const AVATAR_TONES = [
  "bg-ring/12 text-ring ring-1 ring-ring/20",
  "bg-chart-3/12 text-chart-3 ring-1 ring-chart-3/20",
  "bg-chart-4/12 text-chart-4 ring-1 ring-chart-4/20",
  "bg-chart-6/12 text-chart-6 ring-1 ring-chart-6/20",
  "bg-success/12 text-success ring-1 ring-success/20",
  "bg-warning/12 text-warning ring-1 ring-warning/20",
] as const;

export type AgentAvatarVariant = "face" | "glyph" | "plate";

export interface AgentAvatarProps {
  /** One rung of AGENT_AVATAR_SIZE; a number snaps to the nearest rung. */
  size?: AgentAvatarSize;
  /** Density variant: face = a portrait drawing only, glyph = the toned
   *  letter disc, plate = the letter on a panel-inset plate. */
  variant?: AgentAvatarVariant;
  glyph?: string;
  name?: string;
  accentIndex?: number;
  /** Presence/status id; the dot tone is DOTS[id] when known. */
  status?: string;
  /** Overrides the dot's tone class (a surface with its own status palette). */
  statusToneClassName?: string;
  /** Accessible name; omitted means decorative. */
  label?: string;
  className?: string;
  /** Ring colour around the presence dot. */
  statusRingClassName?: string;
  /** Extra classes for the presence dot (a surface's glow or offset). */
  statusClassName?: string;
  /** Face variant: the drawing layers, rendered in order. */
  children?: ReactNode;
  /** Face variant: the resolved layer ids, published as data attributes. */
  /** who this is, so a face can travel between two screens */
  carry?: string;
  faceMeta?: { expression?: string };
}

export function AgentAvatar({
  size = "md",
  variant = "glyph",
  glyph,
  name,
  accentIndex = 0,
  status,
  statusToneClassName,
  label,
  className,
  statusRingClassName,
  statusClassName,
  children,
  faceMeta,
  carry,
}: AgentAvatarProps) {
  const token = agentAvatarSizeToken(size);
  const px = AGENT_AVATAR_SIZE[token];
  const dot = avatarStatusDotSize(size);

  const frame = (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : variant === "face" ? true : undefined}
      data-avatar-primitive
      data-agent-avatar={variant === "face" ? true : undefined}
      data-avatar-size={px}
      data-carry={carry}
      data-avatar-variant={variant}
      data-avatar-expression={faceMeta?.expression}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: px, height: px }}
    >
      {variant === "face" ? (
        children
      ) : variant === "plate" ? (
        <span
          aria-hidden
          className="panel-inset flex size-full select-none items-center justify-center font-serif leading-none text-primary"
          style={{ borderRadius: "var(--radius-xl)", fontSize: Math.round(px * 0.44) }}
        >
          {glyph}
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "flex size-full items-center justify-center rounded-full font-bold",
            AVATAR_GLYPH_TEXT[token],
            AVATAR_TONES[
              ((accentIndex % AVATAR_TONES.length) + AVATAR_TONES.length) % AVATAR_TONES.length
            ],
          )}
        >
          {glyph}
        </span>
      )}
      {status && (
        <>
          <span
            aria-hidden
            data-presence-dot
            className={cn(
              "absolute bottom-0 right-0 rounded-full ring-2",
              statusToneClassName ?? presenceDotTone(status),
              statusRingClassName ?? (variant === "plate" ? "ring-card" : "ring-background"),
              variant === "glyph" && status === "running" && "os-status-pulse",
              statusClassName,
            )}
            style={{ width: dot, height: dot }}
          />
          {variant === "glyph" && <span className="sr-only">{status.replace(/_/g, " ")}</span>}
        </>
      )}
    </span>
  );

  if (variant !== "glyph" || !name) return frame;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{frame}</TooltipTrigger>
      <TooltipContent side="top">{name}</TooltipContent>
    </Tooltip>
  );
}

const SOURCE_GLYPHS: Record<string, string> = {
  web: "W",
  slack: "#",
  teams: "T",
  email: "@",
  trigger: "!",
  webhook: "≡",
  loop: "↻",
  handoff: "⇄",
  api: "API",
};

export function SourceBadge({ source, className }: { source: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "inline-flex h-5 w-5 items-center justify-center rounded-full border border-border bg-secondary/60 font-mono text-[length:var(--t-11)] font-semibold text-muted-foreground",
            className,
          )}
        >
          {SOURCE_GLYPHS[source] ?? "·"}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">Source: {source}</TooltipContent>
    </Tooltip>
  );
}

export function TagChip({
  children,
  colorToken,
  onRemove,
  removeLabel,
  className,
}: {
  children: ReactNode;
  colorToken?: string;
  onRemove?: () => void;
  /** Accessible name for the remove button; defaults to "Remove <tag>". */
  removeLabel?: string;
  className?: string;
}) {
  const removeName =
    removeLabel ??
    (typeof children === "string" || typeof children === "number" ? `Remove ${children}` : "Remove");
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1 rounded-md border px-2 text-[length:var(--t-12)] font-medium",
        colorToken
          ? "border-transparent"
          : "border-border bg-secondary/60 text-muted-foreground",
        className,
      )}
      style={colorToken ? { color: `var(--${colorToken})`, background: `color-mix(in oklch, var(--${colorToken}) 8%, transparent)` } : undefined}
    >
      {colorToken && (
        <span className="size-1.5 rounded-full" style={{ background: `var(--${colorToken})` }} aria-hidden />
      )}
      {children}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeName}
          className="ml-0.5 inline-flex size-4 items-center justify-center rounded-full opacity-70 transition-[opacity,transform] duration-150 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-90"
        >
          ×
        </button>
      )}
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Stats & numbers
   ———————————————————————————————————————————————————————— */

export function StatCard({
  label,
  value,
  delta,
  deltaIntent = "auto",
  icon,
  footer,
  onClick,
  className,
  style,
}: {
  label: string;
  value: ReactNode;
  delta?: number;
  deltaIntent?: "auto" | "good" | "bad" | "flat";
  icon?: LucideIcon;
  footer?: ReactNode;
  onClick?: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const intent =
    deltaIntent === "auto"
      ? delta == null || delta === 0
        ? "flat"
        : delta > 0
          ? "good"
          : "bad"
      : deltaIntent;
  const DeltaIcon =
    intent === "good" ? ArrowUpRight : intent === "bad" ? ArrowDownRight : Minus;
  const Icon = icon;
  /* A clickable card is a control: without the button role, a tab stop and
     Enter/Space it was reachable by mouse only. */
  const interactive = onClick != null;
  return (
    <div
      onClick={onClick}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              onClick?.();
            }
          : undefined
      }
      style={style}
      onPointerMove={(e) => {
        /* the living sheen — a soft light tracks the pointer across the card */
        const el = e.currentTarget;
        const rect = el.getBoundingClientRect();
        el.style.setProperty("--spec-x", `${Math.round(e.clientX - rect.left)}px`);
        el.style.setProperty("--spec-y", `${Math.round(e.clientY - rect.top)}px`);
      }}
      className={cn(
        "panel-surface os-specular group relative overflow-hidden p-4",
        "transition-[transform,border-color] duration-150 ease-out",
        onClick &&
          "cursor-pointer hover:-translate-y-0.5 hover:border-foreground/20 active:translate-y-0 active:duration-100 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
          {label}
        </p>
        {Icon && (
          <Icon
            className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground/70"
            strokeWidth={1.7}
          />
        )}
      </div>
      <p className="mt-2 text-[length:var(--t-28)] font-semibold leading-none tabular-nums tracking-[-0.03em] text-foreground">
        {value}
      </p>
      <div className="mt-1.5 flex h-4 items-center">
        {delta != null && delta !== 0 && (
          <span
            className={cn(
              "flex items-center gap-0.5 text-[length:var(--t-11)] font-medium tabular-nums",
              intent === "good" && "text-success",
              intent === "bad" && "text-warning",
              intent === "flat" && "text-muted-foreground",
            )}
          >
            <DeltaIcon className="size-3" strokeWidth={2.2} />
            {delta > 0 ? "+" : "−"}
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
        {footer && <span className="text-[length:var(--t-11)] text-muted-foreground">{footer}</span>}
      </div>
    </div>
  );
}

export function KeyValue({
  items,
  columns = 2,
  className,
}: {
  items: { key: string; value: ReactNode }[];
  columns?: 1 | 2 | 3;
  className?: string;
}) {
  const cols = { 1: "grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3" } as const;
  return (
    <dl className={cn("grid grid-cols-1 gap-px overflow-hidden rounded-xl border bg-border", cols[columns], className)}>
      {items.map((item) => (
        <div key={item.key} className="flex flex-col gap-0.5 bg-card px-3 py-2.5">
          <dt className="text-[length:var(--t-11)] font-medium text-muted-foreground">
            {item.key}
          </dt>
          <dd className="text-[length:var(--t-13)] text-foreground">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function MeterRow({
  label,
  value,
  max,
  right,
  colorToken,
  className,
}: {
  label: ReactNode;
  value: number;
  max: number;
  right?: ReactNode;
  colorToken?: string;
  className?: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2 text-[length:var(--t-13)]">
        <span className="truncate text-foreground">{label}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{right}</span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-secondary"
        role="progressbar"
        aria-label={typeof label === "string" ? label : "Progress"}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full origin-left rounded-full transition-transform duration-300 ease-out [[data-motion-mode=reduced]_&]:transition-none"
          style={{
            transform: `scaleX(${pct / 100})`,
            background: colorToken ? `var(--${colorToken})` : "var(--ring)",
          }}
        />
      </div>
    </div>
  );
}

export function ProgressRing({
  value,
  size = 40,
  stroke = 3.5,
  label,
  className,
}: {
  value: number; // 0–1
  size?: number;
  stroke?: number;
  label?: ReactNode;
  className?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <span
      role="progressbar"
      aria-label={typeof label === "string" ? label : "Progress"}
      aria-valuenow={Math.round(clamped * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("relative inline-flex items-center justify-center", className)}
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--secondary)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--ring)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          className="transition-[stroke-dashoffset] duration-700 [[data-motion-mode=reduced]_&]:transition-none"
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center">
        {label ?? <span className="text-[length:var(--t-11)] font-semibold tabular-nums">{Math.round(clamped * 100)}%</span>}
      </span>
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Empty & loading states
   ———————————————————————————————————————————————————————— */

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  actionLabel,
  onAction,
  size = "default",
  className,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  /** custom action node; wins over actionLabel/onAction */
  action?: ReactNode;
  /** the house action button's label */
  actionLabel?: string;
  onAction?: () => void;
  /** compact fits inside a panel or widget; default is a full-surface empty */
  size?: "default" | "compact";
  className?: string;
  /** round ten: ghost preview of the populated shape, under the action */
  children?: ReactNode;
}) {
  const compact = size === "compact";
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-3 px-6 py-10" : "gap-4 py-16",
        className,
      )}
    >
      <div
        aria-hidden
        className={cn(
          "si-key flex shrink-0 items-center justify-center text-muted-foreground",
          compact ? "size-11 rounded-xl" : "size-14 rounded-2xl",
        )}
      >
        <Icon className={compact ? "size-5" : "size-[22px]"} strokeWidth={1.5} />
      </div>
      <div className={compact ? "space-y-1" : "space-y-1.5"}>
        <p
          className={cn(
            "text-balance font-medium text-foreground",
            compact
              ? "text-[length:var(--t-13)]"
              : "text-[length:var(--t-16)] font-semibold tracking-tight",
          )}
        >
          {title}
        </p>
        {description && (
          <p
            className={cn(
              "mx-auto text-balance leading-relaxed text-muted-foreground",
              compact ? "max-w-[38ch] text-[length:var(--t-12)]" : "max-w-sm text-[length:var(--t-13)]",
            )}
          >
            {description}
          </p>
        )}
      </div>
      {action ??
        (actionLabel && onAction ? (
          <button
            type="button"
            onClick={onAction}
            className={cn(
              "rounded-[var(--shape-control)] border border-border bg-card font-medium text-muted-foreground",
              "transition-[background-color,color,transform] duration-150 hover:bg-accent/60 hover:text-foreground active:scale-[0.97]",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              compact
                ? "h-7 px-2.5 text-[length:var(--t-11)]"
                : "h-8 px-3 text-[length:var(--t-12)]",
            )}
          >
            {actionLabel}
          </button>
        ) : null)}
      {children}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Formatting helpers (pure functions, reused by every module)
   ———————————————————————————————————————————————————————— */

export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(n);
}

export function formatCost(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  if (n >= 10) return `$${n.toFixed(0)}`;
  return `$${n.toFixed(2)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function formatNumber(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

export function formatDuration(ms: number): string {
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 1_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = Date.now() - then;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/* ————————————————————————————————————————————————————————
   Layout helpers
   ———————————————————————————————————————————————————————— */

export function Grid({
  children,
  cols = 3,
  className,
}: {
  children: ReactNode;
  cols?: 2 | 3 | 4;
  className?: string;
}) {
  const map = {
    2: "sm:grid-cols-2",
    3: "sm:grid-cols-2 lg:grid-cols-3",
    4: "sm:grid-cols-2 lg:grid-cols-4",
  } as const;
  return <div className={cn("si-cascade grid grid-cols-1 gap-3", map[cols], className)}>{children}</div>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <span className="os-kbd inline-flex h-[22px] min-w-[22px] items-center justify-center font-medium">
      {children}
    </span>
  );
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn("h-px w-full bg-border", className)} role="separator" />;
}

export function SplitList({
  items,
  className,
}: {
  items: { key: string; render: ReactNode }[];
  className?: string;
}) {
  return (
    <ul className={cn("divide-y divide-border", className)}>
      {items.map((item) => (
        <Fragment key={item.key}>{item.render}</Fragment>
      ))}
    </ul>
  );
}

/* ============================================================================
   SPECULAR — the living-card wrapper (see ./specular-surface)
   ========================================================================= */

export { IdlePresence, type IdlePresenceProps } from "./idle-presence";
