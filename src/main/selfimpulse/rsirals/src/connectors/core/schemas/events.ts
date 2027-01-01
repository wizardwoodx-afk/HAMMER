/**
 * Zod schemas for `ConnectorEvent` — every event a connector surface emits,
 * either to its own subscription handlers or onto the core EventBus. The
 * union covers messages, edits/deletes, typing, presence, reactions, record
 * changes, connection lifecycle, auth refreshes and rate-limit hits, so the
 * safety bridge can audit the full connector action vocabulary.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../errors/index.js';
import { NormalizedMessageSchema, PresenceStatusSchema } from './message.js';
import { NormalizedRecordSchema, RecordChangeSchema } from './record.js';

/** Connection lifecycle states (mirrors connection/state-machine). */
export const ConnectionStateSchema = z.enum(['disconnected', 'connecting', 'connected', 'degraded', 'backoff']);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

/** Inbound/outbound message lifecycle events. */
export const MessageEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message.received'),
    message: NormalizedMessageSchema,
    receivedAt: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('message.sent'),
    message: NormalizedMessageSchema,
    sentAt: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('message.edited'),
    /** Message id after the edit. */
    messageId: z.string().min(1),
    platform: z.string().min(1),
    channelId: z.string().min(1),
    newText: z.string(),
    editedAt: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('message.deleted'),
    messageId: z.string().min(1),
    platform: z.string().min(1),
    channelId: z.string().min(1),
    threadId: z.string().nullable().default(null),
    deletedAt: z.number().int().nonnegative(),
  }),
]);
export type MessageEvent = z.infer<typeof MessageEventSchema>;

/** Typing indicator event. */
export const TypingEventSchema = z.object({
  type: z.literal('typing'),
  platform: z.string().min(1),
  channelId: z.string().min(1),
  userId: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  /** Hint duration the platform reports (ms), nullable. */
  durationMs: z.number().int().positive().nullable().default(null),
});
export type TypingEvent = z.infer<typeof TypingEventSchema>;

/** Presence change event. */
export const PresenceEventSchema = z.object({
  type: z.literal('presence'),
  platform: z.string().min(1),
  userId: z.string().min(1),
  status: PresenceStatusSchema,
  changedAt: z.number().int().nonnegative(),
});
export type PresenceEvent = z.infer<typeof PresenceEventSchema>;

/** Reaction add/remove events. */
export const ReactionEventSchema = z.object({
  type: z.literal('reaction.changed'),
  platform: z.string().min(1),
  channelId: z.string().min(1),
  messageId: z.string().min(1),
  emoji: z.string().min(1),
  userId: z.string().min(1),
  added: z.boolean(),
  at: z.number().int().nonnegative(),
});
export type ReactionEvent = z.infer<typeof ReactionEventSchema>;

/** Data-platform record change event. */
export const RecordEventSchema = z.object({
  type: z.literal('record.changed'),
  record: NormalizedRecordSchema,
  change: RecordChangeSchema,
  at: z.number().int().nonnegative(),
});
export type RecordEvent = z.infer<typeof RecordEventSchema>;

/** Connection state transition event. */
export const ConnectionEventSchema = z.object({
  type: z.literal('connection.state'),
  platform: z.string().min(1),
  from: ConnectionStateSchema,
  to: ConnectionStateSchema,
  /** Transition reason (error message, 'user-request', 'resume'...). */
  reason: z.string().nullable().default(null),
  at: z.number().int().nonnegative(),
});
export type ConnectionEvent = z.infer<typeof ConnectionEventSchema>;

/** Auth lifecycle event (no token material, ever). */
export const AuthEventSchema = z.object({
  type: z.literal('auth.refreshed'),
  platform: z.string().min(1),
  providerId: z.string().min(1),
  outcome: z.enum(['success', 'failure']),
  at: z.number().int().nonnegative(),
});
export type AuthEvent = z.infer<typeof AuthEventSchema>;

/** Rate-limit hit event (for audit + adaptive backoff). */
export const RateLimitEventSchema = z.object({
  type: z.literal('ratelimit.hit'),
  platform: z.string().min(1),
  bucket: z.string().nullable().default(null),
  global: z.boolean().default(false),
  retryAfterMs: z.number().int().nonnegative().nullable().default(null),
  at: z.number().int().nonnegative(),
});
export type RateLimitEvent = z.infer<typeof RateLimitEventSchema>;

/** The full connector event union. */
export const ConnectorEventSchema = z.discriminatedUnion('type', [
  ...MessageEventSchema.options,
  TypingEventSchema,
  PresenceEventSchema,
  ReactionEventSchema,
  RecordEventSchema,
  ConnectionEventSchema,
  AuthEventSchema,
  RateLimitEventSchema,
]);
export type ConnectorEvent = z.infer<typeof ConnectorEventSchema>;

/**
 * EventBus topics published by connectors. These topics are deliberately NOT
 * in the core topic catalog (validation is opt-in per publish) so the
 * connectors module stays import-standalone; payloads are validated locally
 * with ConnectorEventSchema before publish.
 */
export const CONNECTOR_TOPICS = {
  messageReceived: 'connector.message.received',
  messageSent: 'connector.message.sent',
  messageEdited: 'connector.message.edited',
  messageDeleted: 'connector.message.deleted',
  typing: 'connector.typing',
  presence: 'connector.presence',
  reaction: 'connector.reaction.changed',
  recordChanged: 'connector.record.changed',
  connectionState: 'connector.connection.state',
  authRefreshed: 'connector.auth.refreshed',
  rateLimitHit: 'connector.ratelimit.hit',
} as const;

/** Map a ConnectorEvent to its canonical EventBus topic. */
export function topicForEvent(event: ConnectorEvent): string {
  switch (event.type) {
    case 'message.received':
      return CONNECTOR_TOPICS.messageReceived;
    case 'message.sent':
      return CONNECTOR_TOPICS.messageSent;
    case 'message.edited':
      return CONNECTOR_TOPICS.messageEdited;
    case 'message.deleted':
      return CONNECTOR_TOPICS.messageDeleted;
    case 'typing':
      return CONNECTOR_TOPICS.typing;
    case 'presence':
      return CONNECTOR_TOPICS.presence;
    case 'reaction.changed':
      return CONNECTOR_TOPICS.reaction;
    case 'record.changed':
      return CONNECTOR_TOPICS.recordChanged;
    case 'connection.state':
      return CONNECTOR_TOPICS.connectionState;
    case 'auth.refreshed':
      return CONNECTOR_TOPICS.authRefreshed;
    case 'ratelimit.hit':
      return CONNECTOR_TOPICS.rateLimitHit;
  }
}

/** Event type discriminator for narrow filtering. */
export type ConnectorEventType = ConnectorEvent['type'];

/** Parse + validate a ConnectorEvent (throws typed error on failure). */
export function parseConnectorEvent(input: unknown): ConnectorEvent {
  const result = ConnectorEventSchema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod('connector-event', result.error);
  }
  return result.data;
}
