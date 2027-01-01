/**
 * WhatsApp Cloud API client (enterprise whatsapp-cloud): message send (text /
 * template with components), WABA management (phone numbers, template
 * list/submit), media upload/download, and webhook handling — signature
 * verification (X-Hub-Signature-256 = sha256=HMAC(appSecret, rawBody)) plus
 * the hub.challenge verification handshake. Pricing-category awareness rides
 * on send metadata + status webhooks (utility/marketing/authentication).
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';
import { hmacSha256, safeEqual, toBase64 } from '../../../core/utils/index.js';
import {
  WhatsAppInboundMessageSchema,
  WhatsAppMediaSchema,
  WhatsAppSendResponseSchema,
  WhatsAppStatusSchema,
  WhatsAppTemplateListSchema,
  WhatsAppWebhookBodySchema,
  parseWhatsAppPayload,
  type WhatsAppInboundMessage,
  type WhatsAppMedia,
  type WhatsAppSendResponse,
  type WhatsAppStatus,
  type WhatsAppTemplate,
} from './schemas.js';

/** Options for the client. */
export interface WhatsAppCloudClientOptions {
  http: EnterpriseHttpClient;
  phoneNumberId: string;
  wabaId: string;
  apiVersion: string;
  appSecret: string;
  verifyToken: string;
}

/** Parsed webhook result (messages + statuses separated). */
export interface ParsedWebhook {
  messages: Array<{ phoneNumberId: string; contact: { waId: string; name: string | null }; message: WhatsAppInboundMessage }>;
  statuses: WhatsAppStatus[];
}

/**
 * WhatsAppCloudApi — Cloud API + Business Management surface over the
 * enterprise HTTP port. All paths are /{version}/{resource} under the Graph
 * base; the phone number id routes Cloud traffic, the WABA id routes
 * management traffic.
 */
export class WhatsAppCloudApi {
  private readonly http: EnterpriseHttpClient;
  private readonly phoneNumberId: string;
  private readonly wabaId: string;
  private readonly apiVersion: string;
  private readonly appSecret: string;
  private readonly verifyToken: string;

  constructor(opts: WhatsAppCloudClientOptions) {
    this.http = opts.http;
    this.phoneNumberId = opts.phoneNumberId;
    this.wabaId = opts.wabaId;
    this.apiVersion = opts.apiVersion;
    this.appSecret = opts.appSecret;
    this.verifyToken = opts.verifyToken;
  }

  /* ---------------- outbound ---------------- */

  /** Send a free-form text message (must be inside the 24h window). */
  async sendText(to: string, body: string, opts: { previewUrl?: boolean; signal?: AbortSignal } = {}): Promise<WhatsAppSendResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/${this.apiVersion}/${encodeURIComponent(this.phoneNumberId)}/messages`,
      body: { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: opts.previewUrl ?? false, body } },
      signal: opts.signal,
      bucket: 'whatsapp:messages',
    });
    return parseWhatsAppPayload(WhatsAppSendResponseSchema, res.json, 'send response');
  }

  /** Send an approved template message (allowed outside the window). */
  async sendTemplate(
    to: string,
    template: { name: string; language: string; components?: Array<Record<string, unknown>> },
    opts: { signal?: AbortSignal } = {},
  ): Promise<WhatsAppSendResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/${this.apiVersion}/${encodeURIComponent(this.phoneNumberId)}/messages`,
      body: {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: template.name,
          language: { code: template.language },
          ...(template.components !== undefined && template.components.length > 0 ? { components: template.components } : {}),
        },
      },
      signal: opts.signal,
      bucket: 'whatsapp:messages',
    });
    return parseWhatsAppPayload(WhatsAppSendResponseSchema, res.json, 'send response');
  }

  /** Send an interactive reply (buttons/lists). */
  async sendInteractive(to: string, interactive: Record<string, unknown>, opts: { signal?: AbortSignal } = {}): Promise<WhatsAppSendResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/${this.apiVersion}/${encodeURIComponent(this.phoneNumberId)}/messages`,
      body: { messaging_product: 'whatsapp', to, type: 'interactive', interactive },
      signal: opts.signal,
      bucket: 'whatsapp:messages',
    });
    return parseWhatsAppPayload(WhatsAppSendResponseSchema, res.json, 'send response');
  }

  /* ---------------- WABA management ---------------- */

  /** List templates (status filter optional). */
  async listTemplates(opts: { status?: WhatsAppTemplate['status'] | null; limit?: number; signal?: AbortSignal } = {}): Promise<WhatsAppTemplate[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/${this.apiVersion}/${encodeURIComponent(this.wabaId)}/message_templates`,
      query: {
        limit: opts.limit ?? 100,
        ...(opts.status ? { status: opts.status } : {}),
      },
      signal: opts.signal,
      bucket: 'whatsapp:templates',
    });
    const parsed = parseWhatsAppPayload(WhatsAppTemplateListSchema, res.json, 'template list');
    return parsed.data;
  }

  /** Submit a template for approval (Business Management API). */
  async submitTemplate(input: {
    name: string;
    category: WhatsAppTemplate['category'];
    language: string;
    components: ReadonlyArray<Record<string, unknown>>;
    signal?: AbortSignal;
  }): Promise<{ id: string; status: string }> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/${this.apiVersion}/${encodeURIComponent(this.wabaId)}/message_templates`,
      body: { name: input.name, category: input.category, language: input.language, components: [...input.components] },
      signal: input.signal,
      bucket: 'whatsapp:templates',
    });
    const json = res.json as { id?: unknown; status?: unknown } | null;
    if (json === null || typeof json.id !== 'string') {
      throw new ConnectorValidationError('whatsapp template submit response missing id', 'whatsapp-cloud', [{ path: 'id', message: 'missing' }]);
    }
    return { id: json.id, status: typeof json.status === 'string' ? json.status : 'PENDING' };
  }

  /** Delete a template (by name — Graph quirk: name, not id). */
  async deleteTemplate(name: string, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path: `/${this.apiVersion}/${encodeURIComponent(this.wabaId)}/message_templates`,
      query: { name },
      signal,
      bucket: 'whatsapp:templates',
    });
  }

  /** List the WABA's phone numbers (management). */
  async listPhoneNumbers(signal?: AbortSignal): Promise<Array<{ id: string; displayPhoneNumber: string; verifiedName: string | null; qualityRating: string | null }>> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/${this.apiVersion}/${encodeURIComponent(this.wabaId)}/phone_numbers`,
      query: { fields: 'id,display_phone_number,verified_name,quality_rating' },
      signal,
      bucket: 'whatsapp:phoneNumbers',
    });
    const json = res.json as { data?: Array<{ id: string; display_phone_number: string; verified_name: string | null; quality_rating: string | null }> } | null;
    return (json?.data ?? []).map((p) => ({ id: p.id, displayPhoneNumber: p.display_phone_number, verifiedName: p.verified_name ?? null, qualityRating: p.quality_rating ?? null }));
  }

  /* ---------------- media ---------------- */

  /** Upload media (multipart-style JSON: Cloud API accepts {messaging_product, type, ...}). */
  async uploadMedia(input: { type: 'image' | 'audio' | 'video' | 'document'; bytes: Uint8Array; filename?: string }, signal?: AbortSignal): Promise<WhatsAppMedia> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/${this.apiVersion}/${encodeURIComponent(this.phoneNumberId)}/media`,
      body: {
        messaging_product: 'whatsapp',
        type: input.type,
        ...(input.filename ? { filename: input.filename } : {}),
        // Cloud API production accepts multipart/form-data; the JSON port
        // carries the base64 payload for port injection (tests) and the
        // fetch adapter serializes it back.
        data: toBase64(input.bytes),
      },
      signal,
      bucket: 'whatsapp:media',
    });
    return parseWhatsAppPayload(WhatsAppMediaSchema, res.json, 'media');
  }

  /** Get media metadata (id → download URL is time-limited). */
  async getMedia(mediaId: string, signal?: AbortSignal): Promise<WhatsAppMedia> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/${this.apiVersion}/${encodeURIComponent(mediaId)}`,
      query: { fields: 'id,mime_type,sha256,file_size,messaging_product,url' },
      signal,
      bucket: 'whatsapp:media',
    });
    return parseWhatsAppPayload(WhatsAppMediaSchema, res.json, 'media');
  }

  /** Download media bytes via the client's raw download port. */
  async downloadMedia(media: WhatsAppMedia, signal?: AbortSignal): Promise<Uint8Array> {
    if (media.url === null) {
      throw new ConnectorPlatformError('whatsapp media carries no url (fetch metadata first)', 'whatsapp-cloud', { platformCode: 'no_media_url' });
    }
    const res = await this.http.download({ method: 'GET', path: '/', absoluteUrl: media.url, signal, bucket: 'whatsapp:media.download' });
    return res.bytes;
  }

  /** Raw Graph call (connector extension methods: deletes, media edges...). */
  async rawCall(req: { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string | number | boolean | undefined>; body?: unknown; signal?: AbortSignal; bucket?: string }): Promise<unknown> {
    const res = await this.http.request<unknown>({
      method: req.method,
      path: req.path,
      query: req.query,
      body: req.body,
      signal: req.signal,
      bucket: req.bucket,
    });
    return res.json;
  }

  /* ---------------- webhooks ---------------- */

  /** Compute the expected X-Hub-Signature-256 header (sha256=<hex hmac>). */
  webhookSignature(rawBody: string): string {
    return `sha256=${hmacSha256(this.appSecret, rawBody)}`;
  }

  /** Timing-safe verification of a webhook delivery. */
  verifyWebhook(rawBody: string, signature: string): { ok: boolean; reason?: string } {
    if (signature.length === 0) return { ok: false, reason: 'missing signature' };
    const expected = this.webhookSignature(rawBody);
    if (!safeEqual(expected, signature)) return { ok: false, reason: 'signature mismatch' };
    return { ok: true };
  }

  /** GET verification handshake: mode=subscribe + token echo → challenge. */
  handleVerification(query: Readonly<Record<string, string>>): { status: number; body: string } {
    if (query['hub.mode'] !== 'subscribe') return { status: 400, body: 'hub.mode must be subscribe' };
    if (query['hub.verify_token'] !== this.verifyToken) return { status: 403, body: 'verify token mismatch' };
    const challenge = query['hub.challenge'] ?? '';
    return { status: 200, body: challenge };
  }

  /** Parse a webhook body into messages + statuses (after signature ok). */
  parseWebhook(raw: unknown): ParsedWebhook {
    const body = parseWhatsAppPayload(WhatsAppWebhookBodySchema, raw, 'webhook body');
    const messages: ParsedWebhook['messages'] = [];
    const statuses: WhatsAppStatus[] = [];
    for (const entry of body.entry) {
      for (const change of entry.changes) {
        for (const message of change.value.messages) {
          messages.push({
            phoneNumberId: change.value.metadata.phone_number_id,
            contact: { waId: message.from, name: change.value.contacts.find((c) => c.wa_id === message.from)?.profile.name ?? null },
            message: parseWhatsAppPayload(WhatsAppInboundMessageSchema, message, 'inbound message'),
          });
        }
        for (const status of change.value.statuses) {
          statuses.push(parseWhatsAppPayload(WhatsAppStatusSchema, status, 'status'));
        }
      }
    }
    return { messages, statuses };
  }
}
