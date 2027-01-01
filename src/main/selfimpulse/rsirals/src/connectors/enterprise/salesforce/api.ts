/**
 * Salesforce REST + Bulk API 2.0 client (enterprise): sobject CRUD (create /
 * update / upsert / delete / get), describe (the list tool), SOQL query
 * execution with pagination, limits monitoring (DailyApiRequests), Bulk 2.0
 * ingest + query jobs (create, upload, close, poll, results), and the
 * platform-event / CDC long-poll surface. API version threads through every
 * path; every call carries the tenant + rate folding.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { SoqlBuilder, buildSoql, soqlToQueryParams, type SoqlQuery } from './soql.js';
import {
  BulkJobSchema,
  BulkQueryJobSchema,
  CreateResultSchema,
  DescribeResultSchema,
  EventChannelResponseSchema,
  LimitsResponseSchema,
  QueryResultSchema,
  parseSalesforcePayload,
  type BulkJob,
  type BulkQueryJob,
  type CreateResult,
  type DescribeResult,
  type EventMessage,
  type LimitEntry,
  type QueryResult,
  type UpsertResult,
} from './schemas.js';
import { UpsertResultSchema } from './schemas.js';

/** Options for the API client. */
export interface SalesforceClientOptions {
  http: EnterpriseHttpClient;
  apiVersion: string;
}

/** Bulk 2.0 ingest job input. */
export interface BulkIngestJobInput {
  object: string;
  operation: 'insert' | 'update' | 'upsert' | 'delete' | 'hardDelete';
  /** External id field (upsert only). */
  externalIdField?: string;
  /** CSV line ending + delimiter. */
  lineEnding?: 'LF' | 'CRLF';
  columnDelimiter?: 'COMMA' | 'SEMICOLON' | 'TAB';
  assignmentRuleId?: string;
}

/** Bulk poll outcome. */
export interface BulkPollResult {
  job: BulkJob;
  /** Terminal state reached. */
  done: boolean;
  failed: boolean;
}

/** CSV row encoding for bulk uploads (RFC 4180 quoting). */
export function csvCell(value: string | number | boolean | null): string {
  const s = value === null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Encode records into a CSV body for bulk ingest (header from the first row's keys). */
export function recordsToCsv(records: ReadonlyArray<Record<string, string | number | boolean | null>>): string {
  if (records.length === 0) return '';
  const header = Object.keys(records[0]!);
  const lines = [header.map(csvCell).join(',')];
  for (const record of records) {
    lines.push(header.map((h) => csvCell(record[h] ?? null)).join(','));
  }
  return lines.join('\n');
}

/**
 * SalesforceApi — REST sobjects + queries + limits + Bulk 2.0 + events.
 * All paths are /services/data/{apiVersion}/...
 */
export class SalesforceApi {
  private readonly http: EnterpriseHttpClient;
  private readonly apiVersion: string;

  constructor(opts: SalesforceClientOptions) {
    this.http = opts.http;
    this.apiVersion = opts.apiVersion;
  }

  private get base(): string {
    return `/services/data/${this.apiVersion}`;
  }

  /* ---------------- sobject CRUD ---------------- */

  /** Create a record → { id, success }. */
  async create(object: string, fields: Record<string, unknown>, signal?: AbortSignal): Promise<CreateResult> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}`,
      body: fields,
      signal,
      bucket: 'salesforce:create',
    });
    return parseSalesforcePayload(CreateResultSchema, res.json, 'create result');
  }

  /** Update by id (204 → void). */
  async update(object: string, id: string, fields: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'PATCH',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`,
      body: fields,
      signal,
      bucket: 'salesforce:update',
    });
  }

  /** Upsert by external id field → { id, success, created }. */
  async upsert(object: string, externalIdField: string, externalId: string, fields: Record<string, unknown>, signal?: AbortSignal): Promise<UpsertResult> {
    const res = await this.http.request<unknown>({
      method: 'PATCH',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}/${encodeURIComponent(externalIdField)}/${encodeURIComponent(externalId)}`,
      body: fields,
      signal,
      bucket: 'salesforce:upsert',
    });
    return parseSalesforcePayload(UpsertResultSchema, res.json, 'upsert result');
  }

  /** Delete by id. */
  async remove(object: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`,
      signal,
      bucket: 'salesforce:delete',
    });
  }

  /** Get one record (field list optional). */
  async get(object: string, id: string, fields?: readonly string[], signal?: AbortSignal): Promise<Record<string, unknown>> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`,
      query: fields !== undefined && fields.length > 0 ? { fields: fields.join(',') } : undefined,
      signal,
      bucket: 'salesforce:get',
    });
    if (res.json === null) {
      throw new ConnectorValidationError('salesforce get returned an empty body', 'salesforce', [{ path: 'body', message: 'null' }]);
    }
    return res.json as Record<string, unknown>;
  }

  /** Describe (the list tool): fields, types, picklists. */
  async describe(object: string, signal?: AbortSignal): Promise<DescribeResult> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/sobjects/${encodeURIComponent(object)}/describe`,
      signal,
      bucket: 'salesforce:describe',
    });
    return parseSalesforcePayload(DescribeResultSchema, res.json, 'describe result');
  }

  /* ---------------- queries ---------------- */

  /** Execute a SOQL statement (raw string). */
  async query(soql: string, signal?: AbortSignal): Promise<QueryResult> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/query`,
      query: { q: soqlToQueryParams(soql) },
      signal,
      bucket: 'salesforce:query',
    });
    return parseSalesforcePayload(QueryResultSchema, res.json, 'query result');
  }

  /** Execute a built SoqlQuery. */
  async queryBuilt(query: SoqlQuery, signal?: AbortSignal): Promise<QueryResult> {
    return this.query(buildSoql(query), signal);
  }

  /** Follow nextRecordsUrl pagination to collect every page (bounded). */
  async queryAll(soql: string, opts: { maxPages?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>[]> {
    const maxPages = opts.maxPages ?? 20;
    const out: Record<string, unknown>[] = [];
    let next: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      let res: QueryResult;
      if (next === null) {
        res = await this.query(soql, opts.signal);
      } else {
        const pageRes = await this.http.request<unknown>({ method: 'GET', path: next, signal: opts.signal, bucket: 'salesforce:query' });
        res = parseSalesforcePayload(QueryResultSchema, pageRes.json, 'query result');
      }
      out.push(...res.records);
      if (res.done || res.nextRecordsUrl === null) break;
      next = res.nextRecordsUrl;
    }
    return out;
  }

  /** New builder bound to this client's api version (fluent helper). */
  static builder(object: string): SoqlBuilder {
    return new SoqlBuilder(object);
  }

  /* ---------------- limits ---------------- */

  /** GET /limits — org API limits (DailyApiRequests is the one to watch). */
  async limits(signal?: AbortSignal): Promise<Record<string, LimitEntry>> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/limits`,
      signal,
      bucket: 'salesforce:limits',
    });
    return parseSalesforcePayload(LimitsResponseSchema, res.json, 'limits');
  }

  /** DailyApiRequests consumption ratio (0..1; 1 = exhausted). */
  async dailyApiRequestUsage(signal?: AbortSignal): Promise<{ used: number; max: number; remaining: number; ratio: number }> {
    const limits = await this.limits(signal);
    const daily = limits['DailyApiRequests'];
    if (daily === undefined) {
      throw new ConnectorValidationError('salesforce limits response missing DailyApiRequests', 'salesforce', [{ path: 'DailyApiRequests', message: 'missing' }]);
    }
    return {
      used: daily.Max - daily.Remaining,
      max: daily.Max,
      remaining: daily.Remaining,
      ratio: daily.Max > 0 ? (daily.Max - daily.Remaining) / daily.Max : 0,
    };
  }

  /* ---------------- Bulk API 2.0 ---------------- */

  /** Create a bulk ingest job. */
  async createIngestJob(input: BulkIngestJobInput, signal?: AbortSignal): Promise<BulkJob> {
    const body: Record<string, unknown> = {
      object: input.object,
      operation: input.operation,
      contentType: 'CSV',
      lineEnding: input.lineEnding ?? 'LF',
      columnDelimiter: input.columnDelimiter ?? 'COMMA',
    };
    if (input.externalIdField !== undefined) body['externalIdFieldName'] = input.externalIdField;
    if (input.assignmentRuleId !== undefined) body['assignmentRuleId'] = input.assignmentRuleId;
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/jobs/ingest`,
      body,
      signal,
      bucket: 'salesforce:bulk.create',
    });
    return parseSalesforcePayload(BulkJobSchema, res.json, 'bulk job');
  }

  /** Upload the CSV payload for an ingest job (PUT batches). */
  async uploadJobData(jobId: string, csv: string, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'PUT',
      path: `${this.base}/jobs/ingest/${encodeURIComponent(jobId)}/batches`,
      rawBody: csv,
      contentType: 'text/csv',
      signal,
      bucket: 'salesforce:bulk.upload',
    });
  }

  /** Close an ingest job after upload (state → UploadComplete). */
  async closeJob(jobId: string, signal?: AbortSignal): Promise<BulkJob> {
    const res = await this.http.request<unknown>({
      method: 'PATCH',
      path: `${this.base}/jobs/ingest/${encodeURIComponent(jobId)}`,
      body: { state: 'UploadComplete' },
      signal,
      bucket: 'salesforce:bulk.close',
    });
    return parseSalesforcePayload(BulkJobSchema, res.json, 'bulk job');
  }

  /** Poll one job's state (GET /jobs/ingest/{id}). */
  async pollJob(jobId: string, signal?: AbortSignal): Promise<BulkPollResult> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/jobs/ingest/${encodeURIComponent(jobId)}`,
      signal,
      bucket: 'salesforce:bulk.poll',
    });
    const job = parseSalesforcePayload(BulkJobSchema, res.json, 'bulk job');
    const done = job.state === 'JobComplete' || job.state === 'Failed' || job.state === 'Aborted';
    return { job, done, failed: job.state === 'Failed' };
  }

  /** Fetch failed-record results (CSV) for a finished job. */
  async failedResults(jobId: string, signal?: AbortSignal): Promise<string> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/jobs/ingest/${encodeURIComponent(jobId)}/failedResults`,
      signal,
      bucket: 'salesforce:bulk.failed',
    });
    return res.text;
  }

  /** Create a bulk QUERY job (SOQL, async). */
  async createQueryJob(soql: string, signal?: AbortSignal): Promise<BulkQueryJob> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/jobs/query`,
      body: { operation: 'query', query: soql },
      signal,
      bucket: 'salesforce:bulk.query.create',
    });
    return parseSalesforcePayload(BulkQueryJobSchema, res.json, 'bulk query job');
  }

  /** Poll a bulk query job. */
  async pollQueryJob(jobId: string, signal?: AbortSignal): Promise<{ job: BulkQueryJob; done: boolean }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/jobs/query/${encodeURIComponent(jobId)}`,
      signal,
      bucket: 'salesforce:bulk.query.poll',
    });
    const job = parseSalesforcePayload(BulkQueryJobSchema, res.json, 'bulk query job');
    return { job, done: job.state === 'JobComplete' || job.state === 'Failed' || job.state === 'Aborted' };
  }

  /** Download bulk query results (CSV text). */
  async queryJobResults(jobId: string, signal?: AbortSignal): Promise<string> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/jobs/query/${encodeURIComponent(jobId)}/results`,
      signal,
      bucket: 'salesforce:bulk.query.results',
    });
    return res.text;
  }

  /* ---------------- platform events / CDC ---------------- */

  /**
   * Fetch one long-poll batch from a platform-event channel or a CDC object
   * (GET /event/{channel} with the Replay-Id resume cursor).
   */
  async fetchEvents(channel: string, replayId: string | null, signal?: AbortSignal): Promise<{ messages: EventMessage[]; replayId: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/event/${channel}`,
      query: { '-ReplayId': replayId ?? undefined },
      signal,
      bucket: 'salesforce:events',
    });
    const parsed = parseSalesforcePayload(EventChannelResponseSchema, res.json, 'event channel');
    const next = parsed.message.length > 0 && parsed.message[parsed.message.length - 1]!.event.replayId !== null
      ? String(parsed.message[parsed.message.length - 1]!.event.replayId)
      : replayId;
    return { messages: parsed.message, replayId: next };
  }
}
