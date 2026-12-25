/**
 * Matrix CS API payload schemas (personal connector): Zod validation for the
 * client-server API shapes the connector consumes — /login, /sync (rooms +
 * timeline + ephemeral), m.room.message (with m.replace edits and
 * m.annotation reactions), m.room.redaction, m.typing, m.receipt, room state
 * (m.room.name, m.room.member, m.room.encryption). Field names mirror
 * spec.matrix.org/v1.10 client-server API.
 */
import { z } from 'zod';

/** /login response (m.login.password or token reuse). */
export const MatrixLoginResponseSchema = z.object({
  user_id: z.string().min(1),
  access_token: z.string().min(1),
  device_id: z.string().min(1),
  home_server: z.string().nullable().default(null),
  expires_in_ms: z.number().int().positive().nullable().default(null),
});

/** One room timeline event (m.room.message and friends). */
export const MatrixRoomEventSchema = z.object({
  event_id: z.string().min(1),
  type: z.string().min(1),
  sender: z.string().min(1),
  origin_server_ts: z.number().int().nonnegative(),
  /** State events carry a state_key. */
  state_key: z.string().nullable().default(null),
  content: z.record(z.string(), z.unknown()),
  /** Redactions point at their target. */
  redacts: z.string().nullable().default(null),
});

/** A room's timeline section inside /sync. */
export const MatrixTimelineSchema = z.object({
  events: z.array(MatrixRoomEventSchema).default([]),
  limited: z.boolean().default(false),
  prev_batch: z.string().nullable().default(null),
});

/** Ephemeral section (m.typing / m.receipt). */
export const MatrixEphemeralSchema = z.array(
  z.object({
    type: z.string().min(1),
    content: z.record(z.string(), z.unknown()),
  }),
);

/** One room inside /sync's rooms.join. */
export const MatrixSyncRoomSchema = z.object({
  timeline: MatrixTimelineSchema,
  state: z
    .object({
      events: z.array(MatrixRoomEventSchema).default([]),
    })
    .nullable()
    .default(null),
  ephemeral: MatrixEphemeralSchema.default([]),
  account_data: z
    .object({ events: z.array(MatrixRoomEventSchema).default([]) })
    .nullable()
    .default(null),
  summary: z
    .object({
      'm.heroes': z.array(z.string()).default([]),
      'm.joined_member_count': z.number().int().nonnegative().nullable().default(null),
      'm.invited_member_count': z.number().int().nonnegative().nullable().default(null),
    })
    .nullable()
    .default(null),
});

/** /sync response. */
export const MatrixSyncResponseSchema = z.object({
  next_batch: z.string().min(1),
  rooms: z
    .object({
      join: z.record(z.string(), MatrixSyncRoomSchema).default({}),
      invite: z.record(z.string(), z.unknown()).default({}),
      leave: z.record(z.string(), z.unknown()).default({}),
    })
    .default({ join: {}, invite: {}, leave: {} }),
  account_data: z
    .object({ events: z.array(MatrixRoomEventSchema).default([]) })
    .nullable()
    .default(null),
  presence: z
    .object({
      events: z
        .array(z.object({ sender: z.string(), content: z.record(z.string(), z.unknown()) }))
        .default([]),
    })
    .nullable()
    .default(null),
});

/** /send response (event id of the sent event). */
export const MatrixSendResponseSchema = z.object({ event_id: z.string().min(1) });

/** /joined_rooms response. */
export const MatrixJoinedRoomsResponseSchema = z.object({
  joined_rooms: z.array(z.string().min(1)),
});

/** Content of an m.room.message. */
export interface MatrixMessageContent {
  msgtype: string;
  body: string;
  format?: string;
  formatted_body?: string;
}

export type MatrixRoomEvent = z.infer<typeof MatrixRoomEventSchema>;
export type MatrixSyncRoom = z.infer<typeof MatrixSyncRoomSchema>;
export type MatrixSyncResponse = z.infer<typeof MatrixSyncResponseSchema>;
export type MatrixLoginResponse = z.infer<typeof MatrixLoginResponseSchema>;

/** Connector configuration. */
export const MatrixConnectorConfigSchema = z.object({
  /** Homeserver base URL (e.g. https://matrix.example.org). */
  homeserverUrl: z.string().min(1),
  /** Reuse the ctx AuthProvider token; fallback static access token. */
  accessToken: z.string().nullable().default(null),
  /** /sync long-poll timeout (seconds, default 30). */
  syncTimeoutS: z.number().int().positive().max(120).default(30),
  /** Idle delay between empty syncs. */
  idleDelayMs: z.number().int().positive().default(1000),
  /** Message length cap before chunking (server caps ~32k). */
  maxMessageLength: z.number().int().positive().default(32_768),
  /** Reject encrypted rooms with a clear error (no E2EE support). */
  e2eePolicy: z.enum(['reject', 'ignore']).default('reject'),
});

export type MatrixConnectorConfig = z.infer<typeof MatrixConnectorConfigSchema>;
