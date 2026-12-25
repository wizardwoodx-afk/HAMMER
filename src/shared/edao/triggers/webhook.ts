/**
 * triggers/webhook.ts — External webhook endpoints for trigger ingress.
 *
 * Webhook triggers let OUTSIDE systems spawn agents: an HTTP callback
 * (relayed by the API layer into `ingress`) carries a JSON payload which
 * is authenticated against a per-endpoint secret and screened by DSL
 * preconditions before any trigger rule sees it.
 *
 * Security rules enforced here:
 *   - Secrets are stored ONLY as {@link shortHash} digests. The clear
 *     secret never survives `register` — not in the endpoint record, not
 *     in ingress records, not in list output.
 *   - Ingress rejects in a fixed order with stable reason codes:
 *     `unknown_endpoint` → `bad_secret` → `invalid_payload` →
 *     `precondition_failed`.
 *   - Preconditions are condition-DSL expressions evaluated over a
 *     `{ payload }` context; every one of them must evaluate true.
 *   - Every attempt — accepted or rejected — is recorded with the
 *     injected clock's timestamp and a `whk_` id for audit.
 */

import type { Iso8601, PrefixedId } from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq, shortHash } from '../core';
import { evaluateCondition } from './dsl-eval';
import { parseExpression } from './dsl-parser';

/** -----------------------------------------------------------------------
 * Endpoint records
 * --------------------------------------------------------------------- */

/** Input for registering one webhook endpoint. */
export interface WebhookEndpointInput {
  /** Lowercase slug the outside world posts to (`deploy-hook`). */
  readonly slug: string;
  /** Shared secret; stored hashed only. Null = unauthenticated endpoint. */
  readonly secret: string | null;
  /** DSL preconditions over `{ payload }`; all must evaluate true. */
  readonly preconditions: readonly string[];
  /** Human description (dashboard + audit). */
  readonly description: string;
  /** Owning tenant. */
  readonly tenantId: string;
  /** Operator who registered the endpoint. */
  readonly createdBy: string;
}

/** One registered endpoint (secrets are hash-only, never clear). */
export interface WebhookEndpoint {
  readonly endpointId: PrefixedId;
  readonly slug: string;
  readonly secretHash: string | null;
  readonly preconditions: readonly string[];
  readonly description: string;
  readonly tenantId: string;
  readonly createdBy: string;
  readonly createdAt: Iso8601;
  /** Total ingress attempts seen by this endpoint. */
  ingressCount: number;
  /** Clock time of the last attempt, or null when none yet. */
  lastIngressAt: Iso8601 | null;
}

/** One normalized ingress attempt (accepted or rejected). */
export interface WebhookIngressRecord {
  readonly recordId: PrefixedId;
  readonly endpointSlug: string;
  readonly accepted: boolean;
  readonly reason: WebhookIngressReject | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly ingressedAt: Iso8601;
}

/** Stable reason codes for a rejected ingress. */
export type WebhookIngressReject =
  | 'unknown_endpoint'
  | 'bad_secret'
  | 'invalid_payload'
  | 'precondition_failed';

/** Outcome of one ingress attempt. */
export interface WebhookIngressResult {
  /** True when the payload passed every gate. */
  readonly ok: boolean;
  /** Reject reason code, or null when accepted. */
  readonly reason: WebhookIngressReject | null;
  /** The endpoint when the slug resolved, else null. */
  readonly endpoint: WebhookEndpoint | null;
  /** The audit record (always present — even rejects are recorded). */
  readonly record: WebhookIngressRecord | null;
}

/** Aggregate endpoint statistics. */
export interface WebhookStats {
  readonly endpoints: number;
  readonly totalIngress: number;
  readonly accepted: number;
  readonly rejectedByReason: Readonly<Record<string, number>>;
}

/** Cap on the retained audit trail (older records drop off first). */
const RECORD_CAPACITY = 500;

/** Minimum length for a webhook secret (symmetric shared secrets). */
const MIN_SECRET_LENGTH = 6;

/** -----------------------------------------------------------------------
 * WebhookEndpoints — the registry + ingress gate
 * --------------------------------------------------------------------- */

/**
 * Registry of webhook endpoints with a clock-driven, fully deterministic
 * ingress pipeline. Owns no bus: the rules service publishes the
 * `webhook.ingressed` event so the audit trail stays in one journal.
 */
export class WebhookEndpoints {
  private readonly endpoints = new Map<string, WebhookEndpoint>();
  private readonly records: WebhookIngressRecord[] = [];
  private readonly rejectCounts: Record<string, number> = {
    unknown_endpoint: 0,
    bad_secret: 0,
    invalid_payload: 0,
    precondition_failed: 0,
  };
  private acceptedCount = 0;

  constructor(private readonly clock: { now(): Iso8601 }) {}

  /** -------------------------------------------------------------------
   * Registration
   * ----------------------------------------------------------------- */

  /**
   * Register (or replace) an endpoint. Validates the slug format,
   * requires a meaningful secret when one is given, and rejects
   * preconditions that do not compile. The secret is hashed immediately.
   */
  register(input: WebhookEndpointInput): WebhookEndpoint {
    const problems = this.validateInput(input);
    if (problems.length > 0) {
      throw new EdaoError('EDAO_INVALID', `invalid webhook endpoint '${input.slug}': ${problems[0] ?? 'invalid input'}`, { problems });
    }
    const endpoint: WebhookEndpoint = {
      endpointId: newId('webhook', nextSeq()),
      slug: input.slug,
      secretHash: input.secret === null ? null : shortHash(input.secret),
      preconditions: Object.freeze([...input.preconditions]),
      description: input.description,
      tenantId: input.tenantId,
      createdBy: input.createdBy,
      createdAt: this.clock.now(),
      ingressCount: 0,
      lastIngressAt: null,
    };
    const existing = this.endpoints.get(input.slug);
    // Endpoint counters are live mutable fields (the interface declares
    // them non-readonly and `ingress` bumps them), so the stored record must
    // NOT be frozen — only the preconditions array is immutable.
    if (existing !== undefined) {
      endpoint.ingressCount = existing.ingressCount;
      endpoint.lastIngressAt = existing.lastIngressAt;
    }
    this.endpoints.set(input.slug, endpoint);
    return endpoint;
  }

  /** Validation rules for endpoint registration. */
  private validateInput(input: WebhookEndpointInput): string[] {
    const problems: string[] = [];
    if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(input.slug)) {
      problems.push('slug must be 3-64 chars of lowercase letters, digits and dashes');
    }
    if (input.secret !== null && input.secret.length < MIN_SECRET_LENGTH) {
      problems.push(`secret must be at least ${MIN_SECRET_LENGTH} characters (or null for an open endpoint)`);
    }
    if (input.description.trim().length < 3) {
      problems.push('description must be at least 3 characters');
    }
    if (input.tenantId.trim().length === 0) {
      problems.push('tenantId must not be empty');
    }
    if (input.createdBy.trim().length === 0) {
      problems.push('createdBy must not be empty');
    }
    input.preconditions.forEach((precondition, index) => {
      const parsed = parseExpression(precondition);
      if (!parsed.ok) {
        const first = parsed.errors[0]?.message ?? 'parse error';
        problems.push(`precondition ${index + 1} does not compile: ${first}`);
      }
    });
    return problems;
  }

  /** Look up one endpoint by slug (frozen record, or null). */
  bySlug(slug: string): WebhookEndpoint | null {
    return this.endpoints.get(slug) ?? null;
  }

  /** All endpoints in registration order. */
  list(): readonly WebhookEndpoint[] {
    return [...this.endpoints.values()];
  }

  /** -------------------------------------------------------------------
   * Ingress
   * ----------------------------------------------------------------- */

  /**
   * Run one ingress attempt through the fixed gate order:
   * unknown endpoint → bad secret → invalid payload → preconditions.
   * Every attempt is recorded and counted.
   */
  ingress(slug: string, payload: unknown, secret: string | null): WebhookIngressResult {
    const endpoint = this.endpoints.get(slug) ?? null;
    if (endpoint === null) {
      return this.reject(slug, payload, 'unknown_endpoint', null);
    }
    if (endpoint.secretHash !== null) {
      if (secret === null || shortHash(secret) !== endpoint.secretHash) {
        return this.reject(slug, payload, 'bad_secret', endpoint);
      }
    }
    if (!isPlainRecord(payload)) {
      return this.reject(slug, payload, 'invalid_payload', endpoint);
    }
    for (const precondition of endpoint.preconditions) {
      const evaluation = evaluateCondition(precondition, { payload });
      if (!evaluation.value) {
        return this.reject(slug, payload, 'precondition_failed', endpoint);
      }
    }
    return this.accept(endpoint, payload);
  }

  /** Record + count a rejection. */
  private reject(
    slug: string,
    payload: unknown,
    reason: WebhookIngressReject,
    endpoint: WebhookEndpoint | null,
  ): WebhookIngressResult {
    this.rejectCounts[reason] = (this.rejectCounts[reason] ?? 0) + 1;
    if (endpoint !== null) {
      endpoint.ingressCount += 1;
      endpoint.lastIngressAt = this.clock.now();
    }
    const record: WebhookIngressRecord = {
      recordId: newId('webhook', nextSeq()),
      endpointSlug: slug,
      accepted: false,
      reason,
      payload: normalizePayload(payload),
      ingressedAt: this.clock.now(),
    };
    this.records.push(record);
    if (this.records.length > RECORD_CAPACITY) this.records.shift();
    return { ok: false, reason, endpoint, record };
  }

  /** Record + count an accepted ingress. */
  private accept(endpoint: WebhookEndpoint, payload: unknown): WebhookIngressResult {
    this.acceptedCount += 1;
    endpoint.ingressCount += 1;
    endpoint.lastIngressAt = this.clock.now();
    const record: WebhookIngressRecord = {
      recordId: newId('webhook', nextSeq()),
      endpointSlug: endpoint.slug,
      accepted: true,
      reason: null,
      payload: normalizePayload(payload),
      ingressedAt: this.clock.now(),
    };
    this.records.push(record);
    if (this.records.length > RECORD_CAPACITY) this.records.shift();
    return { ok: true, reason: null, endpoint, record };
  }

  /** -------------------------------------------------------------------
  * Audit trail + stats
  * ----------------------------------------------------------------- */

  /** Recent ingress records, newest first (optionally filtered by slug). */
  recordsSince(limit: number, slug?: string): readonly WebhookIngressRecord[] {
    const filtered = slug === undefined
      ? this.records
      : this.records.filter((record) => record.endpointSlug === slug);
    return filtered.slice(-limit).reverse();
  }

  /** Aggregate counters over endpoints and ingress outcomes. */
  stats(): WebhookStats {
    return {
      endpoints: this.endpoints.size,
      totalIngress: this.acceptedCount
        + this.rejectCounts.unknown_endpoint
        + this.rejectCounts.bad_secret
        + this.rejectCounts.invalid_payload
        + this.rejectCounts.precondition_failed,
      accepted: this.acceptedCount,
      rejectedByReason: { ...this.rejectCounts },
    };
  }

  /**
   * Verify a secret against an endpoint's stored hash (exposed for the
   * API layer's signature checks; constant-shape result either way).
   */
  verifySecret(slug: string, secret: string | null): boolean {
    const endpoint = this.endpoints.get(slug);
    if (endpoint === undefined) return false;
    if (endpoint.secretHash === null) return true;
    return secret !== null && shortHash(secret) === endpoint.secretHash;
  }
}

/** Is `value` a plain JSON-style object (not array, not null)? */
function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Defensive shallow copy + freeze of the payload for the audit trail. */
function normalizePayload(payload: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainRecord(payload)) return Object.freeze({});
  return Object.freeze({ ...(payload as Readonly<Record<string, unknown>>) });
}

/** Factory matching the house service pattern. */
export function createWebhookEndpoints(deps: { readonly clock: { now(): Iso8601 } }): WebhookEndpoints {
  return new WebhookEndpoints(deps.clock);
}
