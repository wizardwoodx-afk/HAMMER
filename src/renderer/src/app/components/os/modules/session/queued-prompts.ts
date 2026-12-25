"use client";

import type { AttachmentRef, PermissionMode } from "@shared/types";

/* ============================================================================
   SESSION MODULE — the queued-prompt model
   ----------------------------------------------------------------------------
   A prompt typed while the agent is replying can wait in line instead of
   jumping in: it is held here, visible in the composer's dock, and delivered
   one at a time as each turn settles. Steer stays the default (Enter); the
   queue is the explicit alternative (Ctrl/Cmd+Enter), and every held prompt
   can be sent now, pulled back into the field for editing, or withdrawn.
   The functions are pure so those rules are testable without the composer.
   ========================================================================= */

/** one prompt waiting for the running turn to finish */
export interface QueuedPrompt {
  id: string;
  content: string;
  attachments?: AttachmentRef[];
  /** the permission law it was queued under (re-applied when it is sent) */
  permissionMode?: PermissionMode;
}

let seq = 0;

/** unique inside one window; the prefix keeps ids readable in tests */
export function nextQueuedPromptId(): string {
  return `q-${Date.now().toString(36)}-${(seq++).toString(36)}`;
}

/** append one prompt (an empty draft never enters the queue) */
export function enqueuePrompt(
  queue: readonly QueuedPrompt[],
  prompt: QueuedPrompt,
): QueuedPrompt[] {
  if (!prompt.content.trim()) return [...queue];
  return [...queue, prompt];
}

/** put a prompt back at the head (a send-now that failed keeps its place) */
export function restorePrompt(
  queue: readonly QueuedPrompt[],
  prompt: QueuedPrompt,
): QueuedPrompt[] {
  return [prompt, ...queue.filter((item) => item.id !== prompt.id)];
}

/** withdraw one prompt by id; the rest keep their order */
export function removePrompt(
  queue: readonly QueuedPrompt[],
  id: string,
): QueuedPrompt[] {
  return queue.filter((prompt) => prompt.id !== id);
}

/** withdraw and return one prompt (null when it is already gone) */
export function takePrompt(
  queue: readonly QueuedPrompt[],
  id: string,
): { queue: QueuedPrompt[]; prompt: QueuedPrompt } | null {
  const prompt = queue.find((item) => item.id === id);
  if (!prompt) return null;
  return { queue: queue.filter((item) => item.id !== id), prompt };
}

/** withdraw and return the oldest prompt (the one the next turn sends) */
export function takeFirstPrompt(
  queue: readonly QueuedPrompt[],
): { queue: QueuedPrompt[]; prompt: QueuedPrompt } | null {
  const [prompt, ...rest] = queue;
  if (!prompt) return null;
  return { queue: rest, prompt };
}

/** the field after a queued prompt is pulled back into it: an empty draft
    takes the text outright, a non-empty one keeps its own lines above it */
export function mergeTakenPrompt(draft: string, taken: string): string {
  const queued = taken.trim();
  if (!queued) return draft;
  if (!draft.trim()) return queued;
  return `${draft.replace(/\s+$/, "")}\n\n${queued}`;
}

/** is this Enter a queue chord? Ctrl+Enter (Cmd+Enter on a Mac) while the
    agent is replying; every other Enter keeps its ordinary meaning */
export function isQueueChord(
  event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
  isStreaming: boolean,
): boolean {
  return (
    isStreaming &&
    event.key === "Enter" &&
    !event.shiftKey &&
    (event.ctrlKey === true || event.metaKey === true)
  );
}
