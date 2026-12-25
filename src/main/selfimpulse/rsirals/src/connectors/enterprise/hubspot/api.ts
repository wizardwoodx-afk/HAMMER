/**
 * HubSpot CRM v3 + webhooks API surface (enterprise connector): object
 * search with filter groups, CRUD, batches, pipelines/deal-stages, and the
 * webhook signature v3 validation (hex HMAC-SHA256 over
 * `${method}${uri}${body}${timestamp}` with the app's client secret, timed to
 * a 5-minute window). 429s surface as ConnectorRateLimitError via the
 * enterprise client; 409s carry the conflict detail for idempotent retries.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { hmacSha256, safeEqual, sha256 } from '../../../core/utils/index.js';
import {
  HubSpotBatchResultSchema,
  HubSpotObjectSchema,
  HubSpotPipelineListSchema,
  HubSpotSearchResultSchema,
  HubSpotWebhookEventSchema,
  parseHubSpotPayload,
  type HubSpotFilter,
  type HubSpotFilterGroup,
  type HubSpotObject,
  type HubSpotPipeline,
  type HubSpotSearchBody,
  type HubSpotWebhookEvent,
} from './schemas.js';

/** Options for the API client. */
export interface HubSpotClientOptions {
  http: EnterpriseHttpClient;
  apiBase: string;
}

/** Parsed webhook batch (events + validation outcome). */
export interface HubSpotWebhookBatch {
  events: HubSpotWebhookEvent[];
}

/** One validated webhook delivery. */
export interface HubSpotWebhookDelivery {
  method: 'POST';
  /** Request URI exactly as HubSpot signed it (path + query). */
  uri: string;
  rawBody: string;
  /** X-HubSpot-Signature (v2 sha256 hex) — legacy. */
  signatureV2?: string;
  /** X-HubSpot-Signature-v3 (hex HMAC-SHA256); absent on legacy-only deliveries. */
  signatureV3?: string;
  /** X-HubSpot-Request-Timestamp (unix seconds). */
  timestamp: string;
}

/**
 * HubSpotApi — CRM v3 wrapper. All object paths are /crm/v3/objects/{type};
 * every call carries the portal token through the enterprise client.
 */
export class HubSpotApi {
  private readonly http: EnterpriseHttpClient;

  constructor(opts: HubSpotClientOptions) {
    this.http = opts.http;
  }

  private objectPath(objectType: string): string {
    return `/crm/v3/objects/${objectType}`;
  }

  /* ---------------- search ---------------- */

  /** Build the /search request body from typed filters (groups AND, inner OR). */
  buildSearchBody(input: {
    filterGroups: readonly HubSpotFilterGroup[];
    sorts?: ReadonlyArray<{ propertyName: string; direction: 'ASCENDING' | 'DESCENDING' }>;
    query?: string | null;
    properties?: readonly string[];
    limit?: number;
    after?: string | null;
  }): HubSpotSearchBody {
    if (input.filterGroups.length === 0 && (input.query === null || input.query === undefined)) {
      throw new ConnectorValidationError('hubspot search needs at least one filter group or a query', 'hubspot', [
        { path: 'filterGroups', message: 'empty' },
      ]);
    }
    return {
      filterGroups: input.filterGroups.map((g) => ({ filters: g.filters.map((f) => this.buildFilter(f)) })),
      sorts: input.sorts !== undefined ? [...input.sorts] : undefined,
      query: input.query ?? null,
      properties: input.properties !== undefined ? [...input.properties] : undefined,
      limit: input.limit,
      after: input.after ?? null,
    };
  }

  /** One filter → wire shape (value vs values vs highValue by operator). */
  private buildFilter(f: HubSpotFilter): Record<string, unknown> {
    if (f.operator === 'IN' || f.operator === 'NOT_IN') {
      if (f.values === undefined || f.values.length === 0) {
        throw new ConnectorValidationError(`hubspot filter operator ${f.operator} requires values[]`, 'hubspot', [{ path: 'values', message: 'missing' }]);
      }
      return { propertyName: f.propertyName, operator: f.operator, values: [...f.values] };
    }
    if (f.operator === 'BETWEEN') {
      if (f.value === undefined || f.highValue === undefined) {
        throw new ConnectorValidationError('hubspot BETWEEN filter requires value + highValue', 'hubspot', [{ path: 'highValue', message: 'missing' }]);
      }
      return { propertyName: f.propertyName, operator: f.operator, value: f.value, highValue: f.highValue };
    }
    if (f.operator === 'HAS_PROPERTY' || f.operator === 'NOT_HAS_PROPERTY') {
      return { propertyName: f.propertyName, operator: f.operator };
    }
    if (f.value === undefined) {
      throw new ConnectorValidationError(`hubspot filter operator ${f.operator} requires a value`, 'hubspot', [{ path: 'value', message: 'missing' }]);
    }
    return { propertyName: f.propertyName, operator: f.operator, value: f.value };
  }

  /** POST /objects/{type}/search. */
  async search(objectType: string, body: HubSpotSearchBody, signal?: AbortSignal): Promise<{ total: number; results: HubSpotObject[]; cursor: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.objectPath(objectType)}/search`,
      body,
      signal,
      bucket: 'hubspot:search',
    });
    const parsed = parseHubSpotPayload(HubSpotSearchResultSchema, res.json, 'search result');
    return { total: parsed.total, results: parsed.results, cursor: parsed.paging?.next?.after ?? null };
  }

  /* ---------------- CRUD ---------------- */

  /** Get one object by id. */
  async get(objectType: string, id: string, properties?: readonly string[], signal?: AbortSignal): Promise<HubSpotObject> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.objectPath(objectType)}/${encodeURIComponent(id)}`,
      query: properties !== undefined && properties.length > 0 ? { properties: properties.join(',') } : undefined,
      signal,
      bucket: 'hubspot:get',
    });
    return parseHubSpotPayload(HubSpotObjectSchema, res.json, 'object');
  }

  /** Create an object (idempotent via dedupe? contact email semantics upstream). */
  async create(objectType: string, properties: Record<string, unknown>, signal?: AbortSignal): Promise<HubSpotObject> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: this.objectPath(objectType),
      body: { properties },
      signal,
      bucket: 'hubspot:create',
    });
    return parseHubSpotPayload(HubSpotObjectSchema, res.json, 'object');
  }

  /** Update by id (PATCH properties). */
  async update(objectType: string, id: string, properties: Record<string, unknown>, signal?: AbortSignal): Promise<HubSpotObject> {
    const res = await this.http.request<unknown>({
      method: 'PATCH',
      path: `${this.objectPath(objectType)}/${encodeURIComponent(id)}`,
      body: { properties },
      signal,
      bucket: 'hubspot:update',
    });
    return parseHubSpotPayload(HubSpotObjectSchema, res.json, 'object');
  }

  /** Archive (soft-delete) by id. */
  async archive(objectType: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path: `${this.objectPath(objectType)}/${encodeURIComponent(id)}`,
      signal,
      bucket: 'hubspot:archive',
    });
  }

  /* ---------------- batches ---------------- */

  /** Batch create (≤ maxBatchSize objects; the client validates the cap). */
  async batchCreate(objectType: string, inputs: ReadonlyArray<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.objectPath(objectType)}/batch/create`,
      body: { inputs: inputs.map((i) => ({ properties: i })) },
      signal,
      bucket: 'hubspot:batch.create',
    });
    return parseHubSpotPayload(HubSpotBatchResultSchema, res.json, 'batch result');
  }

  /** Batch update (inputs carry id + properties). */
  async batchUpdate(objectType: string, inputs: ReadonlyArray<{ id: string; properties: Record<string, unknown> }>, signal?: AbortSignal): Promise<unknown> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.objectPath(objectType)}/batch/update`,
      body: { inputs: [...inputs] },
      signal,
      bucket: 'hubspot:batch.update',
    });
    return parseHubSpotPayload(HubSpotBatchResultSchema, res.json, 'batch result');
  }

  /* ---------------- pipelines ---------------- */

  /** List pipelines for an object type (deals default). */
  async listPipelines(objectType: 'deals' | 'tickets' = 'deals', signal?: AbortSignal): Promise<HubSpotPipeline[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/crm/v3/pipelines/${objectType}`,
      signal,
      bucket: 'hubspot:pipelines',
    });
    return parseHubSpotPayload(HubSpotPipelineListSchema, res.json, 'pipelines').results;
  }

  /* ---------------- webhooks ---------------- */

  /** Signature v3 base: `${method}${uri}${body}${timestamp}` (HubSpot spec). */
  webhookSignatureBase(delivery: Pick<HubSpotWebhookDelivery, 'method' | 'uri' | 'rawBody' | 'timestamp'>): string {
    return `${delivery.method}${delivery.uri}${delivery.rawBody}${delivery.timestamp}`;
  }

  /** Compute the expected v3 signature (hex HMAC-SHA256 of the base). */
  webhookSignatureV3(clientSecret: string, delivery: Pick<HubSpotWebhookDelivery, 'method' | 'uri' | 'rawBody' | 'timestamp'>): string {
    return hmacSha256(clientSecret, this.webhookSignatureBase(delivery));
  }

  /**
   * Verify a delivery: v3 signature (timing-safe) + 5-minute freshness
   * window. The v2 sha256 signature is accepted only when v3 is absent.
   */
  verifyWebhook(clientSecret: string, delivery: HubSpotWebhookDelivery, opts: { maxAgeMs?: number; now?: number } = {}): { ok: boolean; reason?: string } {
    const now = opts.now ?? Date.now();
    const ts = Number(delivery.timestamp);
    if (!Number.isFinite(ts)) return { ok: false, reason: 'bad timestamp' };
    const age = now - ts * 1000;
    const maxAge = opts.maxAgeMs ?? 5 * 60_000;
    if (age > maxAge) return { ok: false, reason: `timestamp too old (${age}ms)` };
    if (age < -maxAge) return { ok: false, reason: `timestamp in future (${age}ms)` };
    if (delivery.signatureV3 !== undefined) {
      const expected = this.webhookSignatureV3(clientSecret, delivery);
      if (delivery.signatureV3.length === 0) return { ok: false, reason: 'missing v3 signature' };
      if (!safeEqual(expected, delivery.signatureV3)) return { ok: false, reason: 'v3 signature mismatch' };
      return { ok: true };
    }
    // legacy v2: plain sha256 of secret+body (no timestamp) — documented legacy
    const expectedV2 = sha256Legacy(clientSecret, delivery.rawBody);
    if (delivery.signatureV2 === undefined || !safeEqual(expectedV2, delivery.signatureV2)) {
      return { ok: false, reason: 'v2 signature mismatch' };
    }
    return { ok: true };
  }

  /** Parse (after verification) the webhook body into typed events. */
  parseWebhook(rawBody: string): HubSpotWebhookBatch {
    let json: unknown;
    try {
      json = JSON.parse(rawBody) as unknown;
    } catch {
      throw new ConnectorValidationError('hubspot webhook body is not valid JSON', 'hubspot', [{ path: 'body', message: 'unparseable' }]);
    }
    if (!Array.isArray(json)) {
      throw new ConnectorValidationError('hubspot webhook body must be an array of events', 'hubspot', [{ path: 'body', message: 'not an array' }]);
    }
    return { events: json.map((e) => parseHubSpotPayload(HubSpotWebhookEventSchema, e, 'webhook event')) };
  }
}

/** Legacy v2 signature: hex sha256(secret + body) — no timestamp binding. */
function sha256Legacy(secret: string, body: string): string {
  return sha256(`${secret}${body}`);
}
