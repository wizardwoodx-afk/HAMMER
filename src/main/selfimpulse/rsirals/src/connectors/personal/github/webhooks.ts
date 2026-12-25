/**
 * GitHub webhooks: HMAC x-hub-signature-256 validation via the core webhook
 * transport (signature = "sha256=" + hex HMAC of the raw body), event payload
 * parsing (issues / issue_comment / pull_request / push), and mapping onto
 * record changes handed to the connector's watcher fan-out. Fail-closed:
 * invalid or missing signatures are rejected and surfaced for audit.
 */
import { WebhookTransport, webhookSignature, type TransportFrame } from '../../core/connection/transports.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { parseIssue, parsePullRequest, type GithubIssue, type GithubPullRequest } from './client.js';

/** A GitHub webhook delivery (raw HTTP shape). */
export interface GithubWebhookDelivery {
  headers: Readonly<Record<string, string>>;
  /** Raw body bytes as received (validate BEFORE parsing). */
  body: string;
}

/** Parsed webhook event (GitHub's event taxonomy, connector-relevant subset). */
export type GithubWebhookEvent =
  | { kind: 'issues'; action: string; repoFullName: string; issue: GithubIssue }
  | { kind: 'issue_comment'; action: string; repoFullName: string; issue: GithubIssue; commentBody: string; commentAuthor: string }
  | { kind: 'pull_request'; action: string; repoFullName: string; pullRequest: GithubPullRequest }
  | { kind: 'push'; repoFullName: string; pusher: string; ref: string; commits: string[] }
  | { kind: 'ping'; repoFullName: string | null };

/** Verification outcome for audit. */
export interface VerificationOutcome {
  ok: boolean;
  reason?: string;
}

/** Options. */
export interface GithubWebhookReceiverOptions {
  /** Webhook secret (configured on the GitHub App). */
  secret: string;
  /** Validated deliveries dispatch here (already parsed). */
  onEvent: (event: GithubWebhookEvent, delivery: { headers: Record<string, string>; at: number }) => void;
  /** Rejected deliveries (signature failures) reported for audit. */
  onRejected?: (delivery: { body: string; headers: Record<string, string>; at: number }, reason: string) => void;
  now?: () => number;
}

/**
 * GithubWebhookReceiver — validates x-hub-signature-256 (HMAC-SHA256 over the
 * raw body, hex-prefixed "sha256=<hex>") using the core WebhookTransport,
 * then parses the event + repo headers into typed webhook events.
 */
export class GithubWebhookReceiver {
  private readonly transport: WebhookTransport;
  private readonly opts: GithubWebhookReceiverOptions;
  private readonly now: () => number;

  /** Accepted deliveries (tests + audit). */
  readonly accepted: number[] = [];
  /** Rejected deliveries with reasons. */
  readonly rejections: Array<{ reason: string; at: number }> = [];

  constructor(opts: GithubWebhookReceiverOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.transport = new WebhookTransport({
      platform: 'github',
      secret: opts.secret,
      clock: { now: this.now, sleep: async () => undefined },
      onFrame: (frame) => this.dispatch(frame),
      onRejected: (delivery, reason) => {
        this.rejections.push({ reason, at: this.now() });
        opts.onRejected?.({ body: delivery.body, headers: delivery.headers as Record<string, string>, at: delivery.at }, reason);
      },
    });
  }

  /**
   * Process one delivery: verify the signature (fail-closed) then dispatch
   * the parsed event. Returns the verification outcome.
   */
  receive(delivery: GithubWebhookDelivery): VerificationOutcome {
    const signatureHeader = headerOf(delivery.headers, 'x-hub-signature-256');
    if (signatureHeader === null) {
      this.rejections.push({ reason: 'missing x-hub-signature-256', at: this.now() });
      this.opts.onRejected?.({ body: delivery.body, headers: { ...delivery.headers }, at: this.now() }, 'missing x-hub-signature-256');
      return { ok: false, reason: 'missing x-hub-signature-256' };
    }
    if (!/^sha256=[0-9a-f]{64}$/.test(signatureHeader)) {
      this.rejections.push({ reason: 'malformed signature header', at: this.now() });
      this.opts.onRejected?.({ body: delivery.body, headers: { ...delivery.headers }, at: this.now() }, 'malformed signature header');
      return { ok: false, reason: 'malformed signature header' };
    }
    const signature = signatureHeader.slice('sha256='.length);
    const accepted = this.transport.receive({
      body: delivery.body,
      signature,
      timestamp: undefined, // GitHub does not timestamp signatures; no replay window here
      headers: { ...delivery.headers },
    });
    if (accepted) {
      this.accepted.push(this.now());
    }
    return { ok: accepted, ...(accepted ? {} : { reason: 'signature mismatch' }) };
  }

  /** Parse + dispatch one validated frame. */
  private dispatch(frame: TransportFrame): void {
    const parsed = this.parseFrame(frame);
    this.opts.onEvent(parsed, { headers: {}, at: frame.at });
  }

  /** Parse a validated body into a typed event (throws typed error on garbage). */
  parseFrame(frame: TransportFrame): GithubWebhookEvent {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(frame.data) as Record<string, unknown>;
    } catch {
      throw new ConnectorValidationError('github webhook body is not JSON', 'github', [
        { path: 'body', message: 'invalid JSON' },
      ]);
    }
    return parseGithubWebhookEvent(payload);
  }

  /** Transport stats. */
  stats(): { accepted: number; rejected: number; lastRejection: string | null } {
    return { accepted: this.accepted.length, rejected: this.rejections.length, lastRejection: this.rejections.at(-1)?.reason ?? null };
  }
}

/** Parse a GitHub webhook payload into the typed event union. */
export function parseGithubWebhookEvent(payload: Record<string, unknown>): GithubWebhookEvent {
  const repo = (payload['repository'] ?? {}) as Record<string, unknown>;
  const repoFullName = String(repo['full_name'] ?? '');
  const action = String(payload['action'] ?? '');
  if (typeof payload['issue'] === 'object' && payload['issue'] !== null && payload['pull_request'] === undefined && !('pull_request' in (payload['issue'] as object))) {
    const issue = parseIssue(payload['issue'] as Record<string, unknown>);
    const comment = payload['comment'] as Record<string, unknown> | undefined;
    if (comment !== undefined && comment !== null && typeof comment === 'object') {
      const user = (comment['user'] ?? {}) as Record<string, unknown>;
      return {
        kind: 'issue_comment',
        action,
        repoFullName,
        issue,
        commentBody: String(comment['body'] ?? ''),
        commentAuthor: String(user['login'] ?? ''),
      };
    }
    return { kind: 'issues', action, repoFullName, issue };
  }
  if (typeof payload['pull_request'] === 'object' && payload['pull_request'] !== null) {
    return {
      kind: 'pull_request',
      action,
      repoFullName,
      pullRequest: parsePullRequest(payload['pull_request'] as Record<string, unknown>),
    };
  }
  if (typeof payload['pusher'] === 'object' && payload['pusher'] !== null) {
    const pusher = (payload['pusher'] as Record<string, unknown>);
    const commits = Array.isArray(payload['commits']) ? (payload['commits'] as Array<Record<string, unknown>>) : [];
    return {
      kind: 'push',
      repoFullName,
      pusher: String(pusher['name'] ?? ''),
      ref: String(payload['ref'] ?? ''),
      commits: commits.map((c) => String(c['id'] ?? '')),
    };
  }
  if (payload['zen'] !== undefined) {
    return { kind: 'ping', repoFullName: repoFullName.length > 0 ? repoFullName : null };
  }
  if (typeof payload['issue'] === 'object' && payload['issue'] !== null) {
    // issue that IS a PR stub (has pull_request member)
    return { kind: 'issues', action, repoFullName, issue: parseIssue(payload['issue'] as Record<string, unknown>) };
  }
  throw new ConnectorValidationError('unsupported github webhook payload', 'github', [
    { path: 'payload', message: 'no issue/pull_request/pusher/zen member' },
  ]);
}

/** Case-insensitive header lookup. */
function headerOf(headers: Readonly<Record<string, string>>, name: string): string | null {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return null;
}

/** Sign a body exactly like GitHub does (tests + local replay). */
export function signGithubWebhook(secret: string, body: string): string {
  return `sha256=${webhookSignature(secret, body)}`;
}
