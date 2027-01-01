/**
 * Salesforce event subscriptions (enterprise): Platform Events and Change
 * Data Capture via long-poll on the core LongPollTransport — each poll hits
 * /event/{channel} with the last ReplayId; the transport tracks the cursor so
 * restarts resume exactly where the stream stopped (cursor resume).
 */
import { LongPollTransport, type PollBatch, type PollFn } from '../../core/connection/transports.js';
import type { SalesforceApi } from './api.js';
import type { EventMessage } from './schemas.js';

/** Options for the event subscriber. */
export interface EventSubscriptionOptions {
  api: SalesforceApi;
  /** Platform-event channel name (MyEvent__e) or CDC object (AccountChangeEvent). */
  channel: string;
  /** Resume cursor (ReplayId) from the last persisted state. */
  initialReplayId?: string | null;
  clock: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
  /** Dispatch a parsed event message. */
  onMessage: (message: EventMessage) => void;
  onLifecycle?: (event: { kind: 'started' | 'stopped' | 'error'; at: number; detail?: string }) => void;
  idleDelayMs?: number;
}

/**
 * PlatformEventSubscriber — one channel's long-poll loop. The PollFn
 * encodes the ReplayId resume semantics: the transport hands the last
 * cursor back to the next poll, and the poll parses messages + advances it.
 */
export class PlatformEventSubscriber {
  private readonly transport: LongPollTransport;
  private messagesSeen = 0;
  private lastError: string | null = null;

  constructor(opts: EventSubscriptionOptions) {
    const poll: PollFn = async (cursor, signal) => {
      const batch = await opts.api.fetchEvents(opts.channel, cursor, signal);
      this.messagesSeen += batch.messages.length;
      const events = batch.messages.map((m) => JSON.stringify(m));
      return { events, cursor: batch.replayId } satisfies PollBatch;
    };
    this.transport = new LongPollTransport({
      platform: 'salesforce',
      poll,
      clock: opts.clock,
      onFrame: (frame) => {
        const message = JSON.parse(frame.data) as EventMessage;
        opts.onMessage(message);
      },
      onLifecycle: (event) => {
        if (event.kind === 'error') this.lastError = event.detail ?? 'unknown';
        opts.onLifecycle?.(event);
      },
      idleDelayMs: opts.idleDelayMs ?? 2_000,
      initialCursor: opts.initialReplayId ?? null,
    });
  }

  /** Start polling (returns when stopped). */
  async start(signal?: AbortSignal): Promise<void> {
    await this.transport.start(signal);
  }

  /** Stop polling. */
  stop(): void {
    this.transport.stop();
  }

  /** Resume cursor (ReplayId) — persist this across restarts. */
  get resumeCursor(): string | null {
    return this.transport.resumeCursor;
  }

  /** Messages consumed by this subscriber. */
  get consumed(): number {
    return this.messagesSeen;
  }

  /** Last poll error (health). */
  error(): string | null {
    return this.lastError;
  }
}

/** Change Data Capture channel for an sobject (Account → AccountChangeEvent). */
export function cdcChannelFor(object: string): string {
  return object.endsWith('ChangeEvent') ? object : `${object}ChangeEvent`;
}

/** Map a CDC message into a ConnectorEvent record-changed payload input. */
export function cdcChangeOf(message: EventMessage): { changeType: 'created' | 'updated' | 'deleted'; recordId: string | null; payload: Record<string, unknown> } {
  // CDC payloads carry the change kind in ChangeEventHeader.changeType
  // (CREATE/UPDATE/DELETE); platform events carry it as event.type.
  const header = message.payload['ChangeEventHeader'];
  const headerType =
    header !== null && typeof header === 'object' && typeof (header as Record<string, unknown>)['changeType'] === 'string'
      ? ((header as Record<string, unknown>)['changeType'] as string).toUpperCase()
      : '';
  const type = headerType.length > 0 ? headerType : (message.event.type ?? '').toUpperCase();
  const changeType =
    type === 'CREATE' || type.endsWith('CREATE') || type === 'CREATED' || type === 'created'
      ? 'created'
      : type === 'DELETE' || type.endsWith('DELETE') || type === 'DELETED' || type === 'deleted'
        ? 'deleted'
        : 'updated';
  const recordId = typeof message.payload['Id'] === 'string' ? (message.payload['Id'] as string) : typeof message.payload['ChangeEventHeader'] === 'object' && message.payload['ChangeEventHeader'] !== null
    ? ((message.payload['ChangeEventHeader'] as Record<string, unknown>)['recordIds'] as string[] | undefined)?.[0] ?? null
    : null;
  return { changeType, recordId, payload: message.payload };
}
