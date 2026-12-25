/**
 * WhatsApp 24-hour customer service window (enterprise whatsapp-cloud):
 * Cloud API policy — businesses may send FREE-FORM (non-template) messages to
 * a user only inside the 24h window that opens with each user message;
 * outside the window only APPROVED TEMPLATE messages are deliverable. This
 * module tracks per-conversation windows and routes every outbound send.
 */
import { ConnectorValidationError } from '../../core/errors/index.js';

/** One tracked conversation window. */
export interface ConversationWindow {
  /** User's WhatsApp id (wa_id, digits). */
  waId: string;
  /** When the user's last inbound message landed (epoch ms). */
  lastInboundAt: number;
  /** When the business last sent (any type, epoch ms). */
  lastOutboundAt: number | null;
  /** Count of free-form sends inside the current window. */
  freeFormSends: number;
  /** Count of template sends. */
  templateSends: number;
}

/** Routing decision for an outbound send. */
export type OutboundRoute =
  | { mode: 'free-form'; windowClosesAt: number; remainingMs: number }
  | { mode: 'template'; reason: 'window-closed' | 'no-inbound-ever' }
  | { mode: 'blocked'; reason: 'window-closed-and-blocked' | 'no-inbound-and-blocked' };

/** Options for the window manager. */
export interface ServiceWindowOptions {
  /** Window length (WhatsApp: 24h). */
  windowMs: number;
  /** Block free-form outside window entirely instead of routing to templates. */
  blockOutsideWindow: boolean;
  now?: () => number;
}

/**
 * CustomerServiceWindow — per-conversation 24h window tracking + outbound
 * routing. `recordInbound` is called on every user message (opens/refreshes
 * the window); `recordOutbound` after a successful send; `route` decides
 * free-form vs template vs blocked BEFORE any platform call.
 */
export class CustomerServiceWindow {
  private readonly conversations = new Map<string, ConversationWindow>();
  private readonly windowMs: number;
  private readonly blockOutsideWindow: boolean;
  private readonly now: () => number;

  constructor(opts: ServiceWindowOptions) {
    this.windowMs = opts.windowMs;
    this.blockOutsideWindow = opts.blockOutsideWindow;
    this.now = opts.now ?? Date.now;
  }

  /** Record an inbound user message (opens/refreshes the window). */
  recordInbound(waId: string, at?: number): ConversationWindow {
    const timestamp = at ?? this.now();
    const existing = this.conversations.get(waId);
    if (existing === undefined) {
      const fresh: ConversationWindow = { waId, lastInboundAt: timestamp, lastOutboundAt: null, freeFormSends: 0, templateSends: 0 };
      this.conversations.set(waId, fresh);
      return fresh;
    }
    existing.lastInboundAt = timestamp;
    return existing;
  }

  /** Record a successful outbound send (mode determines the counter). */
  recordOutbound(waId: string, mode: 'free-form' | 'template', at?: number): void {
    const conversation = this.conversations.get(waId) ?? this.recordInbound(waId, at);
    conversation.lastOutboundAt = at ?? this.now();
    if (mode === 'free-form') conversation.freeFormSends++;
    else conversation.templateSends++;
  }

  /** Whether the conversation's window is open right now. */
  isWindowOpen(waId: string, at?: number): boolean {
    const conversation = this.conversations.get(waId);
    if (conversation === undefined) return false;
    const now = at ?? this.now();
    return now - conversation.lastInboundAt < this.windowMs;
  }

  /** When the current window closes (null when no window). */
  windowClosesAt(waId: string): number | null {
    const conversation = this.conversations.get(waId);
    return conversation === undefined ? null : conversation.lastInboundAt + this.windowMs;
  }

  /** ms remaining in the window (0 when closed / never opened). */
  remainingMs(waId: string, at?: number): number {
    const closes = this.windowClosesAt(waId);
    if (closes === null) return 0;
    return Math.max(0, closes - (at ?? this.now()));
  }

  /**
   * Route an outbound send:
   * - window open → free-form allowed,
   * - window closed → template mode (or blocked when blockOutsideWindow),
   * - no inbound ever → template mode (or blocked).
   */
  route(waId: string, at?: number): OutboundRoute {
    const conversation = this.conversations.get(waId);
    const now = at ?? this.now();
    if (conversation === undefined) {
      return this.blockOutsideWindow
        ? { mode: 'blocked', reason: 'no-inbound-and-blocked' }
        : { mode: 'template', reason: 'no-inbound-ever' };
    }
    const remaining = conversation.lastInboundAt + this.windowMs - now;
    if (remaining > 0) {
      return { mode: 'free-form', windowClosesAt: conversation.lastInboundAt + this.windowMs, remainingMs: remaining };
    }
    return this.blockOutsideWindow
      ? { mode: 'blocked', reason: 'window-closed-and-blocked' }
      : { mode: 'template', reason: 'window-closed' };
  }

  /** Assert a free-form send is allowed (throws when the window is shut). */
  assertFreeFormAllowed(waId: string, at?: number): void {
    const decision = this.route(waId, at);
    if (decision.mode === 'free-form') return;
    throw new ConnectorValidationError(
      `whatsapp free-form message to ${waId} blocked: ${decision.mode} (${decision.reason}) — send an approved template instead`,
      'whatsapp-cloud',
      [{ path: 'window', message: decision.reason }],
    );
  }

  /** Prune closed conversations older than `keepClosedForMs` (memory bound). */
  prune(keepClosedForMs = 7 * 24 * 3_600_000): number {
    const now = this.now();
    let pruned = 0;
    for (const [waId, conversation] of this.conversations) {
      if (now - conversation.lastInboundAt > this.windowMs + keepClosedForMs) {
        this.conversations.delete(waId);
        pruned++;
      }
    }
    return pruned;
  }

  /** Snapshot of a conversation (diagnostics + tests). */
  snapshot(waId: string): ConversationWindow | null {
    const conversation = this.conversations.get(waId);
    return conversation === undefined ? null : { ...conversation };
  }

  /** Count of tracked conversations. */
  get size(): number {
    return this.conversations.size;
  }
}
