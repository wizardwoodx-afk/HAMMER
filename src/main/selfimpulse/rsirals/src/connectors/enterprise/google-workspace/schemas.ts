/**
 * Google Workspace payload schemas (enterprise connector): Zod validation for
 * Gmail / Drive (shared drives) / Calendar / Chat / Directory payloads plus
 * the connector config. Fail-closed mapping (connectors conventions).
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper shared by every mapper. */
export function parseGooglePayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`google-workspace ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Connector configuration                                             */
/* ------------------------------------------------------------------ */

/** Google Workspace connector config (service account + DWD). */
export const GoogleWorkspaceConfigSchema = z.object({
  /** Service account email (iss claim). */
  serviceAccountEmail: z.string().email(),
  /** DWD subject: the admin-authorized user to impersonate by default. */
  defaultDelegatedUser: z.string().email(),
  /** Workspace domain (directory queries). */
  domain: z.string().min(1).default('example.com'),
  /** Entra-style per-API bases (regional overrides rare; residency aware). */
  gmailBase: z.string().default('https://gmail.googleapis.com'),
  driveBase: z.string().default('https://drive.googleapis.com'),
  calendarBase: z.string().default('https://calendar.googleapis.com'),
  chatBase: z.string().default('https://chat.googleapis.com'),
  adminBase: z.string().default('https://admin.googleapis.com'),
  /** Delegated scopes per API surface (validated against the scope registry). */
  gmailScopes: z.array(z.string()).default(['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly']),
  driveScopes: z.array(z.string()).default(['https://www.googleapis.com/auth/drive.readonly']),
  calendarScopes: z.array(z.string()).default(['https://www.googleapis.com/auth/calendar']),
  chatScopes: z.array(z.string()).default(['https://www.googleapis.com/auth/chat.bot']),
  directoryScopes: z.array(z.string()).default(['https://www.googleapis.com/auth/admin.directory.user.readonly', 'https://www.googleapis.com/auth/admin.directory.group.readonly']),
  /** Chat message length before chunking. */
  maxMessageLength: z.number().int().positive().default(4096),
});
export type GoogleWorkspaceConfig = z.infer<typeof GoogleWorkspaceConfigSchema>;

/* ------------------------------------------------------------------ */
/* Gmail                                                               */
/* ------------------------------------------------------------------ */

/** Gmail message list entry (list endpoint, metadata-only). */
export const GmailMessageListEntrySchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  snippet: z.string().default(''),
});
export type GmailMessageListEntry = z.infer<typeof GmailMessageListEntrySchema>;

/** Gmail list response ({ messages, nextPageToken }). */
export const GmailListResponseSchema = z.object({
  messages: z.array(GmailMessageListEntrySchema).default([]),
  nextPageToken: z.string().nullable().default(null),
  resultSizeEstimate: z.number().int().nullable().default(null),
});

/** One message payload (format=metadata). */
export const GmailMessageSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  labelIds: z.array(z.string()).default([]),
  snippet: z.string().default(''),
  internalDate: z.string().nullable().default(null),
  payload: z
    .object({
      mimeType: z.string().default('text/plain'),
      filename: z.string().nullable().default(null),
      headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
    })
    .nullable()
    .default(null),
});
export type GmailMessage = z.infer<typeof GmailMessageSchema>;

/** Gmail send response. */
export const GmailSendResponseSchema = z.object({ id: z.string().min(1), threadId: z.string().min(1), labelIds: z.array(z.string()).default([]) });
export type GmailSendResponse = z.infer<typeof GmailSendResponseSchema>;

/* ------------------------------------------------------------------ */
/* Drive (shared drives)                                               */
/* ------------------------------------------------------------------ */

/** Drive file resource. */
export const DriveFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  mimeType: z.string().default('application/octet-stream'),
  size: z.string().nullable().default(null),
  createdTime: z.string().nullable().default(null),
  modifiedTime: z.string().nullable().default(null),
  webViewLink: z.string().nullable().default(null),
  parents: z.array(z.string()).default([]),
  shared: z.boolean().default(false),
  trashed: z.boolean().default(false),
});
export type DriveFile = z.infer<typeof DriveFileSchema>;

/** Files list response. */
export const DriveFileListSchema = z.object({
  files: z.array(DriveFileSchema).default([]),
  nextPageToken: z.string().nullable().default(null),
  incompleteSearch: z.boolean().default(false),
});

/** Shared drive resource. */
export const SharedDriveSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  hidden: z.boolean().default(false),
  restrictionInfo: z.unknown().nullable().default(null),
});
export type SharedDrive = z.infer<typeof SharedDriveSchema>;

/** Shared drives list response. */
export const SharedDriveListSchema = z.object({ drives: z.array(SharedDriveSchema).default([]), nextPageToken: z.string().nullable().default(null) });

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

/** Calendar event resource. */
export const GoogleEventSchema = z.object({
  id: z.string().min(1),
  summary: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  location: z.string().nullable().default(null),
  htmlLink: z.string().nullable().default(null),
  created: z.string().nullable().default(null),
  updated: z.string().nullable().default(null),
  status: z.string().default('confirmed'),
  start: z.object({ dateTime: z.string().nullable().default(null), date: z.string().nullable().default(null), timeZone: z.string().nullable().default(null) }),
  end: z.object({ dateTime: z.string().nullable().default(null), date: z.string().nullable().default(null), timeZone: z.string().nullable().default(null) }),
  attendees: z
    .array(z.object({ email: z.string().default(''), displayName: z.string().nullable().default(null), responseStatus: z.string().default('needsAction') }))
    .default([]),
  organizer: z.object({ email: z.string().nullable().default(null), displayName: z.string().nullable().default(null) }).nullable().default(null),
  recurrence: z.array(z.string()).default([]),
  hangoutLink: z.string().nullable().default(null),
});
export type GoogleEvent = z.infer<typeof GoogleEventSchema>;

/** Events list response. */
export const GoogleEventListSchema = z.object({
  items: z.array(GoogleEventSchema).default([]),
  nextPageToken: z.string().nullable().default(null),
  timeZone: z.string().nullable().default(null),
});

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

/** Chat space resource. */
export const ChatSpaceSchema = z.object({
  name: z.string().min(1),
  displayName: z.string().default(''),
  type: z.string().default('ROOM'),
  spaceType: z.string().nullable().default(null),
  singleUserBotDm: z.boolean().default(false),
  threaded: z.boolean().default(false),
});
export type ChatSpace = z.infer<typeof ChatSpaceSchema>;

/** Chat message resource. */
export const ChatMessageSchema = z.object({
  name: z.string().min(1),
  text: z.string().default(''),
  formattedText: z.unknown().nullable().default(null),
  thread: z.object({ name: z.string().nullable().default(null), threadKey: z.string().nullable().default(null) }).nullable().default(null),
  sender: z.object({ name: z.string().nullable().default(null), type: z.string().default('HUMAN'), displayName: z.string().nullable().default(null) }).nullable().default(null),
  createTime: z.string().min(1),
  lastUpdateTime: z.string().nullable().default(null),
  deletedTime: z.string().nullable().default(null),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/** Spaces list response. */
export const ChatSpaceListSchema = z.object({ spaces: z.array(ChatSpaceSchema).default([]), nextPageToken: z.string().nullable().default(null) });

/** Messages list response. */
export const ChatMessageListSchema = z.object({ messages: z.array(ChatMessageSchema).default([]), nextPageToken: z.string().nullable().default(null) });

/* ------------------------------------------------------------------ */
/* Directory (admin)                                                   */
/* ------------------------------------------------------------------ */

/** Directory user resource. */
export const DirectoryUserSchema = z.object({
  id: z.string().min(1),
  primaryEmail: z.string().email(),
  name: z.object({ fullName: z.string().nullable().default(null), givenName: z.string().nullable().default(null), familyName: z.string().nullable().default(null) }).nullable().default(null),
  suspended: z.boolean().default(false),
  isAdmin: z.boolean().default(false),
  orgUnitPath: z.string().nullable().default(null),
});
export type DirectoryUser = z.infer<typeof DirectoryUserSchema>;

/** Directory group resource. */
export const DirectoryGroupSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  name: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  directMembersCount: z.string().nullable().default(null),
  adminCreated: z.boolean().default(false),
});
export type DirectoryGroup = z.infer<typeof DirectoryGroupSchema>;

/** Users list response. */
export const DirectoryUserListSchema = z.object({ users: z.array(DirectoryUserSchema).default([]), nextPageToken: z.string().nullable().default(null) });

/** Groups list response. */
export const DirectoryGroupListSchema = z.object({ groups: z.array(DirectoryGroupSchema).default([]), nextPageToken: z.string().nullable().default(null) });
