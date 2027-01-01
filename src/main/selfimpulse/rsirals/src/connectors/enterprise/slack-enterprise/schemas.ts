/**
 * Slack enterprise schemas (org-grade connector): Zod validation for Events
 * API payloads (HTTP push with signature verification), Enterprise Grid admin
 * APIs (org workspaces, users, conversations) and the audit logs API — plus
 * the connector config. Fail-closed mapping per connectors conventions.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseSlackEnterprisePayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`slack-enterprise ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** Slack enterprise connector config (org-level app). */
export const SlackEnterpriseConfigSchema = z.object({
  /** Signing secret for Events API signature verification. */
  signingSecret: z.string().min(1),
  /** Verification token (legacy secondary check, optional). */
  verificationToken: z.string().nullable().default(null),
  /** Web API base. */
  apiBase: z.string().default('https://slack.com/api'),
  /** Audit logs API base. */
  auditBase: z.string().default('https://api.slack.com/audit/v1'),
  /** Grid org id (T-…). */
  orgId: z.string().min(1),
  /** DLP: quarantine (drop + audit) inbound events whose content is flagged. */
  dlpQuarantine: z.boolean().default(true),
  /** Dedupe window for retried Events API deliveries (Slack retries ≤3). */
  retryDedupeMs: z.number().int().positive().default(300_000),
  /** Message length before chunking (Slack limit 4000). */
  maxMessageLength: z.number().int().positive().default(4000),
});
export type SlackEnterpriseConfig = z.infer<typeof SlackEnterpriseConfigSchema>;

/* ------------------------------------------------------------------ */
/* Events API payloads                                                 */
/* ------------------------------------------------------------------ */

/** URL verification (handshake) payload. */
export const SlackUrlVerificationSchema = z.object({ type: z.literal('url_verification'), challenge: z.string().min(1) });

/** message event (subset the enterprise surface consumes). */
export const SlackEnterpriseMessageEventSchema = z.object({
  type: z.literal('message'),
  channel: z.string().min(1),
  channel_type: z.enum(['channel', 'group', 'im', 'mpim']).nullable().default(null),
  user: z.string().nullable().default(null),
  bot_id: z.string().nullable().default(null),
  text: z.string().default(''),
  ts: z.string().min(1),
  thread_ts: z.string().nullable().default(null),
  subtype: z.string().nullable().default(null),
  files: z
    .array(z.object({ id: z.string(), name: z.string().default(''), mimetype: z.string().default('application/octet-stream'), size: z.number().int().default(0), url_private: z.string().nullable().default(null) }))
    .default([]),
  edited: z.number().int().nullable().default(null),
});

/** app_mention event. */
export const SlackEnterpriseAppMentionSchema = z.object({
  type: z.literal('app_mention'),
  channel: z.string().min(1),
  user: z.string().min(1),
  text: z.string().default(''),
  ts: z.string().min(1),
  thread_ts: z.string().nullable().default(null),
});

/** Events API callback envelope. */
export const SlackEnterpriseEventCallbackSchema = z.object({
  token: z.string().optional(),
  team_id: z.string().nullable().default(null),
  enterprise_id: z.string().nullable().default(null),
  api_app_id: z.string().nullable().default(null),
  event: z.discriminatedUnion('type', [SlackEnterpriseMessageEventSchema, SlackEnterpriseAppMentionSchema]),
  event_id: z.string().min(1),
  event_time: z.number().int().nonnegative(),
  /** Retry metadata (1st delivery = absent). */
  retry_num: z.number().int().nullable().default(null),
  retry_context: z.string().nullable().default(null),
});
export type SlackEnterpriseEventCallback = z.infer<typeof SlackEnterpriseEventCallbackSchema>;

/* ------------------------------------------------------------------ */
/* Admin APIs (Enterprise Grid)                                        */
/* ------------------------------------------------------------------ */

/** auth.test payload (org identity). */
export const SlackAuthTestResponseSchema = z.object({
  ok: z.literal(true),
  user_id: z.string().min(1),
  team: z.string().min(1),
  team_id: z.string().min(1),
  enterprise_id: z.string().nullable().default(null),
  bot_id: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
});

/** admin.teams.list workspace entry (Grid workspaces). */
export const SlackAdminTeamSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  email_domain: z.string().nullable().default(null),
  is_verified: z.boolean().nullable().default(null),
});
export type SlackAdminTeam = z.infer<typeof SlackAdminTeamSchema>;

/** admin.teams.list response. */
export const SlackAdminTeamsListResponseSchema = z.object({
  ok: z.literal(true),
  teams: z.array(SlackAdminTeamSchema).default([]),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});

/** admin.users.list user entry. */
export const SlackAdminUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  real_name: z.string().nullable().default(null),
  is_admin: z.boolean().default(false),
  is_owner: z.boolean().default(false),
  deleted: z.boolean().default(false),
  team_id: z.string().nullable().default(null),
});
export type SlackAdminUser = z.infer<typeof SlackAdminUserSchema>;

/** admin.users.list response. */
export const SlackAdminUsersListResponseSchema = z.object({
  ok: z.literal(true),
  users: z.array(SlackAdminUserSchema).default([]),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});

/** conversations entry (shared). */
export const SlackConversationSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  is_private: z.boolean().default(false),
  is_im: z.boolean().default(false),
  num_members: z.number().int().nullable().default(null),
  topic: z.object({ value: z.string().default('') }).nullable().default(null),
  shared_team_ids: z.array(z.string()).default([]),
});
export type SlackConversation = z.infer<typeof SlackConversationSchema>;

/** conversations.list response. */
export const SlackConversationsListResponseSchema = z.object({
  ok: z.literal(true),
  channels: z.array(SlackConversationSchema).default([]),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});

/** chat.postMessage response. */
export const SlackChatPostResponseSchema = z.object({
  ok: z.literal(true),
  channel: z.string().min(1),
  ts: z.string().min(1),
  message: z
    .object({
      ts: z.string().min(1),
      text: z.string().default(''),
      thread_ts: z.string().nullable().default(null),
      reply_count: z.number().int().nullable().default(null),
    })
    .nullable()
    .default(null),
});

/* ------------------------------------------------------------------ */
/* Audit logs API                                                      */
/* ------------------------------------------------------------------ */

/** One audit log entry. */
export const SlackAuditLogEntrySchema = z.object({
  id: z.string().min(1),
  date_create: z.number().int().nonnegative(),
  action: z.string().min(1),
  actor: z
    .object({ type: z.string().default('user'), id: z.string().nullable().default(null), name: z.string().nullable().default(null) })
    .nullable()
    .default(null),
  entity: z
    .object({ type: z.string().default('workspace'), id: z.string().nullable().default(null), name: z.string().nullable().default(null) })
    .nullable()
    .default(null),
  context: z.object({ session_id: z.string().nullable().default(null), ip: z.string().nullable().default(null), ua: z.string().nullable().default(null) }).nullable().default(null),
  details: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type SlackAuditLogEntry = z.infer<typeof SlackAuditLogEntrySchema>;

/** Audit logs response. */
export const SlackAuditLogsResponseSchema = z.object({
  ok: z.literal(true).default(true),
  logs: z.array(SlackAuditLogEntrySchema).default([]),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});
