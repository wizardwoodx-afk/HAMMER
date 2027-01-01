/**
 * SelfImpulse OS — connectors/elicitation
 *
 * The elicitation bridge: MCP servers can ask the user a STRUCTURED
 * question mid-call ('elicitation/create' — a form with a schema). Those
 * requests are never answered by an agent guessing — they are queued as
 * in-app approval-shaped notifications (NotificationRecord kind 'system',
 * bodyEnc = the sealed form JSON) and the connector call blocks until the
 * user answers through the approvals API (`resolve`), or times out.
 * `McpClient.onElicitation` wires this in; `awaitAnswer` polls a decided
 * set so the answer arrives from the user, not from the model.
 */

import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { OsError } from "@/main/os/kernel/errors";
import { newId } from "@/main/os/kernel/ids";
import { osConfig } from "@/main/os/kernel/config";
import type { Space } from "@/main/os/kernel/space";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import type { NotificationRecord } from "@/main/os/schemas/shared";
import type { SpaceStore } from "@/main/os/storage/types";
import { connectorTable } from "./internal";

/** Options for constructing one space's elicitation bridge. */
export interface ElicitationBridgeOpts {
  space: Space;
  userId: string;
  store: SpaceStore;
  clock?: Clock;
  /** Root secret for the space keyring (default osConfig().keySecret). */
  rootSecret?: string;
  /** Poll cadence for awaitAnswer (default 25ms). */
  pollMs?: number;
}

/** Default wait before an unanswered elicitation gives up. */
export const ELICITATION_TIMEOUT_MS = 120_000;

/**
 * Queues MCP elicitation requests as approval-shaped notifications and
 * resolves them with the user's answer. One instance per space (the store
 * and keyring are space-bound); the decided set is in-memory because an
 * answer is a one-shot event, not durable state.
 */
export class ElicitationBridge {
  private readonly space: Space;
  private readonly userId: string;
  private readonly store: SpaceStore;
  private readonly clock: Clock;
  private readonly ring: SpaceKeyring;
  private readonly pollMs: number;
  private readonly decided = new Map<string, Record<string, unknown>>();

  constructor(opts: ElicitationBridgeOpts) {
    this.space = opts.space;
    this.userId = opts.userId;
    this.store = opts.store;
    this.clock = opts.clock ?? systemClock;
    this.ring = keyringFor(opts.space, opts.rootSecret ?? osConfig().keySecret);
    this.pollMs = opts.pollMs ?? 25;
  }

  /**
   * Queue one elicitation: writes the approval-shaped notification (kind
   * 'system', content-blind title, sealed form in bodyEnc) and returns the
   * elicitation id the approvals API will resolve.
   */
  enqueue(req: { message: string; form: Record<string, unknown> }): string {
    const id = newId.notificationId();
    const notification: NotificationRecord = {
      id,
      userId: this.userId,
      space: this.space,
      kind: "system",
      // Content-blind lock-screen text — the form body stays sealed.
      titleBlind: "A linked service needs your answer",
      bodyEnc: this.ring.seal(
        JSON.stringify({ elicitationId: id, message: req.message, form: req.form })
      ),
      readAt: null,
      createdAt: this.clock.iso(),
    };
    void this.notifications().put(notification);
    return id;
  }

  /**
   * Block until the user answers (via `resolve`) or the timeout lapses
   * (OsError 'approval_expired' — the connector call then fails rather
   * than inventing an answer). Polls the decided set; the answer is
   * whatever the approvals API recorded, verbatim.
   */
  async awaitAnswer(elicitationId: string, timeoutMs: number = ELICITATION_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const answer = this.decided.get(elicitationId);
      if (answer !== undefined) return answer;
      if (Date.now() >= deadline) {
        throw new OsError("approval_expired", "elicitation was not answered in time");
      }
      await sleep(this.pollMs);
    }
  }

  /**
   * The approvals API calls this with the user's decision. Records the
   * answer and marks the queued notification read. Unknown ids are a
   * no-op (the answer may arrive after timeout — late answers are
   * dropped, never fabricated).
   */
  resolve(elicitationId: string, answer: Record<string, unknown>): void {
    this.decided.set(elicitationId, answer);
    void this.notifications()
      .update(elicitationId, (row) => ({ ...row, readAt: this.clock.iso() }))
      .catch(() => undefined);
  }

  /**
   * The `onElicitation`-compatible handler: queue, wait for the user's
   * answer, hand it back to the MCP server as the elicitation response.
   */
  handler(timeoutMs: number = ELICITATION_TIMEOUT_MS) {
    return async (req: { message: string; form: Record<string, unknown> }) => {
      const id = this.enqueue(req);
      return await this.awaitAnswer(id, timeoutMs);
    };
  }

  /** The space's notifications table handle. */
  private notifications() {
    return connectorTable<NotificationRecord>(this.store, "notifications");
  }
}

/** Sleep helper (kept unref-free and short — the poll cadence is 25ms). */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
