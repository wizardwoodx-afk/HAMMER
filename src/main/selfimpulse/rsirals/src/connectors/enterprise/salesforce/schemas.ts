/**
 * Salesforce payload schemas (enterprise connector): auth config, sobject
 * records, describe metadata, query results, Bulk 2.0 job payloads, limits
 * and CDC/platform-event relay payloads. Fail-closed mapping.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseSalesforcePayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`salesforce ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** Salesforce connector config. */
export const SalesforceConfigSchema = z.object({
  /** My Domain login/instance base (e.g. https://acme.my.salesforce.com). */
  instanceBase: z.string().default('https://login.salesforce.com'),
  /** Connected-app consumer key (JWT iss). */
  consumerKey: z.string().min(1),
  /** Impersonated integration user (JWT sub). */
  apiUser: z.string().min(1),
  /** API version in the path (v60.0 style). */
  apiVersion: z.string().default('v60.0'),
  /** Refresh token for the refresh-token flow (optional alongside JWT). */
  refreshToken: z.string().nullable().default(null),
  clientSecret: z.string().nullable().default(null),
  /** Record-kind → sobject mapping for the DataConnector surface. */
  recordObjects: z
    .record(z.string(), z.string())
    .default({ task: 'Task', ticket: 'Case', event: 'Event', note: 'Note', doc: 'Document' }),
  /** Default page size for listRecords. */
  pageSize: z.number().int().positive().max(500).default(50),
});
export type SalesforceConfig = z.infer<typeof SalesforceConfigSchema>;

/* ------------------------------------------------------------------ */
/* SObject records + queries                                           */
/* ------------------------------------------------------------------ */

/** One sobject record (open fields — per-record validation stays upstream). */
export const SObjectRecordSchema = z.object({
  Id: z.string().min(1),
  attributes: z.object({ type: z.string(), url: z.string().nullable().default(null) }).nullable().default(null),
});
export type SObjectRecord = z.infer<typeof SObjectRecordSchema> & Record<string, unknown>;

/** Query result envelope (records + done + nextRecordsUrl). */
export const QueryResultSchema = z.object({
  totalSize: z.number().int().nonnegative(),
  done: z.boolean().default(true),
  records: z.array(z.record(z.string(), z.unknown())).default([]),
  nextRecordsUrl: z.string().nullable().default(null),
});
export type QueryResult = z.infer<typeof QueryResultSchema>;

/** Create result ({ id, success }). */
export const CreateResultSchema = z.object({ id: z.string().min(1), success: z.boolean().default(true), errors: z.array(z.unknown()).default([]) });
export type CreateResult = z.infer<typeof CreateResultSchema>;

/** Upsert result (created true/false). */
export const UpsertResultSchema = z.object({ id: z.string().min(1), success: z.boolean().default(true), created: z.boolean().default(false) });
export type UpsertResult = z.infer<typeof UpsertResultSchema>;

/** Describe field metadata. */
export const DescribeFieldSchema = z.object({
  name: z.string().min(1),
  label: z.string().default(''),
  type: z.string().default('string'),
  length: z.number().int().nullable().default(null),
  picklistValues: z.array(z.object({ value: z.string(), label: z.string().default(''), defaultValue: z.boolean().default(false) })).default([]),
  updateable: z.boolean().default(true),
  createable: z.boolean().default(true),
  nillable: z.boolean().default(true),
});
export type DescribeField = z.infer<typeof DescribeFieldSchema>;

/** Describe result (sobject metadata — the list tool). */
export const DescribeResultSchema = z.object({
  name: z.string().min(1),
  label: z.string().default(''),
  keyPrefix: z.string().nullable().default(null),
  fields: z.array(DescribeFieldSchema).default([]),
});
export type DescribeResult = z.infer<typeof DescribeResultSchema>;

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

/** One limit entry (DailyApiRequests is the one we monitor). */
export const LimitEntrySchema = z.object({
  Max: z.number().int(),
  Remaining: z.number().int(),
});
export type LimitEntry = z.infer<typeof LimitEntrySchema>;

/** GET /limits response (map of limit name → entry). */
export const LimitsResponseSchema = z.record(z.string(), LimitEntrySchema);

/* ------------------------------------------------------------------ */
/* Bulk API 2.0                                                        */
/* ------------------------------------------------------------------ */

/** Bulk job states (Bulk 2.0). */
export const BulkJobStateSchema = z.enum(['Open', 'UploadComplete', 'InProgress', 'Aborted', 'JobComplete', 'Failed']);
export type BulkJobState = z.infer<typeof BulkJobStateSchema>;

/** Bulk ingest job resource. */
export const BulkJobSchema = z.object({
  id: z.string().min(1),
  object: z.string().default(''),
  operation: z.string().default('insert'),
  state: BulkJobStateSchema,
  contentType: z.string().default('CSV'),
  lineEnding: z.string().nullable().default(null),
  columnDelimiter: z.string().nullable().default(null),
  numberRecordsProcessed: z.number().int().default(0),
  numberRecordsFailed: z.number().int().default(0),
  numberRecordsFailedRanges: z.array(z.unknown()).nullable().default(null),
  retries: z.number().int().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  apiVersion: z.number().nullable().default(null),
  createdById: z.string().nullable().default(null),
  createdDate: z.string().nullable().default(null),
  systemModstamp: z.string().nullable().default(null),
});
export type BulkJob = z.infer<typeof BulkJobSchema>;

/** Bulk query job (jobs/query). */
export const BulkQueryJobSchema = BulkJobSchema.extend({
  query: z.string().nullable().default(null),
  operation: z.literal('query'),
});
export type BulkQueryJob = z.infer<typeof BulkQueryJobSchema>;

/* ------------------------------------------------------------------ */
/* Platform Events / CDC relay payloads                                */
/* ------------------------------------------------------------------ */

/** One replayed platform-event / CDC payload. */
export const EventMessageSchema = z.object({
  event: z.object({
    /** ReplayId: the cursor for resume. */
    replayId: z.number().int().nullable().default(null),
    createdDate: z.string().nullable().default(null),
    type: z.string().nullable().default(null),
  }),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type EventMessage = z.infer<typeof EventMessageSchema>;

/** Event channel response ({ schema, message: [...] }). */
export const EventChannelResponseSchema = z.object({
  schema: z.unknown().nullable().default(null),
  message: z.array(EventMessageSchema).default([]),
});
