/**
 * Notion enterprise payload schemas (enterprise connector): OAuth2 PKCE
 * enterprise config with the admin database allowlist, search/databases/
 * pages payload shapes, data-source query results with property typing,
 * and the Notion-Version header pinning. Fail-closed mapping.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseNotionPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`notion-enterprise ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** Notion enterprise connector config. */
export const NotionEnterpriseConfigSchema = z.object({
  /** Public integration client id/secret (OAuth2 PKCE). */
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  /** Refresh token from the enterprise install (internal integration style). */
  refreshToken: z.string().min(1),
  apiBase: z.string().default('https://api.notion.com'),
  /** OAuth authorization base. */
  authBase: z.string().default('https://api.notion.com'),
  /** Notion-Version header (pinned). */
  notionVersion: z.string().default('2022-06-28'),
  /**
   * Admin-configured database allowlist: every read/write is scoped to these
   * database ids. Empty = nothing allowed (fail-closed by design — an
   * enterprise workspace must explicitly grant databases).
   */
  allowedDatabases: z.array(z.string().min(1)).default([]),
  /** Workspace users whose pages are visible (empty = integration-shared only). */
  allowedUserIds: z.array(z.string()).default([]),
  maxPageSize: z.number().int().min(1).max(100).default(100),
});
export type NotionEnterpriseConfig = z.infer<typeof NotionEnterpriseConfigSchema>;

/* ------------------------------------------------------------------ */
/* OAuth2 PKCE                                                         */
/* ------------------------------------------------------------------ */

/** PKCE pair (S256) for the enterprise authorization leg. */
export const NotionPkceSchema = z.object({
  codeVerifier: z.string().min(43).max(128),
  codeChallenge: z.string().length(43),
  method: z.literal('S256'),
});
export type NotionPkce = z.infer<typeof NotionPkceSchema>;

/** OAuth2 token response. */
export const NotionTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default('Bearer'),
  expires_in: z.number().int().nonnegative().nullable().default(null),
  refresh_token: z.string().nullable().default(null),
  workspace_id: z.string().nullable().default(null),
  workspace_name: z.string().nullable().default(null),
  workspace_icon: z.unknown().nullable().default(null),
  bot_id: z.string().nullable().default(null),
  owner: z.unknown().nullable().default(null),
});
export type NotionTokenResponse = z.infer<typeof NotionTokenResponseSchema>;

/* ------------------------------------------------------------------ */
/* Objects                                                             */
/* ------------------------------------------------------------------ */

/** Rich text item (simplified — text content + href + annotations). */
export const NotionRichTextSchema = z.object({
  plain_text: z.string().default(''),
  href: z.string().nullable().default(null),
  annotations: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type NotionRichText = z.infer<typeof NotionRichTextSchema>;

/** Page property value (discriminated by type). */
export const NotionPropertySchema = z.object({
  id: z.string().default(''),
  type: z.string().default('rich_text'),
  rich_text: z.array(NotionRichTextSchema).nullable().default(null),
  title: z.array(NotionRichTextSchema).nullable().default(null),
  select: z.object({ name: z.string().nullable().default(null), id: z.string().nullable().default(null) }).nullable().default(null),
  status: z.object({ name: z.string().nullable().default(null), id: z.string().nullable().default(null) }).nullable().default(null),
  people: z.array(z.object({ id: z.string().default(''), name: z.string().nullable().default(null), person: z.object({ email: z.string().nullable().default(null) }).nullable().default(null) })).nullable().default(null),
  date: z.object({ start: z.string().nullable().default(null), end: z.string().nullable().default(null) }).nullable().default(null),
  number: z.number().nullable().default(null),
  checkbox: z.boolean().nullable().default(null),
  url: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
  phone_number: z.string().nullable().default(null),
  unique_id: z.object({ prefix: z.string().nullable().default(null), number: z.number().nullable().default(null) }).nullable().default(null),
  formula: z.unknown().nullable().default(null),
  relation: z.array(z.object({ id: z.string().default('') })).nullable().default(null),
  multi_select: z.array(z.object({ name: z.string().default(''), id: z.string().default('') })).nullable().default(null),
  created_time: z.string().nullable().default(null),
  last_edited_time: z.string().nullable().default(null),
  created_by: z.object({ id: z.string().default('') }).nullable().default(null),
  last_edited_by: z.object({ id: z.string().default('') }).nullable().default(null),
});
export type NotionProperty = z.infer<typeof NotionPropertySchema>;

/** Notion page object. */
export const NotionPageSchema = z.object({
  id: z.string().min(1),
  object: z.literal('page'),
  created_time: z.string().nullable().default(null),
  last_edited_time: z.string().nullable().default(null),
  archived: z.boolean().default(false),
  url: z.string().nullable().default(null),
  parent: z.object({ type: z.string().default('database_id'), database_id: z.string().nullable().default(null), page_id: z.string().nullable().default(null), workspace: z.boolean().nullable().default(null) }).nullable().default(null),
  properties: z.record(z.string(), NotionPropertySchema).default({}),
});
export type NotionPage = z.infer<typeof NotionPageSchema>;

/** Notion database object. */
export const NotionDatabaseSchema = z.object({
  id: z.string().min(1),
  object: z.literal('database'),
  title: z.array(NotionRichTextSchema).default([]),
  description: z.array(NotionRichTextSchema).default([]),
  url: z.string().nullable().default(null),
  archived: z.boolean().default(false),
  parent: z.object({ type: z.string().default('workspace'), workspace: z.boolean().nullable().default(null), page_id: z.string().nullable().default(null) }).nullable().default(null),
  properties: z.record(z.string(), z.object({ id: z.string().default(''), name: z.string().default(''), type: z.string().default('') })).default({}),
});
export type NotionDatabase = z.infer<typeof NotionDatabaseSchema>;

/** Search result page envelope. */
export const NotionSearchResponseSchema = z.object({
  object: z.literal('list'),
  results: z.array(z.union([NotionPageSchema, NotionDatabaseSchema])).default([]),
  next_cursor: z.string().nullable().default(null),
  has_more: z.boolean().default(false),
});
export type NotionSearchResponse = z.infer<typeof NotionSearchResponseSchema>;

/** Data-source query response (databases/{id}/query or v1 data_sources). */
export const NotionQueryResponseSchema = z.object({
  object: z.literal('list'),
  results: z.array(NotionPageSchema).default([]),
  next_cursor: z.string().nullable().default(null),
  has_more: z.boolean().default(false),
});
export type NotionQueryResponse = z.infer<typeof NotionQueryResponseSchema>;

/** User object (workspace enumeration + permission filtering). */
export const NotionUserSchema = z.object({
  id: z.string().min(1),
  object: z.literal('user'),
  type: z.enum(['person', 'bot']).default('person'),
  name: z.string().nullable().default(null),
  person: z.object({ email: z.string().nullable().default(null) }).nullable().default(null),
  bot: z.object({ owner: z.unknown().nullable().default(null) }).nullable().default(null),
});
export type NotionUser = z.infer<typeof NotionUserSchema>;

/** Users list response. */
export const NotionUsersResponseSchema = z.object({
  object: z.literal('list'),
  results: z.array(NotionUserSchema).default([]),
  next_cursor: z.string().nullable().default(null),
  has_more: z.boolean().default(false),
});

/** Create-page input (title + properties rendered upstream). */
export interface NotionCreatePageInput {
  databaseId: string;
  title: string;
  /** Markdown content appended as a paragraph child block. */
  content?: string;
  properties?: Record<string, unknown>;
}

/** Page update input (property patch). */
export interface NotionPageUpdateInput {
  pageId: string;
  properties: Record<string, unknown>;
  archived?: boolean;
}
