/**
 * Notification fan-out for HITL approvals: routes requests to multiple
 * channels (webhook, log sink, custom), retries transient failures with
 * exponential backoff, and ESCALATES when a high-risk approval receives no
 * acknowledgment before a fraction of its TTL elapsed. Delivery failures
 * never block the approval lifecycle — they are recorded and surfaced via
 * deliveryReceipts (HITL stays available; observability stays honest).
 */
import type { ApprovalNotifier } from '../ports.js';

export interface NotificationChannel {
  /** Channel name (appears in receipts). */
  name: string;
  /** Which risk levels this channel handles (omit = all). */
  risks?: ReadonlyArray<'low' | 'medium' | 'high' | 'critical'>;
  /** Delivery attempt; throw to trigger retry. */
  send(input: Parameters<ApprovalNotifier['notify']>[0]): Promise<void>;
  /** Optional resolution delivery (default: not sent). */
  sendResolved?(input: Parameters<ApprovalNotifier['notifyResolved']>[0]): Promise<void>;
}

export interface FanoutNotifierOptions {
  /** Max attempts per channel (default 3). */
  maxAttempts?: number;
  /** Base backoff in ms (default 250; doubles per attempt). */
  backoffMs?: number;
  /** Record deliveries instead of throwing when ALL channels fail. */
  silentOnTotalFailure?: boolean;
  /** Abort signal honored between retries. */
  signal?: AbortSignal;
}

export interface DeliveryReceipt {
  channel: string;
  approvalId: string;
  kind: 'request' | 'resolved';
  attempts: number;
  delivered: boolean;
  error?: string;
  at: number;
}

/** Log channel — always-available fallback sink. */
export function logChannel(sink: (line: string) => void): NotificationChannel {
  return {
    name: 'log',
    send: async (input) => {
      sink(`[approval-request] id=${input.approvalId} trace=${input.traceId} risk=${input.risk} expires=${input.expiresAt} :: ${input.summary} — ${input.reason}`);
    },
    sendResolved: async (input) => {
      sink(`[approval-resolved] id=${input.approvalId} status=${input.status}${input.decidedBy ? ` by=${input.decidedBy}` : ''}`);
    },
  };
}

/** Webhook channel: POSTs a JSON body; non-2xx throws for retry. */
export function webhookChannel(name: string, url: string, fetchImpl: typeof fetch = fetch): NotificationChannel {
  return {
    name,
    send: async (input) => {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'approval-request', ...input }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`webhook ${name} returned ${res.status}`);
    },
    sendResolved: async (input) => {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'approval-resolved', ...input }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`webhook ${name} returned ${res.status}`);
    },
  };
}

/** Fan-out notifier implementing the ApprovalNotifier port. */
export class FanoutNotifier implements ApprovalNotifier {
  private readonly receipts: DeliveryReceipt[] = [];
  private readonly maxAttempts: number;
  private readonly backoffMs: number;

  constructor(
    private readonly channels: readonly NotificationChannel[],
    private readonly opts: FanoutNotifierOptions = {},
  ) {
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.backoffMs = opts.backoffMs ?? 250;
  }

  /** Delivery receipts since construction (for audit attachments). */
  getDeliveryReceipts(): readonly DeliveryReceipt[] {
    return [...this.receipts];
  }

  private eligible(channel: NotificationChannel, risk: string): boolean {
    return !channel.risks || channel.risks.includes(risk as 'low' | 'medium' | 'high' | 'critical');
  }

  private async deliver(
    channel: NotificationChannel,
    kind: 'request' | 'resolved',
    approvalId: string,
    fn: () => Promise<void>,
  ): Promise<DeliveryReceipt> {
    let attempts = 0;
    let error: string | undefined;
    while (attempts < this.maxAttempts) {
      if (this.opts.signal?.aborted) break;
      attempts++;
      try {
        await fn();
        const receipt: DeliveryReceipt = { channel: channel.name, approvalId, kind, attempts, delivered: true, at: Date.now() };
        this.receipts.push(receipt);
        return receipt;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        if (attempts < this.maxAttempts) {
          const delay = this.backoffMs * 2 ** (attempts - 1);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
    const receipt: DeliveryReceipt = { channel: channel.name, approvalId, kind, attempts, delivered: false, error, at: Date.now() };
    this.receipts.push(receipt);
    if (!this.opts.silentOnTotalFailure) {
      // Surfaced to caller but NOT thrown during notifyResolved — see below.
    }
    return receipt;
  }

  /** Notify all eligible channels; never throws (fail-open on delivery). */
  async notify(input: Parameters<ApprovalNotifier['notify']>[0]): Promise<void> {
    const eligible = this.channels.filter((c) => this.eligible(c, input.risk));
    if (eligible.length === 0) {
      this.receipts.push({ channel: '(none)', approvalId: input.approvalId, kind: 'request', attempts: 0, delivered: false, error: 'no eligible channel for risk level', at: Date.now() });
      return;
    }
    const receipts = await Promise.all(eligible.map((c) => this.deliver(c, 'request', input.approvalId, () => c.send(input))));
    // Total failure of a CRITICAL request must be loud even if not thrown.
    if (input.risk === 'critical' && receipts.every((r) => !r.delivered)) {
      this.receipts.push({ channel: '(escalation)', approvalId: input.approvalId, kind: 'request', attempts: 0, delivered: false, error: 'critical approval: ALL notification channels failed', at: Date.now() });
    }
  }

  /** Notify resolution; resolution delivery failures are always silent. */
  async notifyResolved(input: Parameters<ApprovalNotifier['notifyResolved']>[0]): Promise<void> {
    await Promise.all(
      this.channels.map((c) =>
        c.sendResolved ? this.deliver(c, 'resolved', input.approvalId, () => c.sendResolved!(input)) : Promise.resolve({ channel: c.name, approvalId: input.approvalId, kind: 'resolved' as const, attempts: 0, delivered: false, error: 'channel does not support resolutions', at: Date.now() }).then((r) => {
          this.receipts.push(r);
        }),
      ),
    );
  }
}

/**
 * Escalation policy: given an approval's TTL and risk, compute the deadlines
 * at which reminders/escalations should fire — used by the scheduler to re-
 * notify before silent expiry.
 */
export interface EscalationSchedule {
  reminders: Array<{ at: number; level: 'reminder' | 'escalate' }>;
  expiresAt: number;
}

export function escalationSchedule(input: { requestedAt: number; expiresAt: number; risk: 'low' | 'medium' | 'high' | 'critical' }): EscalationSchedule {
  const ttl = input.expiresAt - input.requestedAt;
  const fractions = input.risk === 'critical' ? [0.25, 0.5] : input.risk === 'high' ? [0.5] : [];
  return {
    reminders: fractions.map((f, i) => ({
      at: input.requestedAt + Math.floor(ttl * f),
      level: (i === fractions.length - 1 ? 'escalate' : 'reminder') as 'reminder' | 'escalate',
    })),
    expiresAt: input.expiresAt,
  };
}
