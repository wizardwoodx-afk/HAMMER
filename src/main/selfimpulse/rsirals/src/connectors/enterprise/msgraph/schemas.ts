/**
 * Microsoft Graph payload schemas (enterprise msgraph connector): Zod
 * validation for every Graph v1.0 response the connector consumes — Teams
 * chatMessage/channel/chat/team, Outlook mail messages + folders, calendar
 * events, drive items, change-notification payloads, $batch envelopes and
 * the connector config itself. Fail-closed: malformed payloads throw
 * ConnectorValidationError before mapping (message-mapping contract).
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper shared by every mapper below. */
export function parseGraphPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`msgraph ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Connector configuration                                             */
/* ------------------------------------------------------------------ */

/** MsGraph connector config (Entra app registration details). */
export const MsGraphConfigSchema = z.object({
  /** Entra ID tenant id (guid or domain). */
  entraTenantId: z.string().min(1),
  /** App (client) id of the app registration. */
  clientId: z.string().min(1),
  /** App secret (client credentials + OBO exchange both need it). */
  clientSecret: z.string().min(1),
  /** Graph v1.0 base. */
  apiBase: z.string().default('https://graph.microsoft.com/v1.0'),
  /** Entra token endpoint base. */
  authBase: z.string().default('https://login.microsoftonline.com'),
  /** Graph scope for client-credentials (default .default). */
  graphScope: z.string().default('https://graph.microsoft.com/.default'),
  /** Public https URL Graph POSTs change notifications to. */
  notificationUrl: z.string().nullable().default(null),
  /** Webhook validation + per-tenant clientState secret. */
  webhookSecret: z.string().default('rsirals-msgraph-webhook-secret'),
  /** Subscription lifetime (Graph caps channel messages at 4230 min). */
  subscriptionTtlMinutes: z.number().int().min(10).max(4230).default(4230),
  /** Resubscribe when < this many minutes remain. */
  renewThresholdMinutes: z.number().int().min(1).default(120),
  /** Max $batch chunk size (Graph limit is 20). */
  batchSize: z.number().int().min(1).max(20).default(20),
  /** Teams message length before chunking. */
  maxMessageLength: z.number().int().positive().default(4096),
  /** Directory object cache TTL. */
  cacheTtlMs: z.number().int().positive().default(300_000),
  /** Delegated (OBO) scopes used when no per-user scopes are provided. */
  delegatedScopes: z.array(z.string()).default(['https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/Mail.Read']),
});
export type MsGraphConfig = z.infer<typeof MsGraphConfigSchema>;

/* ------------------------------------------------------------------ */
/* Teams                                                               */
/* ------------------------------------------------------------------ */

/** Identity reference in Graph payloads (from/to/lastEditedBy). */
export const GraphIdentitySchema = z
  .object({
    id: z.string().nullable().default(null),
    displayName: z.string().nullable().default(null),
    userIdentityType: z.string().nullable().default(null),
  })
  .nullable()
  .default(null);

/** chatMessage resource (Teams channel + chat messages). */
export const GraphChatMessageSchema = z.object({
  id: z.string().min(1),
  /** Populated for channel messages. */
  channelIdentity: z
    .object({ teamId: z.string().min(1), channelId: z.string().min(1) })
    .nullable()
    .default(null),
  /** Populated for chat messages. */
  chatId: z.string().nullable().default(null),
  createdDateTime: z.string().min(1),
  lastModifiedDateTime: z.string().nullable().default(null),
  deletedDateTime: z.string().nullable().default(null),
  from: z
    .object({ user: GraphIdentitySchema, application: GraphIdentitySchema, device: GraphIdentitySchema })
    .nullable()
    .default(null),
  body: z.object({ contentType: z.enum(['text', 'html']).default('text'), content: z.string().default('') }),
  /** Teams @mentions inside the body. */
  mentions: z
    .array(z.object({ id: z.number().int(), mentionText: z.string(), mentioned: z.object({ user: GraphIdentitySchema }) }))
    .default([]),
  importance: z.enum(['normal', 'high', 'urgent']).default('normal'),
  messageType: z.string().default('message'),
  replyToId: z.string().nullable().default(null),
  subject: z.string().nullable().default(null),
  summary: z.string().nullable().default(null),
  attachments: z
    .array(z.object({ id: z.string().nullable().default(null), contentType: z.string().default(''), contentUrl: z.string().nullable().default(null), name: z.string().nullable().default(null) }))
    .default([]),
});
export type GraphChatMessage = z.infer<typeof GraphChatMessageSchema>;

/** Channel resource. */
export const GraphChannelSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().default(''),
  description: z.string().nullable().default(null),
  membershipType: z.enum(['standard', 'private', 'shared']).default('standard'),
  createdDateTime: z.string().nullable().default(null),
});
export type GraphChannel = z.infer<typeof GraphChannelSchema>;

/** Chat resource (1:1 / group chats). */
export const GraphChatSchema = z.object({
  id: z.string().min(1),
  topic: z.string().nullable().default(null),
  chatType: z.enum(['oneOnOne', 'group', 'meeting']).default('oneOnOne'),
  lastUpdatedDateTime: z.string().nullable().default(null),
});
export type GraphChat = z.infer<typeof GraphChatSchema>;

/** Team resource. */
export const GraphTeamSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().default(''),
  description: z.string().nullable().default(null),
  isArchived: z.boolean().nullable().default(null),
  createdDateTime: z.string().nullable().default(null),
});
export type GraphTeam = z.infer<typeof GraphTeamSchema>;

/* ------------------------------------------------------------------ */
/* Outlook Mail                                                        */
/* ------------------------------------------------------------------ */

/** Recipient shape (recipient.emailAddress). */
export const GraphRecipientSchema = z.object({
  emailAddress: z.object({ name: z.string().nullable().default(null), address: z.string() }).nullable().default(null),
});

/** Outlook mail message resource. */
export const GraphMailMessageSchema = z.object({
  id: z.string().min(1),
  subject: z.string().nullable().default(null),
  body: z.object({ contentType: z.enum(['text', 'html']).default('text'), content: z.string().default('') }).nullable().default(null),
  bodyPreview: z.string().default(''),
  from: GraphRecipientSchema.nullable().default(null),
  sender: GraphRecipientSchema.nullable().default(null),
  toRecipients: z.array(GraphRecipientSchema).default([]),
  ccRecipients: z.array(GraphRecipientSchema).default([]),
  receivedDateTime: z.string().min(1),
  sentDateTime: z.string().nullable().default(null),
  hasAttachments: z.boolean().default(false),
  internetMessageId: z.string().nullable().default(null),
  isRead: z.boolean().default(false),
  parentFolderId: z.string().nullable().default(null),
  webLink: z.string().nullable().default(null),
});
export type GraphMailMessage = z.infer<typeof GraphMailMessageSchema>;

/** Mail folder resource. */
export const GraphMailFolderSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().default(''),
  parentFolderId: z.string().nullable().default(null),
  childFolderCount: z.number().int().default(0),
  totalItemCount: z.number().int().default(0),
  unreadItemCount: z.number().int().default(0),
});
export type GraphMailFolder = z.infer<typeof GraphMailFolderSchema>;

/** MIME content payload ($value endpoint). */
export const GraphMimeContentSchema = z.object({ value: z.string().min(1) });
export type GraphMimeContent = z.infer<typeof GraphMimeContentSchema>;

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

/** Event attendee. */
export const GraphAttendeeSchema = z.object({
  emailAddress: z.object({ name: z.string().nullable().default(null), address: z.string() }),
  status: z.object({ response: z.string().default('none'), time: z.string().nullable().default(null) }).default({ response: 'none', time: null }),
  type: z.string().default('required'),
});

/** Calendar event resource. */
export const GraphEventSchema = z.object({
  id: z.string().min(1),
  subject: z.string().nullable().default(null),
  body: z.object({ contentType: z.enum(['text', 'html']).default('text'), content: z.string().default('') }).nullable().default(null),
  bodyPreview: z.string().default(''),
  start: z.object({ dateTime: z.string().nullable().default(null), timeZone: z.string().nullable().default(null) }),
  end: z.object({ dateTime: z.string().nullable().default(null), timeZone: z.string().nullable().default(null) }),
  location: z.object({ displayName: z.string().nullable().default(null) }).nullable().default(null),
  attendees: z.array(GraphAttendeeSchema).default([]),
  organizer: GraphRecipientSchema.nullable().default(null),
  createdDateTime: z.string().nullable().default(null),
  lastModifiedDateTime: z.string().nullable().default(null),
  cancelled: z.boolean().default(false),
  onlineMeeting: z.object({ joinUrl: z.string().nullable().default(null) }).nullable().default(null),
  webLink: z.string().nullable().default(null),
  recurrence: z.unknown().nullable().default(null),
});
export type GraphEvent = z.infer<typeof GraphEventSchema>;

/** getSchedule response item. */
export const GraphScheduleItemSchema = z.object({
  scheduleId: z.string().default(''),
  availabilityView: z.string().nullable().default(null),
  workingHours: z.unknown().nullable().default(null),
});
export type GraphScheduleItem = z.infer<typeof GraphScheduleItemSchema>;

/* ------------------------------------------------------------------ */
/* OneDrive / SharePoint                                               */
/* ------------------------------------------------------------------ */

/** Drive item resource (file/folder facets). */
export const GraphDriveItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  size: z.number().int().nonnegative().default(0),
  createdDateTime: z.string().nullable().default(null),
  lastModifiedDateTime: z.string().nullable().default(null),
  webUrl: z.string().nullable().default(null),
  parentReference: z.object({ id: z.string().nullable().default(null), driveId: z.string().nullable().default(null), path: z.string().nullable().default(null) }).nullable().default(null),
  file: z.object({ mimeType: z.string().default('application/octet-stream') }).nullable().default(null),
  folder: z.object({ childCount: z.number().int().default(0) }).nullable().default(null),
  '@microsoft.graph.downloadUrl': z.string().nullable().default(null),
});
export type GraphDriveItem = z.infer<typeof GraphDriveItemSchema>;

/** Upload session payload. */
export const GraphUploadSessionSchema = z.object({
  uploadUrl: z.string().min(1),
  expirationDateTime: z.string().nullable().default(null),
  nextExpectedRanges: z.array(z.string()).default([]),
});
export type GraphUploadSession = z.infer<typeof GraphUploadSessionSchema>;

/* ------------------------------------------------------------------ */
/* Change notifications (webhooks) + $batch                             */
/* ------------------------------------------------------------------ */

/** One notification inside a Graph webhook POST body. */
export const GraphNotificationItemSchema = z.object({
  changeType: z.enum(['created', 'updated', 'deleted', 'missed']),
  clientState: z.string().default(''),
  resource: z.string().min(1),
  resourceData: z.object({
    id: z.string().nullable().default(null),
    '@odata.type': z.string().nullable().default(null),
    '@odata.id': z.string().nullable().default(null),
  }),
  subscriptionId: z.string().min(1),
  tenantId: z.string().nullable().default(null),
  sequenceNumber: z.number().int().nullable().default(null),
});
export type GraphNotificationItem = z.infer<typeof GraphNotificationItemSchema>;

/** Full webhook body ({ value: [...] }). */
export const GraphNotificationBatchSchema = z.object({ value: z.array(GraphNotificationItemSchema).min(1) });

/** Graph subscription resource. */
export const GraphSubscriptionSchema = z.object({
  id: z.string().min(1),
  resource: z.string().min(1),
  changeType: z.string().min(1),
  notificationUrl: z.string().min(1),
  expirationDateTime: z.string().min(1),
  clientState: z.string().nullable().default(null),
  applicationId: z.string().nullable().default(null),
  creatorId: z.string().nullable().default(null),
});
export type GraphSubscription = z.infer<typeof GraphSubscriptionSchema>;

/** One $batch sub-request. */
export interface GraphBatchRequestItem {
  id: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path + query relative to the Graph base (e.g. '/me'). */
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** One $batch sub-response. */
export const GraphBatchResponseItemSchema = z.object({
  id: z.string(),
  status: z.number().int(),
  headers: z.record(z.string(), z.string()).nullable().default(null),
  body: z.unknown().nullable().default(null),
});
export type GraphBatchResponseItem = z.infer<typeof GraphBatchResponseItemSchema>;

/** The $batch envelope response ({ responses: [...] }). */
export const GraphBatchResponseSchema = z.object({ responses: z.array(GraphBatchResponseItemSchema) });
export type GraphBatchResponse = z.infer<typeof GraphBatchResponseSchema>;

/** Delta page (value + @odata.nextLink / @odata.deltaLink). */
export const GraphDeltaPageSchema = z.object({
  value: z.array(z.record(z.string(), z.unknown())),
  '@odata.nextLink': z.string().nullable().default(null),
  '@odata.deltaLink': z.string().nullable().default(null),
});
export type GraphDeltaPage = z.infer<typeof GraphDeltaPageSchema>;

/** Generic { value: [...] } collection page. */
export const GraphCollectionPageSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ value: z.array(item), '@odata.nextLink': z.string().nullable().default(null), '@odata.count': z.number().int().nullable().default(null) });
