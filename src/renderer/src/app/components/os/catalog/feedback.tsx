"use client";

/* ============================================================================
   CATALOG · G. Feedback, Status, Overlays (176–200)
   ========================================================================= */

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/* 176. ToastCard, 177. AlertBanner, 178. InlineCallout */
export function ToastCard({ title, detail, tone = "info", className }: { title: string; detail?: string; tone?: "info" | "success" | "error"; className?: string }) {
  return <div role="status" className={cn("rounded-[12px] border border-border bg-popover px-3.5 py-2.5 shadow-lg text-[length:var(--t-12)]", tone === "error" && "border-destructive/40", tone === "success" && "border-success/40", className)}><div className="font-medium text-foreground">{title}</div>{detail && <div className="text-muted-foreground">{detail}</div>}</div>;
}
export function AlertBanner({ message, tone = "warning", action, className }: { message: string; tone?: "info" | "warning" | "error"; action?: ReactNode; className?: string }) {
  const cls = { info: "border-border bg-secondary/40 text-foreground", warning: "border-warning/35 bg-warning/10 text-warning", error: "border-destructive/35 bg-destructive/10 text-destructive" }[tone];
  return <div role="alert" className={cn("flex items-center justify-between gap-3 border-b px-4 py-2 text-[length:var(--t-12)]", cls, className)}><span>{message}</span>{action}</div>;
}
export function InlineCallout({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return <div className={cn("rounded-[10px] border-l-2 border-primary bg-secondary/35 px-3 py-2 text-[length:var(--t-12)] text-foreground", className)}>{title && <div className="mb-0.5 font-semibold">{title}</div>}<div className="text-muted-foreground">{children}</div></div>;
}
/* 179. StatusBadge */
export function StatusBadge({ status, className }: { status: "running" | "failed" | "completed" | "idle" | "waiting"; className?: string }) {
  const map = { running: "bg-primary/15 text-primary", failed: "bg-destructive/15 text-destructive", completed: "bg-success/15 text-success", idle: "bg-secondary text-muted-foreground", waiting: "bg-warning/15 text-warning" };
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", map[status], className)}>{status}</span>;
}
/* 180. SkeletonLoader, 181. SpinnerCircle, 182. FadeGlowLoader, 183. ProgressToast */
export function SkeletonLoader({ className }: { className?: string }) {
  return <div aria-hidden className={cn("h-4 w-full rounded-[6px] bg-secondary motion-safe:animate-pulse", className)} />;
}
export function SpinnerCircle({ size = 16, className }: { size?: number; className?: string }) {
  return <span role="status" aria-label="Loading" style={{ width: size, height: size }} className={cn("inline-block rounded-full border-2 border-border border-t-primary motion-safe:animate-spin", className)} />;
}
export function FadeGlowLoader({ label = "Working…", className }: { label?: string; className?: string }) {
  return <span role="status" className={cn("text-[length:var(--t-12)] font-medium text-muted-foreground motion-safe:animate-pulse", className)}>{label}</span>;
}
export function ProgressToast({ label, pct, className }: { label: string; pct: number; className?: string }) {
  return <div role="status" className={cn("w-64 rounded-[12px] border border-border bg-popover p-3 shadow-lg text-[length:var(--t-12)]", className)}><div className="flex justify-between"><span>{label}</span><span className="tabular-nums">{Math.round(pct)}%</span></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"><div className="h-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div></div>;
}
/* 184. ModalDialogFrame, 185. ConfirmDialogFrame, 186. SideDrawerSheet */
export function ModalDialogFrame({ title, onClose, children, className }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  return <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"><div className={cn("w-full max-w-md rounded-[16px] border border-border bg-popover p-5 shadow-2xl", className)}><div className="mb-3 flex items-center justify-between"><h2 className="text-[15px] font-semibold text-foreground">{title}</h2><button type="button" aria-label="Close" onClick={onClose} className="text-muted-foreground hover:text-foreground">×</button></div>{children}</div></div>;
}
export function ConfirmDialogFrame({ title, description, confirmLabel = "Delete", onConfirm, onCancel }: { title: string; description: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  return <ModalDialogFrame title={title} onClose={onCancel}><p className="text-[length:var(--t-13)] text-muted-foreground">{description}</p><div className="mt-4 flex justify-end gap-2"><button type="button" onClick={onCancel} className="h-8 rounded-[8px] border border-border px-3 text-[length:var(--t-12)]">Cancel</button><button type="button" onClick={onConfirm} className="h-8 rounded-[8px] bg-destructive px-3 text-[length:var(--t-12)] font-medium text-destructive-foreground">{confirmLabel}</button></div></ModalDialogFrame>;
}
export function SideDrawerSheet({ title, onClose, children, className }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  return <aside role="dialog" aria-label={title} className={cn("fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col border-l border-border bg-popover shadow-2xl", className)}><div className="flex h-12 items-center justify-between border-b border-border px-4 font-semibold text-foreground">{title}<button type="button" aria-label="Close" onClick={onClose}>×</button></div><div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div></aside>;
}
/* 187. PopoverCard, 188. HoverCardFrame, 189. TooltipLabel, 190. DropdownMenuFrame, 191. ContextMenuFrame */
export function PopoverCard({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-[12px] border border-border bg-popover p-3 text-popover-foreground shadow-xl", className)}>{children}</div>;
}
export function HoverCardFrame({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <span className="relative inline-block" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>{trigger}{open && <PopoverCard className="absolute left-0 top-full z-40 mt-1.5 w-64">{children}</PopoverCard>}</span>;
}
export function TooltipLabel({ text, children }: { text: string; children: ReactNode }) {
  return <span title={text} className="inline-flex">{children}</span>;
}
export function DropdownMenuFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <div role="menu" className={cn("min-w-[180px] rounded-[12px] border border-border bg-popover p-1.5 shadow-xl", className)}>{children}</div>;
}
export function ContextMenuFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <DropdownMenuFrame className={className}>{children}</DropdownMenuFrame>;
}
/* 192. EmptyStateCard, 193. ErrorStateCard, 194. OfflineBanner */
export function EmptyStateCard({ title, detail, action, className }: { title: string; detail?: string; action?: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-border p-10 text-center", className)}><h3 className="text-[15px] font-semibold text-foreground">{title}</h3>{detail && <p className="max-w-[40ch] text-[length:var(--t-12)] text-muted-foreground">{detail}</p>}{action && <div className="mt-2">{action}</div>}</div>;
}
export function ErrorStateCard({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }) {
  return <EmptyStateCard title="Something went wrong" detail={message} className={cn("border-destructive/35", className)} action={onRetry ? <button type="button" onClick={onRetry} className="h-8 rounded-[8px] border border-border bg-card px-3 text-[length:var(--t-12)] font-medium">Retry</button> : undefined} />;
}
export function OfflineBanner({ onRetry }: { onRetry?: () => void }) {
  return <AlertBanner tone="warning" message="You appear to be offline. Changes stay queued locally." action={onRetry ? <button type="button" onClick={onRetry} className="underline">Retry</button> : undefined} />;
}
/* 195. FallbackAvatar, 196. ProfileCard, 197. SettingsRow, 198. DangerZoneCard, 199. OnboardingChecklist, 200. ChangelogModal */
export function FallbackAvatar({ name, src, size = 32, className }: { name: string; src?: string; size?: number; className?: string }) {
  return src ? <img src={src} alt={name} width={size} height={size} className={cn("rounded-full object-cover", className)} /> : <span aria-label={name} style={{ width: size, height: size }} className={cn("grid shrink-0 place-items-center rounded-full bg-secondary text-[12px] font-semibold text-foreground", className)}>{name.slice(0, 2).toUpperCase()}</span>;
}
export function ProfileCard({ name, role, detail, className }: { name: string; role: string; detail?: string; className?: string }) {
  return <div className={cn("flex items-center gap-3 rounded-[12px] border border-border bg-card p-3", className)}><FallbackAvatar name={name} size={36} /><div className="min-w-0"><div className="truncate text-[length:var(--t-13)] font-semibold text-foreground">{name}</div><div className="truncate text-[length:var(--t-11)] text-muted-foreground">{role}</div>{detail && <div className="truncate text-[11px] text-muted-foreground">{detail}</div>}</div></div>;
}
export function SettingsRow({ label, description, control, className }: { label: string; description?: string; control: ReactNode; className?: string }) {
  return <div className={cn("flex items-center justify-between gap-4 border-b border-border py-3", className)}><div className="min-w-0"><div className="text-[length:var(--t-13)] font-medium text-foreground">{label}</div>{description && <div className="text-[length:var(--t-12)] text-muted-foreground">{description}</div>}</div><div className="shrink-0">{control}</div></div>;
}
export function DangerZoneCard({ title = "Danger zone", description, actionLabel, onAction, className }: { title?: string; description: string; actionLabel: string; onAction: () => void; className?: string }) {
  return <section className={cn("rounded-[12px] border border-destructive/40 bg-destructive/5 p-4", className)}><h3 className="text-[length:var(--t-13)] font-semibold text-destructive">{title}</h3><p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">{description}</p><button type="button" onClick={onAction} className="mt-3 h-8 rounded-[8px] bg-destructive px-3 text-[length:var(--t-12)] font-medium text-destructive-foreground">{actionLabel}</button></section>;
}
export function OnboardingChecklist({ items, className }: { items: { id: string; label: string; done: boolean; onClick?: () => void }[]; className?: string }) {
  return <ul className={cn("divide-y divide-border rounded-[12px] border border-border bg-card", className)}>{items.map((it) => <li key={it.id}><button type="button" onClick={it.onClick} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[length:var(--t-12)]"><span className={cn("grid size-4 place-items-center rounded-full border text-[10px]", it.done ? "border-success bg-success text-success-foreground" : "border-border")}>{it.done ? "✓" : ""}</span><span className={it.done ? "text-muted-foreground line-through" : "text-foreground"}>{it.label}</span></button></li>)}</ul>;
}
export function ChangelogModal({ version, entries, onClose }: { version: string; entries: string[]; onClose: () => void }) {
  return <ModalDialogFrame title={`What's new in ${version}`} onClose={onClose}><ul className="list-disc space-y-1.5 pl-4 text-[length:var(--t-12)] text-muted-foreground">{entries.map((e, i) => <li key={i}>{e}</li>)}</ul></ModalDialogFrame>;
}
