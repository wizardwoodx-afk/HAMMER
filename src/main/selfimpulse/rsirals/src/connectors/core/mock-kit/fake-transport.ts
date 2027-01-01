/**
 * Deterministic fake transports (mock-kit): a scriptable websocket socket, a
 * scriptable long-poll source, and a webhook server harness that signs with
 * real HMAC. Every connector test can run offline against these — scripted
 * events fire in order, sent data is recorded, and failures are injectable.
 */
import { randomHex, sha256 } from '../../../core/utils/index.js';
import { webhookSignature, type PollBatch, type PollFn, type SocketLike } from '../connection/transports.js';
import type { NormalizedMention } from '../schemas/message.js';

/* ------------------------------------------------------------------ */
/* Scripted websocket                                                 */
/* ------------------------------------------------------------------ */

/** One scripted websocket event. */
export type ScriptedSocketEvent =
  | { kind: 'open'; afterMs?: number }
  | { kind: 'message'; data: string; afterMs?: number }
  | { kind: 'close'; code: number; reason: string; afterMs?: number }
  | { kind: 'error'; message: string; afterMs?: number };

/** Recorded outbound send. */
export interface RecordedSend {
  data: string;
  at: number;
}

type Handler = (...args: never[]) => void;

/**
 * ScriptedSocket — a SocketLike that plays a script: 'open' fires on
 * connect (or after the scripted delay), then messages/closes/errors fire in
 * order via a fake clock. `sends` records every `send()`.
 */
export class ScriptedSocket implements SocketLike {
  readonly sends: RecordedSend[] = [];
  readonly opened: number[] = [];
  readonly closed: Array<{ code: number; reason: string; at: number }> = [];
  readonly errors: string[] = [];
  private handlers = new Map<string, Handler[]>();
  private script: readonly ScriptedSocketEvent[];
  private scriptIdx = 0;
  private connected = false;
  private failNextSend: string | null = null;

  constructor(
    script: readonly ScriptedSocketEvent[] = [{ kind: 'open' }],
    private readonly now: () => number = Date.now,
  ) {
    this.script = script;
  }

  /** SocketLike: register a handler. */
  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: string) => void): void;
  on(event: 'close', cb: (code: number, reason: string) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  on(event: string, cb: (...args: never[]) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb as unknown as Handler);
    this.handlers.set(event, list);
  }

  /** SocketLike: record the outbound frame. */
  send(data: string): void {
    if (this.failNextSend) {
      const err = this.failNextSend;
      this.failNextSend = null;
      throw new Error(err);
    }
    this.sends.push({ data, at: this.now() });
    // deterministic echo: a message socket replies with an ack script item is NOT automatic;
    // tests script explicit replies.
  }

  /** SocketLike: close. */
  close(code = 1000, reason = 'client-close'): void {
    if (!this.connected) return;
    this.connected = false;
    this.closed.push({ code, reason, at: this.now() });
    this.emit('close', code, reason);
  }

  /** Make the next send() throw (fault injection). */
  failSendOnce(message: string): void {
    this.failNextSend = message;
  }

  /** Play the script: call after handlers are registered by the transport. */
  async play(delay: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
    while (this.scriptIdx < this.script.length) {
      const event = this.script[this.scriptIdx]!;
      this.scriptIdx++;
      if (event.afterMs && event.afterMs > 0) await delay(event.afterMs);
      switch (event.kind) {
        case 'open':
          this.connected = true;
          this.opened.push(this.now());
          this.emit('open');
          break;
        case 'message':
          this.emit('message', event.data);
          break;
        case 'close':
          this.connected = false;
          this.closed.push({ code: event.code, reason: event.reason, at: this.now() });
          this.emit('close', event.code, event.reason);
          return;
        case 'error':
          this.errors.push(event.message);
          this.emit('error', new Error(event.message));
          break;
      }
    }
  }

  /** Advance to the scripted close without delays (test fast-forward). */
  playSync(): void {
    void this.play(() => Promise.resolve());
  }

  /** Fire a message immediately (outside the script). */
  pushMessage(data: string): void {
    this.emit('message', data);
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const h of this.handlers.get(event) ?? []) {
      (h as (...a: unknown[]) => void)(...args);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Scripted long-poll                                                 */
/* ------------------------------------------------------------------ */

/** One scripted poll round. */
export interface ScriptedPollRound {
  events: string[];
  cursor: string | null;
  /** ms the poll function should "take" (advance). */
  takeMs?: number;
  /** When set, the poll throws this round. */
  error?: string;
}

/**
 * ScriptedPoller — a PollFn playing scripted rounds; records every cursor it
 * was asked for so resume behavior is assertable.
 */
export class ScriptedPoller {
  readonly pollRequests: Array<{ cursor: string | null; at: number }> = [];
  private rounds: ScriptedPollRound[];
  private roundIdx = 0;

  constructor(
    rounds: readonly ScriptedPollRound[] = [],
    private readonly now: () => number = Date.now,
  ) {
    this.rounds = [...rounds];
  }

  /** Append more scripted rounds (mid-test). */
  enqueue(round: ScriptedPollRound): void {
    this.rounds.push(round);
  }

  /** The PollFn port implementation. */
  readonly poll: PollFn = async (cursor, signal): Promise<PollBatch> => {
    if (signal?.aborted) throw new Error('aborted');
    this.pollRequests.push({ cursor, at: this.now() });
    const round = this.rounds[this.roundIdx];
    if (round === undefined) {
      return { events: [], cursor: null };
    }
    this.roundIdx++;
    if (round.error) throw new Error(round.error);
    if (round.takeMs && round.takeMs > 0) {
      await new Promise((r) => setTimeout(r, round.takeMs));
    }
    return { events: round.events, cursor: round.cursor };
  };
}

/* ------------------------------------------------------------------ */
/* Scripted webhook sender                                            */
/* ------------------------------------------------------------------ */

/** A signed webhook delivery (what a platform would POST). */
export interface SignedDelivery {
  body: string;
  signature: string;
  timestamp: string;
  headers: Record<string, string>;
}

/** Sign a webhook body exactly like platforms do (hex HMAC-SHA256). */
export function signDelivery(secret: string, body: string, timestampMs: number): SignedDelivery {
  const timestamp = String(timestampMs);
  return {
    body,
    signature: webhookSignature(secret, body, timestamp),
    timestamp,
    headers: {
      'content-type': 'application/json',
      'x-signature': webhookSignature(secret, body, timestamp),
      'x-signature-timestamp': timestamp,
    },
  };
}

/** Tamper with a delivery (for negative signature tests). */
export function tamperDelivery(delivery: SignedDelivery): SignedDelivery {
  return { ...delivery, body: `${delivery.body} ` };
}

/* ------------------------------------------------------------------ */
/* Deterministic helpers                                              */
/* ------------------------------------------------------------------ */

/** Deterministic message payload factory (CommonPlatformMessage shape). */
export function scriptedCommonMessage(input: {
  id?: string;
  text?: string;
  channelId?: string;
  authorId?: string;
  at?: number;
}): Record<string, unknown> {
  return {
    id: input.id ?? `msg-${randomHex(4)}`,
    channel_id: input.channelId ?? 'C1',
    channel_type: 'channel',
    author_id: input.authorId ?? 'U1',
    author_username: 'tester',
    text: input.text ?? 'hello world',
    created_at: input.at ?? 1_700_000_000_000,
  };
}

/** Deterministic fingerprint of a batch of sends (snapshot assertions). */
export function fingerprintSends(sends: readonly RecordedSend[]): string {
  return sha256(sends.map((s) => s.data).join('\u0001'));
}

/** Convenience mention factory for scripted payloads. */
export function scriptedMention(platformUserId: string, username: string): NormalizedMention {
  return { platformUserId, username, displayName: null, broadcast: false, channelId: null };
}
