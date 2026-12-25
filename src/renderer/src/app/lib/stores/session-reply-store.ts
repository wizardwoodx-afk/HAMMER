"use client";

import { create } from "zustand";

/* ============================================================================
   SESSION MODULE - reply context
   ----------------------------------------------------------------------------
   The message a draft is answering, held while the composer is open: set by
   the per-message menu's Reply, shown as a dismissible chip above the field,
   quoted into the sent text, and cleared by the chip's X or by the send.

   In memory only - a reply is drafting state, not history - and the composer
   clears it on mount/unmount so a reply can never leak into another session.
   ========================================================================= */

export interface SessionReply {
  /** the turn being answered */
  turnId: string;
  /** who wrote it - "You" or the agent's name */
  author: string;
  /** the message text, quoted on send */
  content: string;
  /** the backend task the turn belongs to, when the thread has one */
  taskId?: string;
}

interface SessionReplyState {
  reply: SessionReply | null;
  setReply: (reply: SessionReply) => void;
  clearReply: () => void;
}

export const useSessionReplyStore = create<SessionReplyState>((set) => ({
  reply: null,
  setReply: (reply) => set({ reply }),
  clearReply: () => set({ reply: null }),
}));

/** How much of a message a reply quote carries: a quote, not a copy. */
export const REPLY_QUOTE_MAX_LINES = 6;
export const REPLY_QUOTE_MAX_CHARS = 600;

/**
 * The quote block a replied-to send starts with: the author named once, the
 * message as markdown quote lines, clipped so a long answer cannot double the
 * size of the sent message.
 */
export function replyQuoteBlock(reply: SessionReply): string {
  const body = reply.content.trim();
  const clipped =
    body.length > REPLY_QUOTE_MAX_CHARS
      ? `${body.slice(0, REPLY_QUOTE_MAX_CHARS).trimEnd()}…`
      : body;
  const all = clipped.split(/\r?\n/);
  const lines = all.slice(0, REPLY_QUOTE_MAX_LINES);
  if (all.length > lines.length) lines.push("…");
  return [
    `> In reply to ${reply.author}:`,
    ...lines.map((line) => (line ? `> ${line}` : ">")),
  ].join("\n");
}
