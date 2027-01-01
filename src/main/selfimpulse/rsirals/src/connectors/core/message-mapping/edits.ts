/**
 * Edit/delete propagation (message-mapping): platform edit-window policies,
 * applying edits/deletes to NormalizedMessage immutably, producing the
 * corresponding ConnectorEvents, and a word-level diff summary for audit logs
 * (LCS on words — same approach as core/utils/diff but token-granular).
 */
import type { ConnectorEvent } from '../schemas/events.js';
import type { NormalizedMessage } from '../schemas/message.js';
import { ConnectorStateError } from '../errors/index.js';

/** Platform edit policy: how long a sent message may still be edited. */
export interface EditPolicy {
  platform: string;
  /** Edit window in ms; null = unlimited. */
  windowMs: number | null;
  /** Max number of edits (null = unlimited). */
  maxEdits: number | null;
}

/** Reference edit policies per platform (documented platform behavior). */
export const EDIT_POLICIES: Readonly<Record<string, EditPolicy>> = {
  slack: { platform: 'slack', windowMs: null, maxEdits: null },
  discord: { platform: 'discord', windowMs: null, maxEdits: null },
  telegram: { platform: 'telegram', windowMs: 48 * 60 * 60 * 1000, maxEdits: null },
  whatsapp: { platform: 'whatsapp', windowMs: 15 * 60 * 1000, maxEdits: 3 },
  matrix: { platform: 'matrix', windowMs: null, maxEdits: null },
  teams: { platform: 'teams', windowMs: 24 * 60 * 60 * 1000, maxEdits: null },
};

/** Outcome of an edit-window check. */
export interface EditCheck {
  allowed: boolean;
  reason: string | null;
}

/** Check whether an edit is allowed by the platform policy. */
export function checkEditAllowed(policy: EditPolicy, message: NormalizedMessage, at: number): EditCheck {
  if (message.deletedAt !== null) {
    return { allowed: false, reason: 'message already deleted' };
  }
  if (message.author.isSelf === false) {
    return { allowed: false, reason: 'cannot edit a message authored by someone else' };
  }
  if (policy.windowMs !== null) {
    const age = at - message.createdAt;
    if (age > policy.windowMs) {
      return { allowed: false, reason: `edit window of ${policy.windowMs}ms exceeded (age ${age}ms)` };
    }
  }
  if (policy.maxEdits !== null && message.editedAt !== null) {
    // NormalizedMessage carries the latest edit timestamp; a full edit count
    // would need platform history — connectors with maxEdits track it themselves.
    return { allowed: false, reason: `platform allows at most ${policy.maxEdits} edits` };
  }
  return { allowed: true, reason: null };
}

/** Result of applying an edit. */
export interface EditApplication {
  message: NormalizedMessage;
  event: ConnectorEvent;
  summary: EditSummary;
}

/** Word-level diff summary of an edit. */
export interface EditSummary {
  wordsAdded: number;
  wordsRemoved: number;
  similarity: number;
}

/** Compute a word-level diff summary between old and new text. */
export function computeEditSummary(oldText: string, newText: string): EditSummary {
  const a = tokenize(oldText);
  const b = tokenize(newText);
  const lcs = lcsLength(a, b);
  const total = Math.max(a.length, b.length, 1);
  return {
    wordsAdded: b.length - lcs,
    wordsRemoved: a.length - lcs,
    similarity: lcs / total,
  };
}

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}

/** Classic O(n·m) LCS length on word tokens (edit texts are small). */
function lcsLength(a: readonly string[], b: readonly string[]): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
    }
  }
  return dp[a.length]![b.length]!;
}

/** Apply an edit to a message (immutable) + produce the message.edited event. */
export function applyEdit(message: NormalizedMessage, newText: string, at: number, policy?: EditPolicy): EditApplication {
  if (policy) {
    const check = checkEditAllowed(policy, message, at);
    if (!check.allowed) {
      throw new ConnectorStateError(
        `edit rejected: ${check.reason}`,
        message.platform,
        'connected',
        'connected',
      );
    }
  }
  if (message.deletedAt !== null) {
    throw new ConnectorStateError('cannot edit a deleted message', message.platform, 'connected', 'connected');
  }
  const updated: NormalizedMessage = {
    ...message,
    text: newText,
    editedAt: at,
  };
  const event: ConnectorEvent = {
    type: 'message.edited',
    messageId: message.id,
    platform: message.platform,
    channelId: message.channelId,
    newText,
    editedAt: at,
  };
  return { message: updated, event, summary: computeEditSummary(message.text, newText) };
}

/** Result of applying a delete. */
export interface DeleteApplication {
  message: NormalizedMessage;
  event: ConnectorEvent;
}

/** Apply a delete (tombstone) to a message + produce the message.deleted event. */
export function applyDelete(message: NormalizedMessage, at: number): DeleteApplication {
  if (message.deletedAt !== null) {
    throw new ConnectorStateError('message already deleted', message.platform, 'connected', 'connected');
  }
  const updated: NormalizedMessage = {
    ...message,
    deletedAt: at,
  };
  const event: ConnectorEvent = {
    type: 'message.deleted',
    messageId: message.id,
    platform: message.platform,
    channelId: message.channelId,
    threadId: message.threadId,
    deletedAt: at,
  };
  return { message: updated, event };
}

/** True when a message was edited at any point. */
export function isEdited(message: NormalizedMessage): boolean {
  return message.editedAt !== null;
}

/** True when a message is a tombstone. */
export function isDeleted(message: NormalizedMessage): boolean {
  return message.deletedAt !== null;
}

/** True when a message is part of a thread (reply or root with replies). */
export function isThreaded(message: NormalizedMessage): boolean {
  return message.threadId !== null || message.parentId !== null;
}

/** Thread root id: threadId (platform canonical) or the message itself. */
export function threadRootOf(message: NormalizedMessage): string {
  return message.threadId ?? message.parentId ?? message.id;
}
