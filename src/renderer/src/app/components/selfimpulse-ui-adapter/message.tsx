/**
 * SelfImpulse - message adapter.
 *
 * The transcript entry in the four catalog voices (user / agent / system /
 * tool). The app's conversation code speaks of the assistant voice as
 * "assistant", so the adapter accepts that spelling and maps it onto the
 * catalog's "agent" - everything else passes through unchanged.
 *
 * A11y: the catalog owns the semantics - the root carries `data-variant` for
 * styling, tool turns expose a status dot that is decorative, and the body
 * stays plain readable text.
 */
import type { ReactNode } from "react";
import { Message } from "@renderer/selfimpulse-ui/components/ui/message";
import type { MessageVariant, ToolStatus } from "@renderer/selfimpulse-ui/components/ui/message";
import { SiScope } from "./scope";

/** The app-facing voices: the catalog's four plus the app's "assistant" spelling. */
export type SiMessageVoice = MessageVariant | "assistant";

const VOICE_TO_VARIANT: Record<SiMessageVoice, MessageVariant> = {
  user: "user",
  agent: "agent",
  assistant: "agent",
  system: "system",
  tool: "tool",
};

export interface SiMessageProps {
  /** The speaker voice. `assistant` is an alias of `agent`. */
  variant: SiMessageVoice;
  /** Speaker name for the user/agent header strip. */
  sender?: string;
  /** Timestamp, rendered in mono tabular figures. */
  timestamp?: string;
  /** Model identifier (agent header strip only). */
  model?: string;
  /** Streaming marker (agent only): blinking cursor after the body. */
  streaming?: boolean;
  /** Tool-call lifecycle (tool only), drives the header status dot. */
  status?: ToolStatus;
  /** Tool-call duration, already formatted (`240ms`). */
  duration?: string;
  /** Body; strings render pre-wrapped at the house reading size. */
  children?: ReactNode;
  /** Layout-only class pass-through. */
  className?: string;
}

export function SiMessage({
  variant,
  sender,
  timestamp,
  model,
  streaming,
  status,
  duration,
  children,
  className,
}: SiMessageProps) {
  return (
    <SiScope>
      <Message
        className={className}
        variant={VOICE_TO_VARIANT[variant] ?? "agent"}
        sender={sender}
        timestamp={timestamp}
        model={model}
        streaming={streaming}
        status={status}
        duration={duration}
      >
        {children}
      </Message>
    </SiScope>
  );
}
