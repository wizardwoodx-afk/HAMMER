"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AttachmentRef, PermissionMode } from "@shared/types";
import {
  enqueuePrompt,
  nextQueuedPromptId,
  removePrompt,
  restorePrompt,
  takeFirstPrompt,
  takePrompt,
  type QueuedPrompt,
} from "./queued-prompts";

/* ============================================================================
   SESSION MODULE — the queued-prompt controller
   ----------------------------------------------------------------------------
   Holds the prompts typed while a turn is running, hands them to the dock and
   delivers them one per settled turn. An interrupted turn delivers nothing:
   the interrupt path takes the next prompt back into the field instead, so a
   stop never secretly starts another run. State lives in a ref beside the
   React state so several moves inside one tick compose from the current list.
   ========================================================================= */

export interface UsePromptQueue {
  items: QueuedPrompt[];
  /** hold the draft; returns the held prompt (null for an empty draft) */
  enqueue: (
    content: string,
    attachments?: AttachmentRef[],
    permissionMode?: PermissionMode,
  ) => QueuedPrompt | null;
  remove: (id: string) => void;
  /** withdraw one prompt for send-now or edit */
  take: (id: string) => QueuedPrompt | null;
  /** withdraw the oldest prompt (the interrupt take-back) */
  takeFirst: () => QueuedPrompt | null;
  /** put a prompt back at the head when its send-now failed */
  restore: (prompt: QueuedPrompt) => void;
  /** the running turn ended by the operator's interrupt: no auto-delivery */
  markInterrupted: () => void;
}

export function usePromptQueue(options: {
  isStreaming: boolean;
  /** deliver one prompt through the ordinary send path */
  onDeliver: (prompt: QueuedPrompt) => void;
}): UsePromptQueue {
  const { isStreaming } = options;
  const [items, setItems] = useState<QueuedPrompt[]>([]);
  const itemsRef = useRef<QueuedPrompt[]>([]);
  const deliverRef = useRef(options.onDeliver);
  const wasStreaming = useRef(false);
  const interrupted = useRef(false);

  /* the delivery callback is re-created with the composer every render; the
     ref keeps the flush effect from re-running on each one */
  useEffect(() => {
    deliverRef.current = options.onDeliver;
  });

  const commit = useCallback((next: QueuedPrompt[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const enqueue = useCallback(
    (
      content: string,
      attachments?: AttachmentRef[],
      permissionMode?: PermissionMode,
    ): QueuedPrompt | null => {
      if (!content.trim()) return null;
      const prompt: QueuedPrompt = {
        id: nextQueuedPromptId(),
        content: content.trim(),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(permissionMode ? { permissionMode } : {}),
      };
      commit(enqueuePrompt(itemsRef.current, prompt));
      return prompt;
    },
    [commit],
  );

  const remove = useCallback(
    (id: string) => commit(removePrompt(itemsRef.current, id)),
    [commit],
  );

  const take = useCallback(
    (id: string): QueuedPrompt | null => {
      const result = takePrompt(itemsRef.current, id);
      if (!result) return null;
      commit(result.queue);
      return result.prompt;
    },
    [commit],
  );

  const takeFirst = useCallback((): QueuedPrompt | null => {
    const result = takeFirstPrompt(itemsRef.current);
    if (!result) return null;
    commit(result.queue);
    return result.prompt;
  }, [commit]);

  const restore = useCallback(
    (prompt: QueuedPrompt) => commit(restorePrompt(itemsRef.current, prompt)),
    [commit],
  );

  const markInterrupted = useCallback(() => {
    interrupted.current = true;
  }, []);

  /* one delivery per settled turn: the head leaves the queue and goes out
     through the ordinary send path, which starts the next stream */
  useEffect(() => {
    if (isStreaming) {
      wasStreaming.current = true;
      return;
    }
    if (!wasStreaming.current) return;
    wasStreaming.current = false;
    if (interrupted.current) {
      interrupted.current = false;
      return;
    }
    const head = itemsRef.current[0];
    if (!head) return;
    commit(itemsRef.current.slice(1));
    deliverRef.current(head);
  }, [isStreaming, commit]);

  return { items, enqueue, remove, take, takeFirst, restore, markInterrupted };
}
