/**
 * SelfImpulse - tool card adapter.
 *
 * The generic chrome around one tool call: a mono header strip (tool name,
 * semantic status dot, tabular elapsed), the arguments and result folded
 * behind the house disclosure, and a cancel control that sits OUTSIDE the
 * toggle - canceling a call never collapses it. The app's status spelling is
 * the observability one (`ok` / `error`), so the adapter normalizes the union
 * and degrades unknown runtime values to `running`.
 *
 * Merge rule (UI-CATALOG section 2.6): this is chrome for calls the app has
 * no domain card for. `McpInvocationCard`, `TerminalBlock` and the approval
 * checkpoint stay the domain views; nothing here replaces them.
 *
 * A11y: the catalog owns the contract - the header toggle is a button with
 * `aria-expanded` / `aria-controls`, the open body is a labelled region, and a
 * card with no args or result renders no disclosure semantics at all.
 */
import { ToolCallCard } from "@renderer/selfimpulse-ui/components/ui/tool-card";
import type { ToolCallStatus } from "@renderer/selfimpulse-ui/components/ui/tool-card";
import { SiScope } from "./scope";

/** The app's tool lifecycle spellings: app names plus the catalog's. */
export type SiToolStatus = "running" | "ok" | "error" | "succeeded" | "failed";

const STATUS_TO_CALL: Record<SiToolStatus, ToolCallStatus> = {
  running: "running",
  ok: "succeeded",
  error: "failed",
  succeeded: "succeeded",
  failed: "failed",
};

/** Normalizes the app's status spellings; unknown values degrade to running. */
export function toToolCallStatus(status?: SiToolStatus): ToolCallStatus {
  if (status === undefined) return "running";
  return STATUS_TO_CALL[status] ?? "running";
}

export interface SiToolCardProps {
  /** Tool name, mono in the header strip. */
  tool: string;
  /** Arguments: records render as a key/value grid, raw values as a preview. */
  args?: unknown;
  /** Result payload: strings render as-is, anything else pretty JSON. */
  result?: unknown;
  /** Lifecycle in the app's spelling. Default `running`. */
  status?: SiToolStatus;
  /** Elapsed milliseconds - the app's field name for the catalog's elapsed. */
  durationMs?: number;
  /** Cancel affordance, rendered only while running. Omit to hide. */
  onCancel?: () => void;
  /** Controlled open state of the args/result body. */
  open?: boolean;
  /** Initial open state when uncontrolled. Default collapsed. */
  defaultOpen?: boolean;
  /** Reports every open-state change. */
  onOpenChange?: (open: boolean) => void;
  /** Layout-only class pass-through. */
  className?: string;
}

export function SiToolCard({
  tool,
  args,
  result,
  status,
  durationMs,
  onCancel,
  open,
  defaultOpen,
  onOpenChange,
  className,
}: SiToolCardProps) {
  return (
    <SiScope>
      <ToolCallCard
        tool={tool}
        args={args}
        result={result}
        status={toToolCallStatus(status)}
        elapsedMs={durationMs}
        onCancel={onCancel}
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange}
        className={className}
      />
    </SiScope>
  );
}
