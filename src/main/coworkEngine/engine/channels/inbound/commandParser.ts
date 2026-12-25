// Channel command grammar — prefix parsing, task intent, and rate windows.
/**
 * Pure helpers for recognizing commands and task requests in inbound channel
 * text. A single agent serves every conversation, so the grammar stays local
 * to one session. Nothing here touches sockets, the network, or the runtime.
 *
 * The supported verbs are the ones a one-agent session can answer locally:
 * status, tasks, approve, deny, help, and ping. Unknown names still parse as
 * commands so callers can answer with help instead of treating them as chat.
 */

import { ValidationError } from "../../shared/errors";

// ---------------------------------------------------------------------------
// Command table
// ---------------------------------------------------------------------------

/** Prefix every channel uses for commands. */
export const DEFAULT_COMMAND_PREFIX = "/cowork";

/** Verbs accepted after the prefix. */
export const CHANNEL_COMMANDS: readonly string[] = Object.freeze([
  "status",
  "tasks",
  "approve",
  "deny",
  "help",
  "ping",
]);

/** One parsed command, with lowercased name and verbatim arguments. */
export interface ChannelCommand {
  readonly name: string;
  readonly args: readonly string[];
  readonly raw: string;
}

/** Outcome of a prefix parse. Unknown command names still yield `matched`. */
export interface CommandParseResult {
  readonly matched: boolean;
  readonly command?: ChannelCommand;
}

/**
 * Parse a command from message text. The first whitespace token must equal
 * the prefix, case-insensitively, with an optional bot-mention suffix
 * (`/cowork@MyBot status`). A bare prefix parses as `help`.
 *
 * @param text - raw inbound text
 * @param prefix - command prefix to recognize
 * @returns parse result; `matched` is false for chat text
 */
export function parseChannelCommand(
  text: string,
  prefix: string = DEFAULT_COMMAND_PREFIX,
): CommandParseResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { matched: false };
  const firstSpace = trimmed.search(/\s/);
  const firstToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  const baseToken = firstToken.replace(/@.*$/, "");
  if (baseToken.toLowerCase() !== prefix.toLowerCase()) return { matched: false };
  const rest = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();
  if (rest.length === 0) {
    return { matched: true, command: { name: "help", args: [], raw: trimmed } };
  }
  const parts = rest.split(/\s+/);
  const name = (parts[0] ?? "").toLowerCase();
  const args = parts.slice(1);
  return { matched: true, command: { name, args, raw: trimmed } };
}

/** True when a parsed command name is one of the built-ins. */
export function isKnownCommand(name: string): boolean {
  return CHANNEL_COMMANDS.includes(name.toLowerCase());
}

// ---------------------------------------------------------------------------
// Task intent
// ---------------------------------------------------------------------------

/** `task: clean the garage` — explicit labeled form. */
const TASK_LABEL = /^\s*task\s*[:\u2014\u2013-]\s*/i;
/** `please start a task to refactor the docs` — imperative form. */
const TASK_VERB =
  /\b(?:start|launch|spawn|run|begin|create|kick\s+off)\s+(?:up\s+)?(?:(?:a|an|new|another|the)\s+)*task\b/i;
/** Connector swallowed after the keyword: `task to clean …`. */
const TASK_CONNECTOR = /^\s*(?:to|that|for|which|about|:)\s*/i;

/** True when the text reads as a request to run a task. */
export function detectTaskIntent(text: string): boolean {
  return TASK_LABEL.test(text) || TASK_VERB.test(text);
}

/**
 * Extract the task text from a task-intent message: strip the `task:` label
 * or the leading verb phrase plus one connector. Other text passes through.
 *
 * @param text - raw inbound text
 * @returns trimmed task text
 */
export function taskText(text: string): string {
  const labeled = TASK_LABEL.exec(text);
  if (labeled !== null) {
    return text.slice(labeled[0].length).replace(TASK_CONNECTOR, "").trim();
  }
  const verb = TASK_VERB.exec(text);
  if (verb !== null) {
    const after = text.slice(verb.index + verb[0].length);
    return after.replace(TASK_CONNECTOR, "").trim();
  }
  return text.trim();
}

// ---------------------------------------------------------------------------
// Rate windows
// ---------------------------------------------------------------------------

/** Sustained limit: 10 messages per rolling minute per conversation. */
export const RATE_WINDOW_MS = 60_000;
export const RATE_MAX_PER_WINDOW = 10;
/** Burst limit: 3 messages within any 3-second span per conversation. */
export const BURST_WINDOW_MS = 3_000;
export const BURST_MAX = 3;

/**
 * Small fixed-window counter. Each call to {@link hit} at a timestamp inside
 * the current window increments the count; a timestamp outside the window
 * starts a fresh bucket. A clock is injected so callers stay deterministic.
 */
export class FixedWindowCounter {
  private bucket = -1;
  private count = 0;

  /**
   * @param windowMs - window length, in milliseconds; must be positive
   * @param max - hits allowed per window; must be at least one
   * @param clock - source of the current timestamp
   */
  constructor(
    private readonly windowMs: number,
    private readonly max: number,
    private readonly clock: () => number = () => Date.now(),
  ) {
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new ValidationError("inbound.invalid_rate_config", "rate window must be a positive number", {
        windowMs,
      });
    }
    if (!Number.isFinite(max) || max < 1) {
      throw new ValidationError("inbound.invalid_rate_config", "rate limit must be at least one", { max });
    }
  }

  /**
   * Record a hit at `at` (defaults to the clock). Returns false when the
   * window is already full; a rejected hit does not increment the count.
   */
  hit(at: number = this.clock()): boolean {
    const now = Number.isFinite(at) ? at : this.clock();
    const nextBucket = Math.floor(now / this.windowMs);
    if (nextBucket !== this.bucket) {
      this.bucket = nextBucket;
      this.count = 0;
    }
    if (this.count >= this.max) return false;
    this.count += 1;
    return true;
  }

  /** Forget all history — used when a conversation is reset. */
  reset(): void {
    this.bucket = -1;
    this.count = 0;
  }
}
