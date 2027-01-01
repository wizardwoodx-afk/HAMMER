"use client";

/* ============================================================================
   KIT · NAVIGATION — rails, bars, switchers and history (round 28).
   The app shell itself (sidebar, titlebar, orbit) is bespoke and stays in
   shell/; these are the reusable navigation shapes it — and any future
   surface — is built from.
   ============================================================================ */

import * as React from "react";
import {ArrowLeft, ArrowRight, Bell, Check, ChevronsUpDown, Minus, PanelLeft, Settings2, Square, X} from "@/components/ui/icons";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelHandle,
} from "react-resizable-panels";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";

/* ————————————————————————— window chrome ———————————————————————————— */

/** Minimize / maximize / close, wired to your window host. */
export function WindowControls({
  onMinimize,
  onToggleMaximize,
  onClose,
  minimized,
  className,
}: {
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  minimized?: boolean;
  className?: string;
}) {
  const btn =
    "flex size-11 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground outline-none focus-visible:bg-accent";
  return (
    <div className={cn("flex items-stretch", className)} role="group" aria-label="Window controls">
      {onMinimize && (
        <button type="button" aria-label="Minimize" className={btn} onClick={onMinimize}>
          <Minus className="size-4" aria-hidden />
        </button>
      )}
      {onToggleMaximize && (
        <button type="button" aria-label={minimized ? "Maximize" : "Restore"} className={btn} onClick={onToggleMaximize}>
          <Square className="size-3.5" aria-hidden />
        </button>
      )}
      {onClose && (
        <button
          type="button"
          aria-label="Close"
          className={cn(btn, "hover:bg-destructive hover:text-destructive-foreground")}
          onClick={onClose}
        >
          <X className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Draggable titlebar strip: children in the middle, controls pinned right. */
export function CustomTitlebar({
  children,
  drag = true,
  className,
  controls,
}: {
  children?: React.ReactNode;
  drag?: boolean;
  className?: string;
  controls?: React.ReactNode;
}) {
  return (
    <header
      className={cn("flex h-11 shrink-0 items-stretch border-b", className)}
      style={drag ? ({ WebkitAppRegion: "drag" } as React.CSSProperties) : undefined}
    >
      <div className="flex min-w-0 flex-1 items-center" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
        {children}
      </div>
      {controls && <div style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>{controls}</div>}
    </header>
  );
}

/* ————————————————————————— rails & sidebars ——————————————————————————— */

export interface NavEntry {
  id: string;
  label: string;
  icon?: React.ReactNode;
  badge?: number | string;
  disabled?: boolean;
}

/** One navigation entry: rail icon, sidebar row, or both via `collapsed`. */
export function NavigationItem({
  entry,
  active,
  collapsed,
  onSelect,
}: {
  entry: NavEntry;
  active?: boolean;
  collapsed?: boolean;
  onSelect: (id: string) => void;
}) {
  const icon = entry.icon ?? <span className="size-4 rounded bg-muted" aria-hidden />;
  const body = (
    <>
      <span className="relative shrink-0 [&_svg]:size-[18px]">{icon}</span>
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{entry.label}</span>}
      {!collapsed && entry.badge !== undefined && entry.badge !== "" && (
        <Badge variant={active ? "default" : "secondary"} className="shrink-0 tabular-nums">
          {entry.badge}
        </Badge>
      )}
      {collapsed && entry.badge !== undefined && entry.badge !== "" && (
        <span className="bg-primary absolute top-1 right-1 size-2 rounded-full" aria-hidden />
      )}
    </>
  );
  const button = (
    <button
      type="button"
      disabled={entry.disabled}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? entry.label : undefined}
      onClick={() => onSelect(entry.id)}
      className={cn(
        "relative flex items-center outline-none transition-[background-color,color] focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50",
        collapsed ? "size-10 justify-center rounded-[var(--shape-control)]" : "h-9 w-full gap-2.5 rounded-[var(--shape-control)] px-2.5 text-sm",
        active
          ? "bg-accent text-accent-foreground font-medium"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {body}
      {collapsed && entry.badge !== undefined && entry.badge !== "" && (
        <span className="sr-only">{entry.badge} unread</span>
      )}
    </button>
  );
  if (!collapsed) return button;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="right">{entry.label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Vertical icon rail (expands to labelled rows when not collapsed). */
export function NavigationRail({
  entries,
  activeId,
  onSelect,
  collapsed = false,
  label = "Primary",
  footer,
  className,
}: {
  entries: NavEntry[];
  activeId?: string;
  onSelect: (id: string) => void;
  collapsed?: boolean;
  label?: string;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "flex shrink-0 flex-col gap-1 border-r p-2",
        collapsed ? "w-14 items-center" : "w-56",
        className,
      )}
    >
      <div className={cn("flex flex-col gap-1", collapsed ? "items-center" : "w-full")}>
        {entries.map((entry) => (
          <NavigationItem key={entry.id} entry={entry} active={entry.id === activeId} collapsed={collapsed} onSelect={onSelect} />
        ))}
      </div>
      {footer && <div className={cn("mt-auto", collapsed && "flex justify-center")}>{footer}</div>}
    </nav>
  );
}

/** Sidebar with a collapse toggle (rail mode when collapsed). */
export function CollapsibleSidebar({
  entries,
  activeId,
  onSelect,
  label = "Primary",
  header,
  footer,
  defaultCollapsed = false,
  className,
}: {
  entries: NavEntry[];
  activeId?: string;
  onSelect: (id: string) => void;
  label?: string;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  defaultCollapsed?: boolean;
  className?: string;
}) {
  const [collapsed, setCollapsed] = React.useState(defaultCollapsed);
  const handle = (
    <button
      type="button"
      aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      aria-expanded={!collapsed}
      onClick={() => setCollapsed((c) => !c)}
      className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-9 items-center justify-center rounded-[var(--shape-control)] transition-colors"
    >
      <PanelLeft className="size-4" aria-hidden />
    </button>
  );
  return (
    <div className={cn("flex h-full shrink-0 flex-col border-r", collapsed ? "w-14" : "w-64", className)}>
      <div className={cn("flex items-center gap-2 px-2 pt-2", collapsed ? "justify-center" : "justify-between px-3")}>
        {!collapsed && header}
        {handle}
      </div>
      <NavigationRail
        entries={entries}
        activeId={activeId}
        onSelect={onSelect}
        collapsed={collapsed}
        label={label}
        footer={!collapsed ? footer : undefined}
        className="min-h-0 flex-1 border-r-0"
      />
    </div>
  );
}

/** Top bar with start / centre / end slots. */
export function TopNavigation({
  start,
  center,
  end,
  className,
}: {
  start?: React.ReactNode;
  center?: React.ReactNode;
  end?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex h-12 shrink-0 items-center gap-3 border-b px-4", className)}>
      <div className="flex min-w-0 items-center gap-2">{start}</div>
      <div className="flex min-w-0 flex-1 items-center justify-center">{center}</div>
      <div className="flex items-center gap-2">{end}</div>
    </header>
  );
}

/** Crumbs from a plain array; the last crumb is the current page. */
export function BreadcrumbNavigation({
  items,
  onNavigate,
  className,
}: {
  items: Array<{ label: string; id?: string }>;
  onNavigate?: (id: string) => void;
  className?: string;
}) {
  return (
    <Breadcrumb className={className}>
      <BreadcrumbList>
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <React.Fragment key={`${item.label}-${i}`}>
              <BreadcrumbItem>
                {last || !item.id ? (
                  <BreadcrumbPage>{item.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink href="#" onClick={(e) => { e.preventDefault(); onNavigate?.(item.id!); }}>
                    {item.label}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {!last && <BreadcrumbSeparator />}
            </React.Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/* ————————————————————————— tabs & panels —————————————————————————————— */

/** Chrome-style tab strip with closable tabs and horizontal overflow. */
export function TabBar({
  tabs,
  activeId,
  onSelect,
  onClose,
  onNew,
  className,
}: {
  tabs: Array<{ id: string; label: string; icon?: React.ReactNode; dirty?: boolean }>;
  activeId?: string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  onNew?: () => void;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label="Tabs" className={cn("flex items-center gap-1 overflow-x-auto border-b px-2 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(tab.id); } }}
            className={cn(
              "group/tab flex h-8 max-w-48 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-[var(--shape-control)] border border-b-0 px-2.5 text-sm outline-none transition-colors focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              active
                ? "bg-background text-foreground border-border font-medium"
                : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {tab.icon && <span className="shrink-0 [&_svg]:size-3.5">{tab.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{tab.label}</span>
            {tab.dirty && <span className="bg-primary size-1.5 shrink-0 rounded-full" aria-label="Unsaved changes" />}
            {onClose && (
              <button
                type="button"
                aria-label={`Close ${tab.label}`}
                onClick={(e) => { e.stopPropagation(); onClose(tab.id); }}
                className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-5 shrink-0 items-center justify-center rounded-full opacity-0 transition-opacity group-hover/tab:opacity-100 focus-visible:opacity-100"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        );
      })}
      {onNew && (
        <Button type="button" variant="ghost" size="icon" className="mb-1 size-7 shrink-0" aria-label="New tab" onClick={onNew}>
          <span className="text-lg leading-none">+</span>
        </Button>
      )}
    </div>
  );
}

/** Vertical tab list (settings-style rails). */
export function VerticalTabs({
  tabs,
  activeId,
  onSelect,
  className,
  ariaLabel = "Sections",
}: {
  tabs: NavEntry[];
  activeId?: string;
  onSelect: (id: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div role="tablist" aria-orientation="vertical" aria-label={ariaLabel} className={cn("flex flex-col gap-0.5", className)}>
      {tabs.map((tab) => (
        <NavigationItem key={tab.id} entry={tab} active={tab.id === activeId} onSelect={onSelect} />
      ))}
    </div>
  );
}

/** Titled panel header used atop drawers, sheets and pages. */
export function PanelHeader({
  title,
  subtitle,
  actions,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start gap-3 px-4 py-3", className)}>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[length:var(--t-15)] font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="text-muted-foreground mt-0.5 text-[length:var(--t-12)]">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** Two panes with a draggable divider (mouse + keyboard adjustable). */
export function SplitView({
  primary,
  secondary,
  side = "end",
  initial = 32,
  min = 15,
  max = 70,
  label = "Resize panels",
  className,
}: {
  primary: React.ReactNode;
  secondary: React.ReactNode;
  side?: "start" | "end";
  initial?: number;
  min?: number;
  max?: number;
  label?: string;
  className?: string;
}) {
  const [ratio, setRatio] = React.useState(initial);
  const drag = (e: React.PointerEvent) => {
    const host = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const raw = ((ev.clientX - host.left) / host.width) * 100;
      setRatio(Math.min(max, Math.max(min, side === "start" ? 100 - raw : raw)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const first = side === "start" ? secondary : primary;
  const second = side === "start" ? primary : secondary;
  return (
    <div className={cn("flex min-w-0", className)}>
      <div className="min-w-0 overflow-hidden" style={{ width: `${ratio}%` }}>{first}</div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={Math.round(ratio)}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setRatio((r) => Math.max(min, r - 2));
          if (e.key === "ArrowRight") setRatio((r) => Math.min(max, r + 2));
        }}
        className="bg-border hover:bg-primary/60 active:bg-primary w-px shrink-0 cursor-col-resize self-stretch transition-colors outline-none focus-visible:bg-primary"
      />
      <div className="min-w-0 flex-1 overflow-hidden">{second}</div>
    </div>
  );
}

/** Resizable multi-pane layout on react-resizable-panels. */
export function ResizableLayout({
  children,
  direction = "horizontal",
  className,
}: {
  children: React.ReactNode;
  direction?: "horizontal" | "vertical";
  className?: string;
}) {
  return (
    <PanelGroup direction={direction} className={className}>
      {children}
    </PanelGroup>
  );
}

export function ResizablePane({
  children,
  defaultSize,
  minSize,
  maxSize,
  collapsible,
  className,
}: {
  children: React.ReactNode;
  defaultSize?: number;
  minSize?: number;
  maxSize?: number;
  collapsible?: boolean;
  className?: string;
}) {
  return (
    <Panel defaultSize={defaultSize} minSize={minSize} maxSize={maxSize} collapsible={collapsible} className={className}>
      {children}
    </Panel>
  );
}

export function ResizableHandle({ withGrip = false, className }: { withGrip?: boolean; className?: string }) {
  return (
    <PanelResizeHandle
      className={cn(
        "bg-border relative flex w-px items-center justify-center transition-colors outline-none focus-visible:bg-ring",
        "data-[resize-handle-state=drag]:bg-ring data-[resize-handle-state=hover]:bg-ring/70",
        className,
      )}
    >
      {withGrip && (
        <span className="bg-border z-10 flex h-4 w-3 items-center justify-center rounded-[var(--shape-control)] border">
          <span className="flex flex-col gap-0.5">
            <span className="bg-muted-foreground/50 h-px w-1.5" />
            <span className="bg-muted-foreground/50 h-px w-1.5" />
            <span className="bg-muted-foreground/50 h-px w-1.5" />
          </span>
        </span>
      )}
    </PanelResizeHandle>
  );
}

/** A titled dockable panel region (dock side is presentational here). */
export function DockingPanel({
  title,
  actions,
  children,
  className,
}: {
  title: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={typeof title === "string" ? title : undefined} className={cn("flex min-h-0 flex-col rounded-[var(--shape-card)] border bg-card", className)}>
      <PanelHeader title={title} actions={actions} className="border-b px-3 py-2" />
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

/* ————————————————————————— switchers ———————————————————————————————— */

export interface SwitchableItem {
  id: string;
  label: string;
  hint?: string;
  icon?: React.ReactNode;
}

/** Popover switcher used for workspaces, projects and accounts alike. */
export function SwitcherMenu({
  items,
  activeId,
  onSelect,
  trigger,
  footer,
}: {
  items: SwitchableItem[];
  activeId?: string;
  onSelect: (id: string) => void;
  trigger: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <ScrollArea className="max-h-72">
          <ul role="listbox" aria-label="Choices" className="grid gap-0.5">
            {items.map((item) => {
              const active = item.id === activeId;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => { onSelect(item.id); setOpen(false); }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                      active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                    )}
                  >
                    {item.icon && <span className="shrink-0 [&_svg]:size-4">{item.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{item.label}</span>
                      {item.hint && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{item.hint}</span>}
                    </span>
                    {active && <Check className="size-4 shrink-0" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
        {footer && <div className="border-t px-1 pt-1">{footer}</div>}
      </PopoverContent>
    </Popover>
  );
}

/** The standard switcher button face (icon, name, chevrons). */
export function SwitcherTriggerFace({
  label,
  hint,
  icon,
  className,
}: {
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        "hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        className,
      )}
    >
      {icon && <span className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] bg-muted [&_svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{label}</span>
        {hint && <span className="text-muted-foreground block truncate text-[length:var(--t-11)]">{hint}</span>}
      </span>
      <ChevronsUpDown className="text-muted-foreground size-4 shrink-0" aria-hidden />
    </button>
  );
}

export function WorkspaceSwitcher(props: {
  workspaces: SwitchableItem[];
  activeId?: string;
  onSelect: (id: string) => void;
  footer?: React.ReactNode;
}) {
  const active = props.workspaces.find((w) => w.id === props.activeId);
  return (
    <SwitcherMenu
      items={props.workspaces}
      activeId={props.activeId}
      onSelect={props.onSelect}
      footer={props.footer}
      trigger={<SwitcherTriggerFace label={active?.label ?? "Workspace"} hint={active?.hint} icon={active?.icon} />}
    />
  );
}

export function ProjectSwitcher(props: {
  projects: SwitchableItem[];
  activeId?: string;
  onSelect: (id: string) => void;
  footer?: React.ReactNode;
}) {
  const active = props.projects.find((p) => p.id === props.activeId);
  return (
    <SwitcherMenu
      items={props.projects}
      activeId={props.activeId}
      onSelect={props.onSelect}
      footer={props.footer}
      trigger={<SwitcherTriggerFace label={active?.label ?? "Project"} hint={active?.hint} icon={active?.icon} />}
    />
  );
}

/* ————————————————————————— status & recents ——————————————————————————— */

/** Bottom status bar: left context, right live bits. */
export function StatusBar({
  left,
  right,
  className,
}: {
  left?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}) {
  return (
    <footer className={cn("flex h-7 shrink-0 items-center gap-4 border-t px-3 text-[length:var(--t-12)]", className)}>
      <div className="flex min-w-0 items-center gap-3">{left}</div>
      <span className="flex-1" />
      <div className="flex items-center gap-3">{right}</div>
    </footer>
  );
}

export interface KitNotification {
  id: string;
  title: string;
  body?: string;
  at?: string;
  read?: boolean;
  icon?: React.ReactNode;
}

/** Bell popover: notification list with unread dot and mark-all-read. */
export function NotificationCenter({
  notifications,
  onMarkAllRead,
  onOpen,
  emptyText = "Nothing new",
  className,
}: {
  notifications: KitNotification[];
  onMarkAllRead?: () => void;
  onOpen?: (id: string) => void;
  emptyText?: string;
  className?: string;
}) {
  const unread = notifications.filter((n) => !n.read).length;
  const trigger = (
    <Button type="button" variant="ghost" size="icon" aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} className={cn("relative", className)}>
      <Bell className="size-4" aria-hidden />
      {unread > 0 && <span className="bg-destructive absolute top-1.5 right-1.5 size-2 rounded-full" aria-hidden />}
    </Button>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <PanelHeader
          title="Notifications"
          actions={
            unread > 0 && onMarkAllRead ? (
              <Button type="button" variant="ghost" size="sm" onClick={onMarkAllRead}>
                Mark all read
              </Button>
            ) : undefined
          }
          className="border-b"
        />
        <ScrollArea className="max-h-80">
          {notifications.length === 0 ? (
            <p className="text-muted-foreground px-4 py-8 text-center text-sm">{emptyText}</p>
          ) : (
            <ul className="divide-y">
              {notifications.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => onOpen?.(n.id)}
                    className="hover:bg-accent/60 flex w-full items-start gap-3 px-4 py-3 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                  >
                    {n.icon && <span className="mt-0.5 shrink-0 [&_svg]:size-4">{n.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{n.title}</span>
                        {n.at && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)]">{n.at}</span>}
                      </span>
                      {n.body && <span className="text-muted-foreground mt-0.5 line-clamp-2 block text-[length:var(--t-12)]">{n.body}</span>}
                    </span>
                    {!n.read && <span className="bg-primary mt-1.5 size-2 shrink-0 rounded-full" aria-label="Unread" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

/** Keyboard-shortcut style quick actions popover. */
export function QuickActionsMenu({
  actions,
  trigger,
}: {
  actions: Array<{ id: string; label: string; shortcut?: string; icon?: React.ReactNode; onRun: () => void }>;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1">
        <ul className="grid gap-0.5">
          {actions.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => { a.onRun(); setOpen(false); }}
                className="hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              >
                {a.icon && <span className="shrink-0 [&_svg]:size-4">{a.icon}</span>}
                <span className="min-w-0 flex-1 truncate">{a.label}</span>
                {a.shortcut && <kbd className="text-muted-foreground rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium">{a.shortcut}</kbd>}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Recent-items list (files, chats, places) with time stamps. */
export function RecentItems({
  items,
  onOpen,
  className,
}: {
  items: Array<{ id: string; label: string; hint?: string; when?: string; icon?: React.ReactNode }>;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <ul className={cn("grid gap-0.5", className)} aria-label="Recent items">
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onOpen?.(item.id)}
            className="hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2.5 py-1.5 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            {item.icon && <span className="text-muted-foreground shrink-0 [&_svg]:size-4">{item.icon}</span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.label}</span>
              {item.hint && <span className="text-muted-foreground block truncate text-[length:var(--t-11)]">{item.hint}</span>}
            </span>
            {item.when && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{item.when}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Back/forward history over your own id stack. */
export function useNavigationHistory(initial: string) {
  const [past, setPast] = React.useState<string[]>([]);
  const [current, setCurrent] = React.useState(initial);
  const [future, setFuture] = React.useState<string[]>([]);
  const go = React.useCallback((id: string) => {
    setPast((p) => [...p, current]);
    setFuture([]);
    setCurrent(id);
  }, [current]);
  const back = React.useCallback(() => {
    setPast((p) => {
      const prev = p[p.length - 1];
      if (prev === undefined) return p;
      setFuture((f) => [current, ...f]);
      setCurrent(prev);
      return p.slice(0, -1);
    });
  }, [current]);
  const forward = React.useCallback(() => {
    setFuture((f) => {
      const next = f[0];
      if (next === undefined) return f;
      setPast((p) => [...p, current]);
      setCurrent(next);
      return f.slice(1);
    });
  }, [current]);
  return { current, go, back, forward, canBack: past.length > 0, canForward: future.length > 0 };
}

export function NavigationHistoryControls({
  canBack,
  canForward,
  onBack,
  onForward,
  className,
}: {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1", className)} role="group" aria-label="Navigation history">
      <Button type="button" variant="ghost" size="icon" className="size-8" disabled={!canBack} onClick={onBack} aria-label="Go back">
        <ArrowLeft className="size-4" aria-hidden />
      </Button>
      <Button type="button" variant="ghost" size="icon" className="size-8" disabled={!canForward} onClick={onForward} aria-label="Go forward">
        <ArrowRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

export { Settings2 as _Settings2Icon };
export type { ImperativePanelHandle };
