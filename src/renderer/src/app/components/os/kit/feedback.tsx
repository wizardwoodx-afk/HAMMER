"use client";

/* ============================================================================
   KIT · FEEDBACK & SYSTEM STATE — errors, loading, offline, tours (round 28).
   Honest states only: offline/sync read the real navigator signals,
   retries carry real attempt counts, and the tour highlights real DOM
   rects. The shell's RegionErrorBoundary stays canonical for regions;
   this ErrorBoundary is the portable one.
   ============================================================================ */

import * as React from "react";
import {TriangleAlert as AlertOctagon, AlertTriangle, Check, ChevronLeft, ChevronRight, Cloud as CloudOff, Copy, HelpCircle, Loader2, Lock, Maximize2, RefreshCw, RotateCcw, RotateCw, Star, Wrench, X} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";

/* ————————————————————————————— error surfaces ——————————————————————————— */

interface ErrorBoundaryState {
  error: Error | null;
}

/** Portable error boundary with a render-prop fallback. */
export class ErrorBoundary extends React.Component<
  {
    children: React.ReactNode;
    fallback?: (error: Error, reset: () => void) => React.ReactNode;
    label?: string;
  },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  reset = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      if (this.props.fallback) return this.props.fallback(this.state.error, this.reset);
      return (
        <InlineError
          title={this.props.label ?? "Something went wrong"}
          detail={this.state.error.message}
          onRetry={this.reset}
        />
      );
    }
    return this.props.children;
  }
}

/** Small inline error alert with optional retry. */
export function InlineError({
  title = "Something went wrong",
  detail,
  onRetry,
  className,
}: {
  title?: string;
  detail?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <Alert variant="destructive" className={className}>
      <AlertOctagon aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      {detail && <AlertDescription>{detail}</AlertDescription>}
      {onRetry && (
        <div className="col-start-2 mt-2">
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="size-3.5" aria-hidden /> Try again
          </Button>
        </div>
      )}
    </Alert>
  );
}

/** Shared centred state panel (error page, success, warning, denied…). */
export function StatePanel({
  icon,
  title,
  detail,
  actions,
  tone = "neutral",
  className,
}: {
  icon: React.ReactNode;
  title: string;
  detail?: string;
  actions?: React.ReactNode;
  tone?: "neutral" | "error" | "success" | "warning";
  className?: string;
}) {
  const toneCls = {
    neutral: "bg-muted text-muted-foreground",
    error: "bg-destructive/10 text-destructive",
    success: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  }[tone];
  return (
    <div className={cn("flex flex-col items-center gap-2 px-6 py-12 text-center", className)} role={tone === "error" ? "alert" : undefined}>
      <span className={cn("flex size-12 items-center justify-center rounded-full [&_svg]:size-6", toneCls)} aria-hidden>
        {icon}
      </span>
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {detail && <p className="text-muted-foreground max-w-sm text-sm leading-relaxed">{detail}</p>}
      {actions && <div className="mt-2 flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ErrorPage({
  title = "Something went wrong",
  detail,
  onRetry,
  onGoHome,
}: {
  title?: string;
  detail?: string;
  onRetry?: () => void;
  onGoHome?: () => void;
}) {
  return (
    <StatePanel
      tone="error"
      icon={<AlertOctagon />}
      title={title}
      detail={detail}
      actions={
        <>
          {onRetry && (
            <Button type="button" onClick={onRetry}>
              <RefreshCw className="size-4" aria-hidden /> Try again
            </Button>
          )}
          {onGoHome && (
            <Button type="button" variant="outline" onClick={onGoHome}>
              Go home
            </Button>
          )}
        </>
      }
    />
  );
}

export function PermissionDeniedState({
  detail = "You don’t have permission to do this. Ask an owner if you need access.",
  onRequest,
}: {
  detail?: string;
  onRequest?: () => void;
}) {
  return (
    <StatePanel
      icon={<Lock />}
      title="No access"
      detail={detail}
      actions={
        onRequest ? (
          <Button type="button" onClick={onRequest}>
            Request access
          </Button>
        ) : undefined
      }
    />
  );
}

export function LoadingState({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-2.5 py-12", className)} role="status" aria-live="polite">
      <Spinner className="text-muted-foreground size-6" />
      <p className="text-muted-foreground text-sm">{label}</p>
    </div>
  );
}

export function SuccessState({
  title = "Done",
  detail,
  actions,
}: {
  title?: string;
  detail?: string;
  actions?: React.ReactNode;
}) {
  return <StatePanel tone="success" icon={<Check />} title={title} detail={detail} actions={actions} />;
}

export function WarningState({
  title = "Heads up",
  detail,
  actions,
}: {
  title?: string;
  detail?: string;
  actions?: React.ReactNode;
}) {
  return <StatePanel tone="warning" icon={<AlertTriangle />} title={title} detail={detail} actions={actions} />;
}

/** Retry button with a real attempt counter. */
export function RetryButton({
  onRetry,
  attempts = 0,
  className,
}: {
  onRetry: () => void | Promise<void>;
  attempts?: number;
  className?: string;
}) {
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="outline" onClick={() => void run()} disabled={busy} className={className}>
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
      Retry{attempts > 0 ? ` (${attempts})` : ""}
    </Button>
  );
}

/** Run-an-action-with-retries helper hook. */
export function useRetry(maxAttempts = 3) {
  const [attempts, setAttempts] = React.useState(0);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        setAttempts(0);
      } catch (err) {
        setAttempts((a) => a + 1);
        setError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        setBusy(false);
      }
    },
    [],
  );
  return { run, attempts, error, busy, exhausted: attempts >= maxAttempts, reset: () => { setAttempts(0); setError(null); } };
}

/* ————————————————————————— connectivity ———————————————————————————————— */

/** Tracks the real online/offline signals of this window. */
export function useOnlineStatus() {
  const [online, setOnline] = React.useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );
  React.useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

export function OfflineIndicator({ className }: { className?: string }) {
  const online = useOnlineStatus();
  if (online) return null;
  return (
    <div
      role="status"
      className={cn("bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center gap-2 rounded-[var(--shape-control)] border border-amber-500/30 px-3 py-2 text-sm", className)}
    >
      <CloudOff className="size-4 shrink-0" aria-hidden />
      <span className="font-medium">You’re offline.</span>
      <span className="opacity-80">Changes save locally and sync when you reconnect.</span>
    </div>
  );
}

export type ConnectionState = "online" | "offline" | "connecting";

export function ConnectionStatus({
  state,
  className,
}: {
  state: ConnectionState;
  className?: string;
}) {
  const meta = {
    online: { dot: "bg-emerald-500", label: "Connected" },
    connecting: { dot: "bg-amber-500 animate-pulse", label: "Connecting…" },
    offline: { dot: "bg-destructive", label: "Offline" },
  }[state];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[length:var(--t-12)]", className)} role="status" aria-label={meta.label}>
      <span aria-hidden className={cn("size-2 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

export type SyncState = "idle" | "syncing" | "synced" | "error";

export function SyncIndicator({
  state,
  detail,
  className,
}: {
  state: SyncState;
  detail?: string;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[length:var(--t-12)] text-muted-foreground", className)} role="status" aria-live="polite">
      {state === "syncing" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {state === "synced" && <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />}
      {state === "error" && <AlertTriangle className="size-3.5 text-destructive" aria-hidden />}
      {state === "idle" && <RefreshCw className="size-3.5 opacity-60" aria-hidden />}
      <span>
        {state === "syncing" ? "Syncing…" : state === "synced" ? "Synced" : state === "error" ? "Sync failed" : "Not syncing"}
        {detail && <span className="opacity-80"> · {detail}</span>}
      </span>
    </span>
  );
}

/** Version-update banner (fed by your update check). */
export function UpdateNotification({
  version,
  currentVersion,
  onInstall,
  onDismiss,
  className,
}: {
  version: string;
  currentVersion?: string;
  onInstall?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  return (
    <div role="status" className={cn("flex items-center gap-3 rounded-[var(--shape-card)] border bg-card px-3.5 py-2.5 shadow-xs", className)}>
      <RefreshCw className="text-primary size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Version {version} is ready</span>
        {currentVersion && <span className="text-muted-foreground"> · you have {currentVersion}</span>}
      </p>
      {onInstall && (
        <Button type="button" size="sm" onClick={onInstall}>
          Install &amp; restart
        </Button>
      )}
      {onDismiss && (
        <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Dismiss update notice" onClick={onDismiss}>
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

/** Maintenance banner (scheduled work, read-only windows…). */
export function MaintenanceNotice({
  title = "Scheduled maintenance",
  detail,
  className,
}: {
  title?: string;
  detail?: string;
  className?: string;
}) {
  return (
    <div role="status" className={cn("flex items-start gap-2.5 rounded-[var(--shape-control)] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm", className)}>
      <Wrench className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <p>
        <span className="font-medium">{title}.</span>{" "}
        {detail && <span className="text-muted-foreground">{detail}</span>}
      </p>
    </div>
  );
}

/* ————————————————————————— warnings & history ——————————————————————————— */

/** Leaves the page (or closes the window) only after warning when dirty. */
export function useUnsavedChangesGuard(dirty: boolean) {
  React.useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
}

/** Dismissible dirty-state warning strip. */
export function UnsavedChangesWarning({
  onSave,
  onDiscard,
  className,
}: {
  onSave?: () => void;
  onDiscard?: () => void;
  className?: string;
}) {
  return (
    <div role="alert" className={cn("flex items-center gap-2.5 rounded-[var(--shape-control)] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm", className)}>
      <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-medium">Unsaved changes.</span>{" "}
        <span className="text-muted-foreground">Leaving now loses this work.</span>
      </span>
      {onDiscard && (
        <Button type="button" variant="ghost" size="sm" onClick={onDiscard}>
          Discard
        </Button>
      )}
      {onSave && (
        <Button type="button" size="sm" onClick={onSave}>
          Save
        </Button>
      )}
    </div>
  );
}

export function UndoRedoControls({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  className,
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1", className)} role="group" aria-label="Undo and redo">
      <Button type="button" variant="outline" size="icon" className="size-8" disabled={!canUndo} onClick={onUndo} aria-label="Undo">
        <RotateCcw className="size-4" aria-hidden />
      </Button>
      <Button type="button" variant="outline" size="icon" className="size-8" disabled={!canRedo} onClick={onRedo} aria-label="Redo">
        <RotateCw className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

/* ————————————————————————— overlays & helpers ——————————————————————————— */

/** Absolute loading veil over a parent (parent needs `relative`). */
export function LoadingOverlay({ label, className }: { label?: string; className?: string }) {
  return (
    <div className={cn("bg-background/60 absolute inset-0 z-20 flex items-center justify-center backdrop-blur-[2px]", className)} role="status" aria-live="polite">
      <span className="flex items-center gap-2 rounded-full border bg-card px-3.5 py-1.5 text-sm shadow-sm">
        <Spinner className="size-4" />
        {label ?? "Loading…"}
      </span>
    </div>
  );
}

/** Copies text to the clipboard; ticks briefly on success. */
export function CopyButton({
  text,
  copiedText,
  className,
}: {
  text: string;
  copiedText?: string;
  className?: string;
}) {
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable — leave the icon be */
    }
  };
  return (
    <Button type="button" variant="ghost" size="icon" className={cn("size-8", className)} onClick={() => void copy()} aria-label={copied ? "Copied" : (copiedText ?? "Copy to clipboard")}>
      {copied ? <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Copy className="size-4" aria-hidden />}
    </Button>
  );
}

/** Star toggle for favourites. */
export function FavoriteButton({
  active,
  onToggle,
  label = "Favourite",
  className,
}: {
  active: boolean;
  onToggle: () => void;
  label?: string;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("size-8", className)}
      aria-pressed={active}
      aria-label={active ? `Remove ${label.toLowerCase()}` : `Add to ${label.toLowerCase()}s`}
      onClick={onToggle}
    >
      <Star className={cn("size-4 transition-colors", active ? "fill-amber-400 text-amber-400" : "text-muted-foreground")} aria-hidden />
    </Button>
  );
}

/** "?" contextual help popover. */
export function ContextualHelp({
  title,
  children,
  action,
  className,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className={cn("size-7 shrink-0", className)} aria-label={`Help: ${title}`}>
          <HelpCircle className="size-4" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <p className="text-sm font-semibold">{title}</p>
        <div className="text-muted-foreground mt-1 text-[length:var(--t-12)] leading-relaxed">{children}</div>
        {action && <div className="mt-2.5">{action}</div>}
      </PopoverContent>
    </Popover>
  );
}

/** Confirm-or-cancel dialog (destructive-aware). */
export function ConfirmationDialog({
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive,
  onConfirm,
  trigger,
}: {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            className={destructive ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
            onClick={() => { onConfirm(); setOpen(false); }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Presentational notification toast card (stack below manages lifetime). */
export function NotificationToast({
  title,
  detail,
  tone = "info",
  onClose,
  className,
}: {
  title: string;
  detail?: string;
  tone?: "info" | "success" | "warning" | "error";
  onClose?: () => void;
  className?: string;
}) {
  const iconCls = {
    info: "text-primary",
    success: "text-emerald-600 dark:text-emerald-400",
    warning: "text-amber-600 dark:text-amber-400",
    error: "text-destructive",
  }[tone];
  return (
    <div role="status" className={cn("flex items-start gap-2.5 rounded-[var(--shape-card)] border bg-popover px-3.5 py-3 shadow-lg", className)}>
      <span aria-hidden className={cn("mt-0.5 shrink-0 [&_svg]:size-4", iconCls)}>
        {tone === "success" ? <Check /> : tone === "error" ? <AlertOctagon /> : tone === "warning" ? <AlertTriangle /> : <RefreshCw />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        {detail && <span className="text-muted-foreground mt-0.5 block text-[length:var(--t-12)]">{detail}</span>}
      </span>
      {onClose && (
        <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0" aria-label="Dismiss notification" onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

/** Auto-dismissing toast stack (bottom-right). */
export function ToastStack({
  toasts,
  onDismiss,
  className,
}: {
  toasts: Array<{ id: string; title: string; detail?: string; tone?: "info" | "success" | "warning" | "error"; timeout?: number }>;
  onDismiss: (id: string) => void;
  className?: string;
}) {
  React.useEffect(() => {
    const timers = toasts.map((t) =>
      window.setTimeout(() => onDismiss(t.id), t.timeout ?? 4200),
    );
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [toasts, onDismiss]);
  return (
    <div className={cn("pointer-events-none fixed right-4 bottom-4 z-[100] flex w-80 flex-col gap-2", className)} aria-live="polite" aria-label="Notifications">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <NotificationToast title={t.title} detail={t.detail} tone={t.tone} onClose={() => onDismiss(t.id)} />
        </div>
      ))}
    </div>
  );
}

/** Icon-menu of contextual actions (the odds-and-ends dropdown). */
export function ContextualActionMenu({
  actions,
  label = "More actions",
}: {
  actions: Array<{ id: string; label: string; icon?: React.ReactNode; destructive?: boolean; disabled?: boolean; onRun: () => void }>;
  label?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={label}>
          <span aria-hidden className="text-base leading-none">•••</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {actions.map((a) => (
          <DropdownMenuItem
            key={a.id}
            disabled={a.disabled}
            className={a.destructive ? "text-destructive focus:bg-destructive/10 focus:text-destructive" : undefined}
            onSelect={a.onRun}
          >
            {a.icon}
            {a.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ————————————————————————— tour, lightbox, fullscreen ———————————————————— */

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** CSS selector to spot-light; omit to centre the card. */
  target?: string;
}

/** Guided tour: dims the app, spotlights one element per step. */
export function Spotlight({
  steps,
  open,
  onClose,
  onFinish,
}: {
  steps: TourStep[];
  open: boolean;
  onClose?: () => void;
  onFinish?: () => void;
}) {
  const [index, setIndex] = React.useState(0);
  const [rect, setRect] = React.useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const step = steps[index];
  React.useEffect(() => {
    if (!open) return;
    setIndex(0);
  }, [open]);

  React.useEffect(() => {
    if (!open || !step?.target) {
      setRect(null);
      return;
    }
    const measure = () => {
      const el = document.querySelector(step.target!);
      if (!el) return;
      const r = el.getBoundingClientRect();
      setRect({ x: r.left, y: r.top, w: r.width, h: r.height });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, step]);

  if (!open || !step) return null;
  const last = index === steps.length - 1;
  const finish = () => {
    onFinish?.();
    onClose?.();
  };
  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label={`Tour: ${step.title}`}>
      <div className="bg-black/50 absolute inset-0" onClick={onClose} aria-hidden />
      {rect && (
        <div
          aria-hidden
          className="ring-ring absolute rounded-[var(--shape-control)] shadow-[0_0_0_4px_rgba(0,0,0,0.35)] ring-2 transition-all duration-300"
          style={{ left: rect.x - 6, top: rect.y - 6, width: rect.w + 12, height: rect.h + 12 }}
        />
      )}
      <div
        className="absolute w-80 max-w-[calc(100vw-2rem)] rounded-[var(--shape-card)] border bg-popover p-4 shadow-xl"
        style={
          rect
            ? { left: Math.min(rect.x, window.innerWidth - 336), top: Math.min(rect.y + rect.h + 16, window.innerHeight - 220) }
            : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" }
        }
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold">{step.title}</p>
          <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0" aria-label="End tour" onClick={onClose}>
            <X className="size-3.5" />
          </Button>
        </div>
        <p className="text-muted-foreground mt-1 text-[length:var(--t-12)] leading-relaxed">{step.body}</p>
        <div className="mt-3 flex items-center gap-2">
          <span className="text-muted-foreground text-[length:var(--t-11)] tabular-nums" aria-live="polite">
            {index + 1} of {steps.length}
          </span>
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => setIndex((i) => Math.max(0, i - 1))}>
            <ChevronLeft className="size-3.5" aria-hidden /> Back
          </Button>
          <Button type="button" size="sm" onClick={() => (last ? finish() : setIndex((i) => i + 1))}>
            {last ? "Finish" : "Next"} <ChevronRight className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Fixed-position media lightbox (image src + alt, prev/next, Esc). */
export function Lightbox({
  images,
  index,
  onClose,
  onIndexChange,
}: {
  images: Array<{ src: string; alt: string }>;
  index: number;
  onClose: () => void;
  onIndexChange?: (index: number) => void;
}) {
  const img = images[index];
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onIndexChange?.((index + 1) % images.length);
      if (e.key === "ArrowLeft") onIndexChange?.((index - 1 + images.length) % images.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, images.length, onClose, onIndexChange]);
  if (!img) return null;
  return (
    <div className="bg-black/90 fixed inset-0 z-[100] flex flex-col" role="dialog" aria-modal="true" aria-label={img.alt}>
      <div className="flex items-center gap-2 px-3 py-2 text-white">
        <span className="min-w-0 flex-1 truncate text-sm">{img.alt}</span>
        <span className="text-[length:var(--t-12)] tabular-nums">{index + 1} / {images.length}</span>
        <Button type="button" variant="ghost" size="icon" className="text-white hover:bg-white/10 hover:text-white" aria-label="Close preview" onClick={onClose}>
          <X className="size-5" />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-4">
        <img src={img.src} alt={img.alt} className="max-h-full max-w-full object-contain" />
        {images.length > 1 && (
          <>
            <Button type="button" variant="ghost" size="icon" aria-label="Previous" className="absolute left-3 top-1/2 -translate-y-1/2 bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={() => onIndexChange?.((index - 1 + images.length) % images.length)}>
              <ChevronLeft className="size-5" aria-hidden />
            </Button>
            <Button type="button" variant="ghost" size="icon" aria-label="Next" className="absolute right-3 top-1/2 -translate-y-1/2 bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={() => onIndexChange?.((index + 1) % images.length)}>
              <ChevronRight className="size-5" aria-hidden />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** Puts its children into true fullscreen on demand. */
export function FullscreenPreview({
  children,
  label = "View fullscreen",
  className,
}: {
  children: React.ReactNode;
  label?: string;
  className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const enter = async () => {
    try {
      await ref.current?.requestFullscreen();
    } catch {
      /* fullscreen unavailable (iframe permissions) — stay put */
    }
  };
  return (
    <div ref={ref} className={cn("group relative bg-background", className)}>
      {children}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="absolute right-2.5 bottom-2.5 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => void enter()}
        aria-label={label}
      >
        <Maximize2 className="size-3.5" aria-hidden /> Fullscreen
      </Button>
    </div>
  );
}
