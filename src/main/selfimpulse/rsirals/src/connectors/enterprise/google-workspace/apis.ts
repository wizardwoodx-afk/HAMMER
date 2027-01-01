/**
 * Google Workspace API surfaces (enterprise connector): Gmail delegated
 * mailbox ops, Drive shared-drives queries, Calendar domain calendars, Chat
 * app messaging (service-account auth), and the admin Directory (users/groups
 * for recipient resolution). Every call threads the tenant + delegation user
 * through the enterprise client; per-user DWD tokens are minted by the
 * provider's onBehalfOf (sub claim = user email).
 */
import type { EnterpriseHttpClient } from '../client.js';
import type { OnBehalfOfUser } from '../../core/ports.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { toBase64 } from '../../../core/utils/index.js';
import {
  ChatMessageListSchema,
  ChatMessageSchema,
  ChatSpaceListSchema,
  DirectoryGroupListSchema,
  DirectoryUserListSchema,
  DriveFileListSchema,
  DriveFileSchema,
  GmailListResponseSchema,
  GmailMessageSchema,
  GmailSendResponseSchema,
  GoogleEventListSchema,
  GoogleEventSchema,
  SharedDriveListSchema,
  parseGooglePayload,
  type ChatMessage,
  type ChatSpace,
  type DirectoryGroup,
  type DirectoryUser,
  type DriveFile,
  type GmailMessage,
  type GmailSendResponse,
  type GoogleEvent,
} from './schemas.js';

/* ------------------------------------------------------------------ */
/* Gmail (delegated)                                                    */
/* ------------------------------------------------------------------ */

/** Input for listing mail. */
export interface GmailListInput {
  user: string;
  query?: string | null;
  labelIds?: readonly string[];
  maxResults?: number;
  pageToken?: string | null;
}

/** GmailOps — delegated mailbox operations. */
export class GmailOps {
  constructor(private readonly http: EnterpriseHttpClient) {}

  private delegated(user: string, scopes?: readonly string[]): { auth: 'delegated'; delegatedUser: OnBehalfOfUser } {
    return { auth: 'delegated', delegatedUser: { platformUserId: user, scopes } };
  }

  /** List message stubs (id + threadId + snippet). */
  async list(input: GmailListInput, signal?: AbortSignal): Promise<{ entries: Array<{ id: string; threadId: string; snippet: string }>; pageToken: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/gmail/v1/users/${encodeURIComponent(input.user)}/messages`,
      query: {
        maxResults: input.maxResults ?? 25,
        ...(input.query ? { q: input.query } : {}),
        ...(input.labelIds !== undefined && input.labelIds.length > 0 ? { labelIds: input.labelIds.join(',') } : {}),
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
      },
      ...this.delegated(input.user),
      signal,
      bucket: 'google:gmail.list',
    });
    const parsed = parseGooglePayload(GmailListResponseSchema, res.json, 'gmail list');
    return { entries: parsed.messages.map((m) => ({ id: m.id, threadId: m.threadId, snippet: m.snippet })), pageToken: parsed.nextPageToken };
  }

  /** Get one message (metadata). */
  async get(user: string, id: string, signal?: AbortSignal): Promise<GmailMessage> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/gmail/v1/users/${encodeURIComponent(user)}/messages/${encodeURIComponent(id)}`,
      query: { format: 'metadata', metadataHeaders: 'Subject,From,To,Date' },
      ...this.delegated(user),
      signal,
      bucket: 'google:gmail.get',
    });
    return parseGooglePayload(GmailMessageSchema, res.json, 'gmail message');
  }

  /** Send mail: raw RFC 5322 (base64url) with an optional thread id. */
  async sendRaw(user: string, mime: string, threadId?: string | null, signal?: AbortSignal): Promise<GmailSendResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/gmail/v1/users/${encodeURIComponent(user)}/messages/send`,
      body: { raw: toBase64(mime).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), ...(threadId ? { threadId } : {}) },
      ...this.delegated(user),
      signal,
      bucket: 'google:gmail.send',
    });
    return parseGooglePayload(GmailSendResponseSchema, res.json, 'gmail send');
  }

  /** Build a minimal RFC 5322 message (helper — MIME compose without deps). */
  static buildMime(input: { from: string; to: readonly string[]; subject: string; body: string }): string {
    if (input.to.length === 0) {
      throw new ConnectorValidationError('gmail send requires at least one recipient', 'google-workspace', [{ path: 'to', message: 'empty' }]);
    }
    const headers = [
      `From: ${input.from}`,
      `To: ${input.to.join(', ')}`,
      `Subject: ${input.subject.replaceAll('\n', ' ')}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'MIME-Version: 1.0',
    ];
    return `${headers.join('\r\n')}\r\n\r\n${input.body}`;
  }
}

/* ------------------------------------------------------------------ */
/* Drive (shared drives)                                                */
/* ------------------------------------------------------------------ */

/** Query corpora selection. */
export type DriveCorpora = 'user' | 'allDrives' | 'domain';

/** DriveOps — shared-drives-aware file queries. */
export class DriveOps {
  constructor(private readonly http: EnterpriseHttpClient) {}

  /** List files, defaulting to ALL-DRIVES corpora (enterprise shared drives). */
  async listFiles(
    user: string,
    opts: { corpora?: DriveCorpora; driveId?: string; query?: string | null; pageToken?: string | null; pageSize?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ files: DriveFile[]; pageToken: string | null; incomplete: boolean }> {
    const corpora = opts.corpora ?? 'allDrives';
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/drive/v3/files',
      query: {
        corpora,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        pageSize: opts.pageSize ?? 50,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,parents,shared,trashed),nextPageToken,incompleteSearch',
        ...(opts.driveId ? { driveId: opts.driveId, includeItemsFromAllDrives: true } : {}),
        ...(opts.query ? { q: opts.query } : {}),
        ...(opts.pageToken ? { pageToken: opts.pageToken } : {}),
      },
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:drive.list',
    });
    const parsed = parseGooglePayload(DriveFileListSchema, res.json, 'drive list');
    return { files: parsed.files, pageToken: parsed.nextPageToken, incomplete: parsed.incompleteSearch };
  }

  /** List shared drives visible to the delegated user. */
  async listSharedDrives(user: string, signal?: AbortSignal): Promise<Array<{ id: string; name: string }>> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/drive/v3/drives',
      query: { pageSize: 100 },
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:drive.drives',
    });
    const parsed = parseGooglePayload(SharedDriveListSchema, res.json, 'shared drives list');
    return parsed.drives.map((d) => ({ id: d.id, name: d.name }));
  }

  /** Get one file. */
  async getFile(user: string, fileId: string, signal?: AbortSignal): Promise<DriveFile> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/drive/v3/files/${encodeURIComponent(fileId)}`,
      query: { supportsAllDrives: true, fields: 'id,name,mimeType,size,createdTime,modifiedTime,webViewLink,parents,shared,trashed' },
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:drive.get',
    });
    return parseGooglePayload(DriveFileSchema, res.json, 'drive file');
  }
}

/* ------------------------------------------------------------------ */
/* Calendar (domain)                                                   */
/* ------------------------------------------------------------------ */

/** CalendarOps — delegated domain calendars. */
export class CalendarOps {
  constructor(private readonly http: EnterpriseHttpClient) {}

  /** List events on a user's calendar inside a window. */
  async listEvents(user: string, window: { timeMin: number; timeMax: number }, opts: { maxResults?: number; query?: string | null } = {}, signal?: AbortSignal): Promise<GoogleEvent[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/calendar/v3/users/${encodeURIComponent(user)}/events`,
      query: {
        timeMin: new Date(window.timeMin).toISOString(),
        timeMax: new Date(window.timeMax).toISOString(),
        maxResults: opts.maxResults ?? 50,
        singleEvents: true,
        orderBy: 'startTime',
        ...(opts.query ? { q: opts.query } : {}),
      },
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:calendar.list',
    });
    const parsed = parseGooglePayload(GoogleEventListSchema, res.json, 'calendar list');
    return parsed.items;
  }
  /** Create an event on a delegated user's calendar. */
  async createEvent(
    user: string,
    input: { summary: string; description?: string; startAt: number; endAt: number | null; timeZone?: string | null; attendees?: readonly string[]; location?: string | null },
    signal?: AbortSignal,
  ): Promise<GoogleEvent> {
    const body: Record<string, unknown> = {
      summary: input.summary,
      ...(input.description !== undefined ? { description: input.description } : {}),
      start: { dateTime: new Date(input.startAt).toISOString(), timeZone: input.timeZone ?? 'UTC' },
      end: { dateTime: new Date(input.endAt ?? input.startAt + 3_600_000).toISOString(), timeZone: input.timeZone ?? 'UTC' },
      ...(input.attendees !== undefined && input.attendees.length > 0 ? { attendees: input.attendees.map((email) => ({ email })) } : {}),
      ...(input.location ? { location: input.location } : {}),
    };
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/calendar/v3/users/${encodeURIComponent(user)}/events`,
      body,
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:calendar.create',
    });
    return parseGooglePayload(GoogleEventSchema, res.json, 'calendar event');
  }

  /** Delete an event. */
  async deleteEvent(user: string, eventId: string, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path: `/calendar/v3/users/${encodeURIComponent(user)}/events/${encodeURIComponent(eventId)}`,
      auth: 'delegated',
      delegatedUser: { platformUserId: user },
      signal,
      bucket: 'google:calendar.delete',
    });
  }
}

/* ------------------------------------------------------------------ */
/* Chat (app auth — service account)                                  */
/* ------------------------------------------------------------------ */

/** ChatOps — spaces + messages with the Chat app's own identity. */
export class ChatOps {
  constructor(private readonly http: EnterpriseHttpClient) {}

  /** List spaces the app is a member of. */
  async listSpaces(signal?: AbortSignal): Promise<ChatSpace[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/v1/spaces',
      query: { pageSize: 100 },
      signal,
      bucket: 'google:chat.spaces',
    });
    const parsed = parseGooglePayload(ChatSpaceListSchema, res.json, 'chat spaces');
    return parsed.spaces;
  }

  /** Send a message to a space (threadKey targets an existing thread). */
  async sendMessage(space: string, text: string, opts: { threadKey?: string | null; signal?: AbortSignal } = {}): Promise<ChatMessage> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/v1/spaces/${encodeURIComponent(space)}/messages`,
      query: opts.threadKey ? { threadKey: opts.threadKey } : undefined,
      body: { text },
      signal: opts.signal,
      bucket: 'google:chat.send',
    });
    return parseGooglePayload(ChatMessageSchema, res.json, 'chat message');
  }

  /** List messages in a space (history for resume). */
  async listMessages(space: string, opts: { pageSize?: number; pageToken?: string | null } = {}, signal?: AbortSignal): Promise<ChatMessage[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/v1/spaces/${encodeURIComponent(space)}/messages`,
      query: { pageSize: opts.pageSize ?? 50, ...(opts.pageToken ? { pageToken: opts.pageToken } : {}) },
      signal,
      bucket: 'google:chat.list',
    });
    const parsed = parseGooglePayload(ChatMessageListSchema, res.json, 'chat messages');
    return parsed.messages;
  }
}

/* ------------------------------------------------------------------ */
/* Directory (admin-scoped)                                            */
/* ------------------------------------------------------------------ */

/** DirectoryOps — users/groups reads for recipient resolution. */
export class DirectoryOps {
  constructor(
    private readonly http: EnterpriseHttpClient,
    private readonly adminUser: string,
  ) {}

  /** List domain users (admin-delegated read). */
  async listUsers(domain: string, opts: { maxResults?: number; pageToken?: string | null; query?: string | null } = {}, signal?: AbortSignal): Promise<{ users: DirectoryUser[]; pageToken: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/admin/directory/v1/users',
      query: {
        domain,
        maxResults: opts.maxResults ?? 100,
        ...(opts.query ? { query: opts.query } : {}),
        ...(opts.pageToken ? { pageToken: opts.pageToken } : {}),
      },
      auth: 'delegated',
      delegatedUser: { platformUserId: this.adminUser },
      signal,
      bucket: 'google:directory.users',
    });
    const parsed = parseGooglePayload(DirectoryUserListSchema, res.json, 'directory users');
    return { users: parsed.users, pageToken: parsed.nextPageToken };
  }

  /** List domain groups. */
  async listGroups(domain: string, opts: { maxResults?: number; pageToken?: string | null } = {}, signal?: AbortSignal): Promise<{ groups: DirectoryGroup[]; pageToken: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/admin/directory/v1/groups',
      query: { domain, maxResults: opts.maxResults ?? 100, ...(opts.pageToken ? { pageToken: opts.pageToken } : {}) },
      auth: 'delegated',
      delegatedUser: { platformUserId: this.adminUser },
      signal,
      bucket: 'google:directory.groups',
    });
    const parsed = parseGooglePayload(DirectoryGroupListSchema, res.json, 'directory groups');
    return { groups: parsed.groups, pageToken: parsed.nextPageToken };
  }

  /** Resolve an email/handle to a directory user (recipient resolution). */
  async resolveUser(domain: string, email: string, signal?: AbortSignal): Promise<DirectoryUser | null> {
    const { users } = await this.listUsers(domain, { query: `email:${email}`, maxResults: 1 }, signal);
    return users[0] ?? null;
  }

  /** Resolve a group by email. */
  async resolveGroup(domain: string, email: string, signal?: AbortSignal): Promise<DirectoryGroup | null> {
    const { groups } = await this.listGroups(domain, { maxResults: 200 }, signal);
    return groups.find((g) => g.email === email) ?? null;
  }

  /** The admin user the directory reads are delegated to. */
  get delegationAdmin(): string {
    return this.adminUser;
  }
}
