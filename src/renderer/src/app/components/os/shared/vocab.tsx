"use client";

/* ============================================================================
   OS SHARED VOCABULARY
   ----------------------------------------------------------------------------
   The control vocabulary shared by settings and the proactive inbox hub:
   field labels, text inputs, info/toggle chips, and the destructive-confirm
   dialog. One definition keeps both modules speaking the same visual language.
   ========================================================================= */

import { type ReactNode } from "react";
import { Check } from "@/components/ui/icons";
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
import { cn } from "@/lib/utils";

/** The label that sits above every input. */
export function FieldLabel({
  children,
  htmlFor,
  hint,
  className,
}: {
  children: ReactNode;
  htmlFor?: string;
  hint?: string;
  className?: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={cn(
        "mb-2 block text-[length:var(--t-12)] font-medium text-foreground/80",
        className,
      )}
    >
      {children}
      {hint && <span className="ml-1.5 font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** The one text input style: label sits above, mono optional. */
export function TextInput({
  mono,
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
  return (
    <input
      {...props}
      className={cn(
        "h-9 w-full rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3.5 text-[length:var(--t-13)] text-foreground",
        "transition-[border-color,background-color,box-shadow] duration-150 ease-out",
        "hover:border-foreground/20 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/25",
        "placeholder:text-muted-foreground/80 disabled:cursor-not-allowed disabled:opacity-60",
        mono && "font-mono text-[length:var(--t-13)]",
        className,
      )}
    />
  );
}

/** Neutral info chip - metadata that is not a status. */
export function InfoChip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1 rounded-md border border-border bg-secondary/50 px-2 text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Pressable chip with a check when active - filters and tool grants. */
export function ToggleChip({
  label,
  active,
  onClick,
  className,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-2.5 text-[length:var(--t-12)] font-medium transition-[background-color,color,border-color,transform] duration-200 ease-out",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.97] active:duration-100",
        active
          ? "border-ring/25 bg-ring/10 text-foreground"
          : "border-border bg-secondary/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-3.5 items-center justify-center rounded-[4px] border",
          active ? "border-ring/40 bg-ring/15 text-ring" : "border-border",
        )}
        aria-hidden
      >
        {active && <Check className="size-2.5" strokeWidth={2.4} />}
      </span>
      {label}
    </button>
  );
}

/** Destructive-confirm dialog that guards irreversible-looking controls. */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-left text-[length:var(--t-14)]">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-left text-[length:var(--t-13)] leading-relaxed">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-8 rounded-[var(--shape-control)] text-[length:var(--t-13)] transition-[background-color,color,transform] duration-200 ease-out active:scale-[0.97]">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={onConfirm}
            className="h-8 rounded-[var(--shape-control)] bg-destructive text-[length:var(--t-13)] font-medium text-destructive-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-destructive/90 active:scale-[0.97]"
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
