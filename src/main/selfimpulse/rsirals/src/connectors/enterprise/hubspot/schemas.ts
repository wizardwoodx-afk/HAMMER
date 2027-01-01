/**
 * HubSpot payload schemas (enterprise connector): CRM v3 object shapes
 * (contacts / companies / deals / tickets), search filter groups, batch
 * envelopes, pipelines/deal-stages, webhook settings + the connector config.
 * Fail-closed mapping per connectors conventions.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseHubSpotPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`hubspot ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** HubSpot connector config (private-app OAuth2 or app webhooks). */
export const HubSpotConfigSchema = z.object({
  /** App client id (token refresh). */
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  /** Refresh token from the OAuth2 app install. */
  refreshToken: z.string().min(1),
  redirectUri: z.string().default('http://localhost:7777/callback'),
  /** API base. */
  apiBase: z.string().default('https://api.hubapi.com'),
  /** Webhook v3 signature secret (app settings). */
  webhookSecret: z.string().min(1),
  /** Portal id (tenant label). */
  portalId: z.string().min(1),
  maxBatchSize: z.number().int().min(1).max(100).default(100),
});
export type HubSpotConfig = z.infer<typeof HubSpotConfigSchema>;

/* ------------------------------------------------------------------ */
/* CRM objects                                                         */
/* ------------------------------------------------------------------ */

/** One CRM object (properties open — per-object validation upstream). */
export const HubSpotObjectSchema = z.object({
  id: z.string().min(1),
  properties: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string().nullable().default(null),
  updatedAt: z.string().nullable().default(null),
  archived: z.boolean().default(false),
});
export type HubSpotObject = z.infer<typeof HubSpotObjectSchema>;

/** Search result envelope. */
export const HubSpotSearchResultSchema = z.object({
  total: z.number().int().nonnegative().default(0),
  results: z.array(HubSpotObjectSchema).default([]),
  paging: z.object({ next: z.object({ after: z.string(), link: z.string() }).nullable().default(null) }).nullable().default(null),
});
export type HubSpotSearchResult = z.infer<typeof HubSpotSearchResultSchema>;

/** Search filter operator values. */
export const HubSpotFilterOperatorSchema = z.enum(['EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE', 'BETWEEN', 'IN', 'NOT_IN', 'HAS_PROPERTY', 'NOT_HAS_PROPERTY', 'CONTAINS_TOKEN', 'NOT_CONTAINS_TOKEN']);
export type HubSpotFilterOperator = z.infer<typeof HubSpotFilterOperatorSchema>;

/** One search filter. */
export interface HubSpotFilter {
  propertyName: string;
  operator: HubSpotFilterOperator;
  /** String / number / array literal(s). */
  value?: string | number | null;
  /** For BETWEEN / IN-style operators. */
  values?: ReadonlyArray<string | number>;
  highValue?: string | number | null;
}

/** A filter group (filters are OR'd inside a group; groups are AND'd). */
export interface HubSpotFilterGroup {
  filters: readonly HubSpotFilter[];
}

/** Search request body (wire shape — filters are already rendered). */
export interface HubSpotSearchBody {
  filterGroups: ReadonlyArray<{ filters: ReadonlyArray<Record<string, unknown>> }>;
  sorts?: ReadonlyArray<{ propertyName: string; direction: 'ASCENDING' | 'DESCENDING' }>;
  query?: string | null;
  properties?: readonly string[];
  limit?: number;
  after?: string | null;
}

/* ------------------------------------------------------------------ */
/* Batch                                                               */
/* ------------------------------------------------------------------ */

/** Batch response envelope. */
export const HubSpotBatchResultSchema = z.object({
  status: z.enum(['COMPLETE', 'PARTIAL', 'ERROR']).default('COMPLETE'),
  results: z.array(z.union([HubSpotObjectSchema, z.object({ id: z.string(), status: z.string().default('OK'), message: z.string().nullable().default(null) })])).default([]),
  requestedAt: z.string().nullable().default(null),
  startedAt: z.string().nullable().default(null),
  completedAt: z.string().nullable().default(null),
  numErrors: z.number().int().default(0),
});
export type HubSpotBatchResult = z.infer<typeof HubSpotBatchResultSchema>;

/* ------------------------------------------------------------------ */
/* Pipelines / deal stages                                             */
/* ------------------------------------------------------------------ */

/** One pipeline stage. */
export const HubSpotPipelineStageSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  displayOrder: z.number().int().default(0),
  archived: z.boolean().default(false),
  metadata: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type HubSpotPipelineStage = z.infer<typeof HubSpotPipelineStageSchema>;

/** One pipeline. */
export const HubSpotPipelineSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  displayOrder: z.number().int().default(0),
  active: z.boolean().default(true),
  default: z.boolean().default(false),
  archived: z.boolean().default(false),
  stages: z.array(HubSpotPipelineStageSchema).default([]),
});
export type HubSpotPipeline = z.infer<typeof HubSpotPipelineSchema>;

/** Pipelines list response ({ results: [...] }). */
export const HubSpotPipelineListSchema = z.object({ results: z.array(HubSpotPipelineSchema).default([]) });

/* ------------------------------------------------------------------ */
/* Webhooks                                                            */
/* ------------------------------------------------------------------ */

/** One webhook event body entry. */
export const HubSpotWebhookEventSchema = z.object({
  subscriptionType: z.string().min(1),
  eventId: z.number().int().positive(),
  portalId: z.number().int().nonnegative(),
  appId: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  subscriptionId: z.number().int().nonnegative(),
  attemptNumber: z.number().int().positive().default(1),
  objectId: z.number().int().nonnegative(),
  changeSource: z.string().nullable().default(null),
  propertyName: z.string().nullable().default(null),
  changeFlag: z.string().nullable().default(null),
  from: z.unknown().nullable().default(null),
  to: z.unknown().nullable().default(null),
});
export type HubSpotWebhookEvent = z.infer<typeof HubSpotWebhookEventSchema>;

/** Subscription definition for the settings API. */
export interface HubSpotWebhookSubscription {
  /** e.g. 'contact.creation', 'ticket.propertyChange'. */
  subscriptionType: string;
  propertyName?: string;
  active: boolean;
}
