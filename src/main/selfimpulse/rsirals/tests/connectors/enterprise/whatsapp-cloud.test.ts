/**
 * WhatsApp Business Platform connector (REQUIRED coverage): the 24-hour
 * customer-service window — free-form sends allowed inside, hard-rejected
 * outside (approved templates are the only deliverable), blockOutsideWindow
 * semantics — template sends with components + pricing categories, signed
 * status webhooks (sent/delivered/read/failed + Cloud API error codes)
 * driving business metrics and delivery updates, the hub.challenge
 * handshake + X-Hub-Signature-256 verification, and media upload/download.
 */
import { describe, expect, it } from 'vitest';
import { WhatsAppCloudConnector, inboundToNormalized } from '../../../src/connectors/enterprise/whatsapp-cloud/connector.js';
import { CustomerServiceWindow } from '../../../src/connectors/enterprise/whatsapp-cloud/window.js';
import { whatsappErrorLabel } from '../../../src/connectors/enterprise/whatsapp-cloud/schemas.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  phoneNumberId: '111111111111111',
  wabaId: '999999999999999',
  appSecret: 'whatsapp-app-secret',
  verifyToken: 'verify-token',
  apiVersion: 'v21.0',
};

const USER = '4915112345678'; // wa_id of the customer
const DAY_MS = 24 * 3_600_000;

function whatsappFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  http.route('GET', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/phone_numbers`, () => ({
    json: { data: [{ id: CONFIG.phoneNumberId, display_phone_number: '49 30 12345678', verified_name: 'Acme Support', quality_rating: 'GREEN' }] },
  }));
  http.stub('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/messages`, { messaging_product: 'whatsapp', contacts: [{ wa_id: USER }], messages: [{ id: 'wamid.out-1' }] });
  const clock = opts.clock ?? new ManualClock(1_700_000_000_000);
  const base = connectorHarness('whatsapp-cloud', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const connector = new WhatsAppCloudConnector(base.ctx);
  return { connector, http, clock, events: base.events, safety: base.safety };
}

/** Build a signed webhook body + signature pair. */
function webhookBody(payload: unknown, fx: { connector: WhatsAppCloudConnector; clock: ManualClock }): { rawBody: string; signature: string } {
  const rawBody = JSON.stringify(payload);
  return { rawBody, signature: fx.connector.api.webhookSignature(rawBody) };
}

/** An inbound-message webhook payload (opens the 24h window for USER). */
function inboundWebhook(text: string, id = 'wamid.in-1'): Record<string, unknown> {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: CONFIG.wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '49 30 12345678', phone_number_id: CONFIG.phoneNumberId },
              contacts: [{ wa_id: USER, profile: { name: 'Karl' } }],
              messages: [{ from: USER, id, timestamp: '1700000000', type: 'text', text: { body: text } }],
              statuses: [],
            },
          },
        ],
      },
    ],
  };
}

describe('CustomerServiceWindow — 24h window routing', () => {
  it('routes free-form inside the window and templates after it closes', () => {
    const clock = new ManualClock(1_700_000_000_000);
    const window = new CustomerServiceWindow({ windowMs: DAY_MS, blockOutsideWindow: false, now: clock.now });
    // no inbound ever → template mode
    expect(window.route(USER)).toEqual({ mode: 'template', reason: 'no-inbound-ever' });
    window.recordInbound(USER, clock.now());
    const open = window.route(USER, clock.now() + 60_000);
    if (open.mode !== 'free-form') throw new Error(`expected free-form, got ${open.mode}`);
    expect(open.remainingMs).toBe(DAY_MS - 60_000);
    expect(open.windowClosesAt).toBe(clock.now() + DAY_MS);
    // 24h + 1s later the window is shut → template mode
    expect(window.route(USER, clock.now() + DAY_MS + 1_000)).toEqual({ mode: 'template', reason: 'window-closed' });
    expect(window.isWindowOpen(USER, clock.now() + DAY_MS + 1_000)).toBe(false);
    expect(window.remainingMs(USER, clock.now() + DAY_MS + 1_000)).toBe(0);
  });

  it('blocks instead of templating when blockOutsideWindow is set', () => {
    const window = new CustomerServiceWindow({ windowMs: DAY_MS, blockOutsideWindow: true, now: () => 1_700_000_000_000 });
    expect(window.route(USER)).toEqual({ mode: 'blocked', reason: 'no-inbound-and-blocked' });
    window.recordInbound(USER, 1_700_000_000_000);
    expect(window.route(USER, 1_700_000_000_000 + DAY_MS + 1)).toEqual({ mode: 'blocked', reason: 'window-closed-and-blocked' });
    expect(() => window.assertFreeFormAllowed(USER, 1_700_000_000_000 + DAY_MS + 1)).toThrow(ConnectorValidationError);
  });

  it('tracks per-conversation counters and prunes long-closed conversations', () => {
    const clock = new ManualClock(1_700_000_000_000);
    const window = new CustomerServiceWindow({ windowMs: DAY_MS, blockOutsideWindow: false, now: clock.now });
    window.recordInbound(USER, clock.now());
    window.recordOutbound(USER, 'free-form');
    window.recordOutbound(USER, 'free-form');
    window.recordOutbound(USER, 'template');
    const snapshot = window.snapshot(USER)!;
    expect(snapshot.freeFormSends).toBe(2);
    expect(snapshot.templateSends).toBe(1);
    expect(window.size).toBe(1);
    clock.advance(DAY_MS + 8 * DAY_MS);
    expect(window.prune()).toBe(1);
    expect(window.size).toBe(0);
  });
});

describe('WhatsAppCloudConnector — window-enforced outbound', () => {
  it('rejects free-form sends outside the window (template hint in the error)', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    await expect(
      fx.connector.sendMessage({ channelId: USER, text: 'cold outreach', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toMatchObject({ details: { issues: [{ path: 'window' }] } });
    expect(fx.connector.businessMetrics().sent).toBe(0); // nothing left the process
    expect(fx.http.callCount('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/messages`)).toBe(0);
  });

  it('hard-blocks sends when blockOutsideWindow is configured', async () => {
    const fx = whatsappFixture({ config: { blockOutsideWindow: true } });
    await fx.connector.connect();
    await expect(
      fx.connector.sendMessage({ channelId: USER, text: 'blocked', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toMatchObject({ details: { issues: [{ path: 'window', message: 'no-inbound-and-blocked' }] } });
  });

  it('sends free-form text once the user opened the window (inbound webhook)', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    const { rawBody, signature } = webhookBody(inboundWebhook('hello, my order is broken'), fx);
    const inbound = await fx.connector.handleWebhook(rawBody, signature);
    expect(inbound.ok).toBe(true);
    expect(inbound.messages.length).toBe(1);
    expect(inbound.messages[0]!.text).toBe('hello, my order is broken');
    expect(fx.connector.serviceWindow.isWindowOpen(USER)).toBe(true); // window opened
    expect(fx.events.some((e) => e.type === 'message.received')).toBe(true);

    const result = await fx.connector.sendMessage({ channelId: USER, text: 'we are on it', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    expect(result.messageId).toBe('wamid.out-1');
    const body = fx.http.lastBody('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/messages`) as Record<string, unknown>;
    expect(body['to']).toBe(USER);
    expect(body['type']).toBe('text');
    expect((body['text'] as Record<string, unknown>)['body']).toBe('we are on it');
    // closing the window again flips the route to template-only
    fx.clock.advance(DAY_MS + 1_000);
    await expect(
      fx.connector.sendMessage({ channelId: USER, text: 'too late', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toThrow(ConnectorValidationError);
  });

  it('sends approved templates outside the window with components + pricing category', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    const result = await fx.connector.sendTemplateMessage(USER, {
      name: 'order_update',
      language: 'en_US',
      pricingCategory: 'utility',
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'ORDER-17' }] }],
    });
    expect(result.messageId).toBe('wamid.out-1');
    const body = fx.http.lastBody('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/messages`) as Record<string, unknown>;
    expect(body['type']).toBe('template');
    const template = body['template'] as Record<string, unknown>;
    expect(template['name']).toBe('order_update');
    expect((template['language'] as Record<string, unknown>)['code']).toBe('en_US');
    expect(template['components']).toEqual([{ type: 'body', parameters: [{ type: 'text', text: 'ORDER-17' }] }]);
    expect(fx.connector.businessMetrics().sendsByPricingCategory['utility']).toBe(1);
  });
});

describe('WhatsAppCloudConnector — status webhooks + metrics', () => {
  function statusWebhook(id: string, status: string, errors: Array<Record<string, unknown>> = [], pricing: Record<string, unknown> | null = null): Record<string, unknown> {
    return {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: CONFIG.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '49 30 12345678', phone_number_id: CONFIG.phoneNumberId },
                contacts: [],
                messages: [],
                statuses: [{ id, status, timestamp: '1700000005', recipient_id: USER, conversation: null, pricing, errors }],
              },
            },
          ],
        },
      ],
    };
  }

  it('applies delivered/read/failed statuses: delivery updates + failure error codes', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    // an outbound message to track
    await fx.connector.sendTemplateMessage(USER, { name: 'receipt' });
    const id = 'wamid.out-1';

    const delivered = webhookBody(statusWebhook(id, 'delivered'), fx);
    await fx.connector.handleWebhook(delivered.rawBody, delivered.signature);
    expect(fx.connector.businessMetrics().delivered).toBe(1);

    const read = webhookBody(statusWebhook(id, 'read'), fx);
    await fx.connector.handleWebhook(read.rawBody, read.signature);
    expect(fx.connector.businessMetrics().read).toBe(1);

    const failed = webhookBody(statusWebhook(id, 'failed', [{ code: 131047, title: 'Re-engagement message', message: null }]), fx);
    const failedResult = await fx.connector.handleWebhook(failed.rawBody, failed.signature);
    expect(failedResult.ok).toBe(true);
    const metrics = fx.connector.businessMetrics();
    expect(metrics.failed).toBe(1);
    expect(metrics.failuresByCode['131047']).toBe(1);
    expect(whatsappErrorLabel(131047)).toContain('24h customer service window closed');
    expect(whatsappErrorLabel(999999)).toContain('unknown Cloud API error code');
    const health = await fx.connector.health();
    expect(health.status).toBe('degraded'); // failures degrade health
  });

  it('counts pricing categories surfacing on status webhooks', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    const sent = webhookBody(statusWebhook('wamid.out-9', 'sent', [], { billable: true, pricing_model: 'CBP', category: 'marketing' }), fx);
    await fx.connector.handleWebhook(sent.rawBody, sent.signature);
    const metrics = fx.connector.businessMetrics();
    expect(metrics.sendsByPricingCategory['marketing']).toBe(1);
    expect(metrics.sent).toBe(1); // the 'sent' status itself is counted once
  });

  it('rejects webhook deliveries with a bad X-Hub-Signature-256 (fail-closed)', async () => {
    const fx = whatsappFixture();
    await fx.connector.connect();
    const { rawBody } = webhookBody(inboundWebhook('tampered?'), fx);
    const result = await fx.connector.handleWebhook(rawBody, 'sha256=' + '0'.repeat(64));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('signature mismatch');
    expect(result.messages.length).toBe(0);
  });

  it('answers the hub.challenge verification handshake', () => {
    const fx = whatsappFixture();
    expect(fx.connector.handleVerification({ 'hub.mode': 'subscribe', 'hub.verify_token': CONFIG.verifyToken, 'hub.challenge': '42' })).toEqual({ status: 200, body: '42' });
    expect(fx.connector.handleVerification({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong' }).status).toBe(403);
    expect(fx.connector.handleVerification({ 'hub.mode': 'not-subscribe' }).status).toBe(400);
  });
});

describe('WhatsAppCloudConnector — templates + media', () => {
  it('lists WABA templates with a status filter and submits new ones', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/phone_numbers`, () => ({ json: { data: [] } }));
    http.route('GET', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/message_templates`, (req) => ({
      json: {
        data: [{ id: 'tpl-1', name: 'order_update', status: 'APPROVED', category: 'UTILITY', language: 'en_US', components: [], rejected_reason: null }],
        paging: { next: null, cursors: null },
      },
      headers: {},
    }));
    http.stub('POST', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/message_templates`, { id: 'tpl-2', status: 'PENDING' });
    const fx = whatsappFixture({ http });
    await fx.connector.connect();
    const templates = await fx.connector.api.listTemplates({ status: 'APPROVED' });
    expect(templates[0]!.name).toBe('order_update');
    expect(http.recorded('GET', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/message_templates`)[0]!.query['status']).toBe('APPROVED');
    const submitted = await fx.connector.api.submitTemplate({ name: 'invoice_ready', category: 'UTILITY', language: 'de_DE', components: [{ type: 'body', parameters: [] }] });
    expect(submitted).toEqual({ id: 'tpl-2', status: 'PENDING' });
  });

  it('uploads media as base64 and downloads via the raw download port', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', `/${CONFIG.apiVersion}/${CONFIG.wabaId}/phone_numbers`, () => ({ json: { data: [] } }));
    http.stub('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/media`, { id: 'media-1', mime_type: 'image/jpeg', sha256: null, file_size: 4, messaging_product: 'whatsapp', url: null });
    http.route('GET', `/${CONFIG.apiVersion}/media-1`, () => ({
      json: { id: 'media-1', mime_type: 'image/jpeg', sha256: 'abc', file_size: 4, messaging_product: 'whatsapp', url: 'https://download.test/media-1' },
    }));
    // the raw download port hits the absolute media URL (no api base)
    http.route('GET', '/media-1', () => ({ json: null, text: 'raw-media-bytes' }));
    const fx = whatsappFixture({ http });
    await fx.connector.connect();
    const uploaded = await fx.connector.api.uploadMedia({ type: 'image', bytes: new Uint8Array([1, 2, 3, 4]), filename: 'proof.jpg' });
    expect(uploaded.id).toBe('media-1');
    const uploadBody = http.lastBody('POST', `/${CONFIG.apiVersion}/${CONFIG.phoneNumberId}/media`) as Record<string, unknown>;
    expect(uploadBody['messaging_product']).toBe('whatsapp');
    expect(uploadBody['type']).toBe('image');
    const media = await fx.connector.api.getMedia('media-1');
    expect(media.url).toBe('https://download.test/media-1');
    const bytes = await fx.connector.api.downloadMedia(media);
    expect(new TextDecoder().decode(bytes)).toBe('raw-media-bytes');
  });

  it('maps inbound media/reaction messages into normalized envelopes', () => {
    const image = inboundToNormalized(USER, 'Karl', { from: USER, id: 'wamid.in-2', timestamp: '1700000000', type: 'image', text: null, image: { id: 'media-9', mime_type: 'image/jpeg', caption: 'the damage' }, audio: null, video: null, document: null, interactive: null, reaction: null }, 1);
    expect(image.text).toBe('the damage');
    expect(image.attachments[0]!.kind).toBe('image');
    expect(image.attachments[0]!.id).toBe('media-9');
    const reaction = inboundToNormalized(USER, 'Karl', { from: USER, id: 'wamid.in-3', timestamp: '1700000000', type: 'reaction', text: null, image: null, audio: null, video: null, document: null, interactive: null, reaction: { message_id: 'wamid.out-1', emoji: '🙏' } }, 1);
    expect(reaction.text).toBe('[reacted 🙏]');
  });
});
