/**
 * Jira Cloud payload schemas (enterprise connector): REST v3 issue shapes
 * (ADF descriptions), JQL search envelopes, create/update inputs, transition
 * payloads with workflow introspection, comments, attachments, project +
 * field metadata, agile boards/sprints, JQL webhooks and the connector
 * config. Fail-closed mapping per connectors conventions.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseJiraPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`jira ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** Jira Cloud connector config. */
export const JiraConfigSchema = z.object({
  /** Site base (https://acme.atlassian.net). */
  siteBase: z.string().default('https://acme.atlassian.net'),
  /** API token auth: user email + token (Basic). */
  userEmail: z.string().default(''),
  apiToken: z.string().default(''),
  /** OAuth 2.0 (3LO): client credentials + refresh token (takes precedence). */
  oauthClientId: z.string().nullable().default(null),
  oauthClientSecret: z.string().nullable().default(null),
  refreshToken: z.string().nullable().default(null),
  /** Webhook secret (Jira webhooks carry a shared secret query param). */
  webhookSecret: z.string().min(1),
  /** Default JQL used for issue listing when the caller passes none. */
  defaultJql: z.string().default('ORDER BY updated DESC'),
  /** Projects allowlist (keys); empty = all projects the credentials see. */
  allowedProjects: z.array(z.string()).default([]),
  /** REST API version path (v3 = ADF). */
  apiVersion: z.literal('v3').default('v3'),
  maxSearchResults: z.number().int().min(1).max(100).default(50),
});
export type JiraConfig = z.infer<typeof JiraConfigSchema>;

/* ------------------------------------------------------------------ */
/* Issues                                                              */
/* ------------------------------------------------------------------ */

/** ADF document payload (open — structural validation in adf.ts). */
export const AdfDocumentSchema = z.object({
  type: z.literal('doc'),
  version: z.number().int().default(1),
  content: z.array(z.record(z.string(), z.unknown())).default([]),
});

/** Issue field subset the connector consumes. */
export const JiraIssueFieldsSchema = z.object({
  summary: z.string().default(''),
  description: z.record(z.string(), z.unknown()).nullable().default(null),
  status: z
    .object({
      name: z.string().default(''),
      id: z.string().default(''),
      statusCategory: z.object({ name: z.string().default(''), key: z.string().default('') }).nullable().default(null),
    })
    .nullable()
    .default(null),
  issuetype: z.object({ id: z.string().default(''), name: z.string().default(''), subtask: z.boolean().default(false) }).nullable().default(null),
  priority: z.object({ id: z.string().default(''), name: z.string().default('') }).nullable().default(null),
  assignee: z.object({ accountId: z.string().default(''), displayName: z.string().nullable().default(null), emailAddress: z.string().nullable().default(null) }).nullable().default(null),
  reporter: z.object({ accountId: z.string().default(''), displayName: z.string().nullable().default(null), emailAddress: z.string().nullable().default(null) }).nullable().default(null),
  labels: z.array(z.string()).default([]),
  project: z.object({ id: z.string().default(''), key: z.string().default(''), name: z.string().default('') }).nullable().default(null),
  created: z.string().nullable().default(null),
  updated: z.string().nullable().default(null),
  resolution: z.object({ name: z.string() }).nullable().default(null),
  comment: z.object({ comments: z.array(z.record(z.string(), z.unknown())).default([]), total: z.number().int().default(0) }).nullable().default(null),
  attachment: z.array(z.object({ id: z.string(), filename: z.string().default(''), mimeType: z.string().default('application/octet-stream'), size: z.number().int().default(0) })).default([]),
  parent: z.object({ key: z.string().default(''), fields: z.record(z.string(), z.unknown()).nullable().default(null) }).nullable().default(null),
});
export type JiraIssueFields = z.infer<typeof JiraIssueFieldsSchema>;

/** One Jira issue. */
export const JiraIssueSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  self: z.string().nullable().default(null),
  fields: JiraIssueFieldsSchema,
});
export type JiraIssue = z.infer<typeof JiraIssueSchema>;

/** JQL search response envelope. */
export const JiraSearchResponseSchema = z.object({
  startAt: z.number().int().default(0),
  maxResults: z.number().int().default(50),
  total: z.number().int().default(0),
  issues: z.array(JiraIssueSchema).default([]),
});
export type JiraSearchResponse = z.infer<typeof JiraSearchResponseSchema>;

/** Create/update issue body shape (properties are pre-rendered). */
export interface JiraIssueWriteBody {
  fields: Record<string, unknown>;
  /** Optional history metadata (audit context upstream). */
  update?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Transitions (workflow introspection)                                */
/* ------------------------------------------------------------------ */

/** One available transition. */
export const JiraTransitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  to: z.object({ id: z.string().default(''), name: z.string().default('') }).nullable().default(null),
  hasScreen: z.boolean().default(false),
  isAvailable: z.boolean().default(true),
  isConditional: z.boolean().default(false),
  isGlobal: z.boolean().default(false),
  isInitial: z.boolean().default(false),
});
export type JiraTransition = z.infer<typeof JiraTransitionSchema>;

/* ------------------------------------------------------------------ */
/* Projects / fields / boards                                          */
/* ------------------------------------------------------------------ */

/** Project metadata. */
export const JiraProjectSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  name: z.string().default(''),
  projectTypeKey: z.string().default('software'),
  archived: z.boolean().default(false),
  style: z.string().default('next-gen'),
});
export type JiraProject = z.infer<typeof JiraProjectSchema>;

/** Creatable field metadata. */
export const JiraFieldSchema = z.object({
  id: z.string().min(1),
  key: z.string().default(''),
  name: z.string().default(''),
  custom: z.boolean().default(false),
  required: z.boolean().default(false),
  schema: z.object({ type: z.string().default('') }).nullable().default(null),
});
export type JiraField = z.infer<typeof JiraFieldSchema>;

/** Agile board. */
export const JiraBoardSchema = z.object({
  id: z.number().int().min(1),
  name: z.string().default(''),
  type: z.string().default('scrum'),
  location: z.object({ projectKey: z.string().nullable().default(null), projectName: z.string().nullable().default(null) }).nullable().default(null),
});
export type JiraBoard = z.infer<typeof JiraBoardSchema>;

/** Agile sprint. */
export const JiraSprintSchema = z.object({
  id: z.number().int().min(1),
  name: z.string().default(''),
  state: z.enum(['future', 'active', 'closed']).default('future'),
  startDate: z.string().nullable().default(null),
  endDate: z.string().nullable().default(null),
  goal: z.string().nullable().default(null),
});
export type JiraSprint = z.infer<typeof JiraSprintSchema>;

/* ------------------------------------------------------------------ */
/* Webhooks                                                            */
/* ------------------------------------------------------------------ */

/** JQL-based webhook registration input. */
export interface JiraWebhookRegistration {
  url: string;
  /** JQL filter for the webhook's event scope. */
  jqlFilter: string;
  /** Event ids (issue_created, issue_updated, comment_added...). */
  events: readonly string[];
  /** Shared-secret query param echoed on deliveries. */
  secret: string;
}

/** One webhook event body (issue/comment events). */
export const JiraWebhookEventSchema = z.object({
  webhookEvent: z.string().min(1),
  issue_event_type_name: z.string().nullable().default(null),
  timestamp: z.number().int().default(0),
  issue: JiraIssueSchema,
  changelog: z.record(z.string(), z.unknown()).nullable().default(null),
  comment: z.record(z.string(), z.unknown()).nullable().default(null),
  user: z.object({ accountId: z.string().default(''), displayName: z.string().nullable().default(null) }).nullable().default(null),
});
export type JiraWebhookEvent = z.infer<typeof JiraWebhookEventSchema>;

/* ------------------------------------------------------------------ */
/* Comments + attachments                                              */
/* ------------------------------------------------------------------ */

/** One comment (ADF body). */
export const JiraCommentSchema = z.object({
  id: z.string().min(1),
  author: z.object({ accountId: z.string().default(''), displayName: z.string().nullable().default(null) }).nullable().default(null),
  body: z.record(z.string(), z.unknown()).nullable().default(null),
  created: z.string().nullable().default(null),
  updated: z.string().nullable().default(null),
  jsdPublic: z.boolean().default(true),
});
export type JiraComment = z.infer<typeof JiraCommentSchema>;

/** Attachment upload response. */
export const JiraAttachmentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().default(''),
  mimeType: z.string().default('application/octet-stream'),
  size: z.number().int().default(0),
  content: z.string().nullable().default(null),
});
export type JiraAttachment = z.infer<typeof JiraAttachmentSchema>;
