"use client";

import { CircleAlert, RotateCcw } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import {
  humanizeProviderErrorText,
  isSensitivityBlockMessage,
} from "@shared/errorText";
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

/* ============================================================================
   SESSION MODULE — turn error notice
   ----------------------------------------------------------------------------
   The honest stream fault, one step quieter than the answer. Ordinary
   failures stay a compact line with Retry. A sensitivity-routing block is a
   policy stop, not a transient fault: it keeps the exact reason (tier and
   categories, never content) and adds the real next steps a person has —
   switch to a local model, review the model/provider settings, or remove the
   sensitive material and retry. Nothing here weakens the gate: the block
   stays a block, it just stops being a dead end.

   ========================================================================= */

/* The notice lies in the thread like the text around it: a tint and one edge. */
const NOTICE_SURFACE =
  "shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--destructive)_18%,transparent)]";

const MARK_WELL = "mt-0.5 flex size-5 shrink-0 items-center justify-center";

const ACTION =
  "h-6 shrink-0 gap-1 rounded-md px-1.5 text-[length:var(--t-11)] text-muted-foreground hover:bg-accent/40 hover:text-foreground";

/** Jump to a Settings section from inside the thread. */
export function openSettingsTab(tab: SettingsTab): void {
  const state = useSelfImpulse.getState();
  state.setModule("settings");
  state.setSettingsTab(tab);
}

export interface TurnErrorNoticeProps {
  message: string;
  onRetry?: () => void;
  className?: string;
}

export function TurnErrorNotice({ message, onRetry, className }: TurnErrorNoticeProps) {
  const text = humanizeProviderErrorText(message);
  const sensitivity = isSensitivityBlockMessage(text);

  return (
    <div
      role="alert"
      className={cn(
        "flex animate-fade-in flex-wrap items-start gap-x-2 gap-y-1.5 rounded-xl bg-destructive/[0.06] px-3 py-2 motion-reduce:animate-none",
        NOTICE_SURFACE,
        className,
      )}
    >
      <span className={MARK_WELL}>
        <CircleAlert className="size-3.5 text-destructive" strokeWidth={1.8} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 basis-0 text-[length:var(--t-12)] leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {text}
      </span>
      {sensitivity && (
        <p className="w-full min-w-0 pl-7 text-[length:var(--t-11)] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          Nothing left the device. This content cannot reach a cloud model: switch to a
          local model, or remove the sensitive material and retry.
        </p>
      )}
      {sensitivity && (
        <div className="flex w-full flex-wrap items-center gap-1 pl-7">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openSettingsTab("models")}
            className={ACTION}
          >
            Model settings
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openSettingsTab("providers")}
            className={ACTION}
          >
            Providers
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openSettingsTab("policies")}
            className={ACTION}
          >
            Policy status
          </Button>
        </div>
      )}
      {onRetry && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRetry}
          className="ml-auto h-6 shrink-0 gap-1 rounded-md px-1.5 text-[length:var(--t-11)] text-[color-mix(in_oklch,var(--destructive)_85%,var(--foreground))] hover:bg-destructive/10 hover:text-destructive"
        >
          <RotateCcw className="size-3" strokeWidth={1.8} />
          Retry
        </Button>
      )}
    </div>
  );
}
