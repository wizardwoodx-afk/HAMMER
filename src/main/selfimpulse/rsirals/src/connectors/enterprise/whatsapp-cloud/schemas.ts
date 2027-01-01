/**
 * WhatsApp Business Platform (Cloud API) schemas (enterprise connector):
 * message payloads (text/template/interactive), status webhooks with error
 * codes, media descriptors, template payloads, business metrics and the
 * connector config. Fail-closed mapping per connectors conventions.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseWhatsAppPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`whatsapp-cloud ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** WhatsApp Cloud connector config. */
export const WhatsAppCloudConfigSchema = z.object({
  /** Phone number id (Cloud API routes on this). */
  phoneNumberId: z.string().min(1),
  /** WhatsApp Business Account id (WABA management + templates). */
  wabaId: z.string().min(1),
  /** App secret for webhook signature verification (X-Hub-Signature-256). */
  appSecret: z.string().min(1),
  /** Webhook verify token (hub.verify_token echo). */
  verifyToken: z.string().min(1),
  /** Graph API base + version. */
  apiBase: z.string().default('https://graph.facebook.com'),
  apiVersion: z.string().default('v21.0'),
  /** 24h customer-service window length (ms). */
  serviceWindowMs: z.number().int().positive().default(24 * 3_600_000),
  /** Block outbound entirely once the window closed (true) or force templates (false). */
  blockOutsideWindow: z.boolean().default(false),
  /** Default language for template sends. */
  defaultTemplateLanguage: z.string().default('en_US'),
  maxMessageLength: z.number().int().positive().default(4096),
});
export type WhatsAppCloudConfig = z.infer<typeof WhatsAppCloudConfigSchema>;

/* ------------------------------------------------------------------ */
/* Outbound message payloads                                           */
/* ------------------------------------------------------------------ */

/** Text message body. */
export const WhatsAppTextMessageSchema = z.object({
  messaging_product: z.literal('whatsapp'),
  to: z.string().min(1),
  type: z.literal('text'),
  text: z.object({ preview_url: z.boolean().default(false), body: z.string().min(1) }),
});
export type WhatsAppTextMessage = z.infer<typeof WhatsAppTextMessageSchema>;

/** Template component shapes (header/body/footer params). */
export const WhatsAppTemplateComponentSchema = z.object({
  type: z.enum(['header', 'body', 'footer', 'button']),
  parameters: z
    .array(z.union([z.object({ type: z.literal('text'), text: z.string() }), z.object({ type: z.literal('currency'), currency: z.object({ code: z.string(), amount_1000: z.number().int() }) }), z.object({ type: z.literal('date_time'), date_time: z.object({ fallback_value: z.string() }) })]))
    .default([]),
  sub_type: z.string().optional(),
  index: z.string().optional(),
});
export type WhatsAppTemplateComponent = z.infer<typeof WhatsAppTemplateComponentSchema>;

/** Template message body. */
export const WhatsAppTemplateMessageSchema = z.object({
  messaging_product: z.literal('whatsapp'),
  to: z.string().min(1),
  type: z.literal('template'),
  template: z.object({
    name: z.string().min(1),
    language: z.object({ code: z.string().min(2) }),
    components: z.array(WhatsAppTemplateComponentSchema).default([]),
  }),
});
export type WhatsAppTemplateMessage = z.infer<typeof WhatsAppTemplateMessageSchema>;

/** Send response. */
export const WhatsAppSendResponseSchema = z.object({
  messaging_product: z.literal('whatsapp'),
  contacts: z.array(z.object({ wa_id: z.string() })).default([]),
  messages: z.array(z.object({ id: z.string().min(1) })).min(1),
});
export type WhatsAppSendResponse = z.infer<typeof WhatsAppSendResponseSchema>;

/* ------------------------------------------------------------------ */
/* Templates (WABA management)                                          */
/* ------------------------------------------------------------------ */

/** One template payload. */
export const WhatsAppTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DELETED', 'LIMIT_EXCEEDED', 'FLAGGED']),
  category: z.enum(['UTILITY', 'MARKETING', 'AUTHENTICATION']),
  language: z.string(),
  components: z.array(z.record(z.string(), z.unknown())).default([]),
  rejected_reason: z.string().nullable().default(null),
});
export type WhatsAppTemplate = z.infer<typeof WhatsAppTemplateSchema>;

/** Templates list response ({ data: [...] }). */
export const WhatsAppTemplateListSchema = z.object({
  data: z.array(WhatsAppTemplateSchema).default([]),
  paging: z.object({ next: z.string().nullable().default(null), cursors: z.unknown().nullable().default(null) }).nullable().default(null),
});

/* ------------------------------------------------------------------ */
/* Inbound messages + status webhooks                                  */
/* ------------------------------------------------------------------ */

/** Inbound message value. */
export const WhatsAppInboundMessageSchema = z.object({
  from: z.string().min(1),
  id: z.string().min(1),
  timestamp: z.string().min(1),
  type: z.enum(['text', 'image', 'audio', 'video', 'document', 'location', 'contacts', 'interactive', 'template', 'reaction', 'unsupported']),
  text: z.object({ body: z.string() }).nullable().default(null),
  image: z.object({ id: z.string(), mime_type: z.string().default('image/jpeg'), caption: z.string().nullable().default(null) }).nullable().default(null),
  audio: z.object({ id: z.string(), mime_type: z.string().default('audio/ogg') }).nullable().default(null),
  video: z.object({ id: z.string(), mime_type: z.string().default('video/mp4') }).nullable().default(null),
  document: z.object({ id: z.string(), mime_type: z.string().default('application/pdf'), filename: z.string().nullable().default(null) }).nullable().default(null),
  interactive: z.unknown().nullable().default(null),
  reaction: z.object({ message_id: z.string(), emoji: z.string() }).nullable().default(null),
});
export type WhatsAppInboundMessage = z.infer<typeof WhatsAppInboundMessageSchema>;
/** One status entry. */
export const WhatsAppStatusSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['sent', 'delivered', 'read', 'failed', 'deleted']),
  timestamp: z.string().min(1),
  recipient_id: z.string().min(1),
  conversation: z
    .object({ id: z.string().nullable().default(null), origin: z.object({ type: z.string().nullable().default(null) }).nullable().default(null), pricing_model: z.string().nullable().default(null) })
    .nullable()
    .default(null),
  pricing: z
    .object({ billable: z.boolean().default(false), pricing_model: z.string().nullable().default(null), category: z.string().nullable().default(null) })
    .nullable()
    .default(null),
  errors: z.array(z.object({ code: z.number().int(), title: z.string(), message: z.string().nullable().default(null) })).default([]),
});
export type WhatsAppStatus = z.infer<typeof WhatsAppStatusSchema>;

/** Webhook change value (messages or statuses). */
export const WhatsAppChangeValueSchema = z.object({
  messaging_product: z.literal('whatsapp'),
  metadata: z.object({ display_phone_number: z.string(), phone_number_id: z.string() }),
  contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().nullable().default(null) }) })).default([]),
  messages: z.array(WhatsAppInboundMessageSchema).default([]),
  statuses: z.array(WhatsAppStatusSchema).default([]),
});

/** One webhook entry (per WABA). */
export const WhatsAppWebhookEntrySchema = z.object({
  id: z.string(),
  changes: z.array(z.object({ field: z.string(), value: WhatsAppChangeValueSchema })).default([]),
});

/** Full webhook body. */
export const WhatsAppWebhookBodySchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(WhatsAppWebhookEntrySchema).default([]),
});
export type WhatsAppWebhookBody = z.infer<typeof WhatsAppWebhookBodySchema>;

/* ------------------------------------------------------------------ */
/* Media                                                               */
/* ------------------------------------------------------------------ */

/** Media metadata payload. */
export const WhatsAppMediaSchema = z.object({
  id: z.string().min(1),
  mime_type: z.string().default('application/octet-stream'),
  sha256: z.string().nullable().default(null),
  file_size: z.number().int().nullable().default(null),
  messaging_product: z.literal('whatsapp'),
  url: z.string().nullable().default(null),
});
export type WhatsAppMedia = z.infer<typeof WhatsAppMediaSchema>;

/* ------------------------------------------------------------------ */
/* Error codes (Cloud API)                                             */
/* ------------------------------------------------------------------ */

/** Known Cloud API error codes → human labels (failures on statuses). */
export const WHATSAPP_ERROR_CODES: Readonly<Record<number, string>> = {
  131026: 'message undeletable — no message found or too old',
  131047: 're-engagement message — 24h customer service window closed',
  131048: 'incorrect recipient — opt-in mismatch',
  131049: 'template param count or format mismatch',
  132000: 'template param format invalid',
  131051: 'unsupported message type',
  470: 'error deleting message',
  131005: 'resource not found',
  131013: 'the phone number is not registered on the WABA',
  133016: 'media download error on the device',
};

/** Resolve an error code label (unknown codes → generic). */
export function whatsappErrorLabel(code: number): string {
  return WHATSAPP_ERROR_CODES[code] ?? 'unknown Cloud API error code';
}
