/**
 * GitHub webhook specs: HMAC x-hub-signature-256 validation through the core
 * WebhookTransport (sign = "sha256=" + hex HMAC of the raw body), fail-closed
 * rejection paths (missing/malformed/wrong signatures), typed event parsing
 * (issues / issue_comment / pull_request / push / ping), and the connector's
 * receiveWebhook fan-out into record changes.
 */
import { describe, expect, it } from 'vitest';
import { GithubConnector } from '../../../src/connectors/personal/github/index.js';
import { GithubHttpClient } from '../../../src/connectors/personal/github/client.js';
import {
  GithubWebhookReceiver,
  signGithubWebhook,
  type GithubWebhookEvent,
} from '../../../src/connectors/personal/github/webhooks.js';
import { issueRecordId, prRecordId } from '../../../src/connectors/personal/github/mappers.js';
import { dataHarness, FakeDataHttp, waitFor } from './helpers.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { webhookSignature } from '../../../src/connectors/core/connection/transports.js';

const SECRET = 'whsec-spec-1';
const REPO = 'acme/rsirals';

/** A webhook issue payload. */
function issuesPayload(action = 'opened'): string {
  return JSON.stringify({
    action,
    repository: { full_name: REPO },
    issue: {
      id: 1005,
      number: 5,
      title: 'Fix the loop',
      body: 'The loop is broken',
      state: 'open',
      locked: false,
      labels: [{ name: 'bug', color: 'ff0000', description: null }],
      assignees: [],
      user: { login: 'octocat', avatar_url: null, html_url: null },
      html_url: `https://github.com/${REPO}/issues/5`,
      comments: 0,
      created_at: '2026-02-06T08:00:00Z',
      updated_at: '2026-02-06T08:00:00Z',
      closed_at: null,
    },
  });
}

/** A pull_request webhook payload. */
function prPayload(action = 'opened'): string {
  return JSON.stringify({
    action,
    repository: { full_name: REPO },
    pull_request: {
      id: 2007,
      number: 7,
      title: 'Add the engine',
      body: 'engine body',
      state: 'open',
      draft: false,
      merged: false,
      mergeable: true,
      user: { login: 'octocat', avatar_url: null, html_url: null },
      head: { ref: 'feature-x', sha: 'abc123', repo: { full_name: REPO } },
      base: { ref: 'main', sha: 'def456', repo: { full_name: REPO } },
      html_url: `https://github.com/${REPO}/pull/7`,
      created_at: '2026-02-06T08:00:00Z',
      updated_at: '2026-02-06T08:00:00Z',
      merged_at: null,
      requested_reviewers: [],
    },
  });
}

/** Deliver one signed body. */
function deliver(body: string, signature: string): { headers: Record<string, string>; body: string } {
  return { headers: { 'x-github-event': 'issues', 'x-hub-signature-256': signature, 'content-type': 'application/json' }, body };
}

describe('GitHub webhook HMAC validation', () => {
  it('signs bodies exactly like GitHub (sha256= + hex HMAC)', () => {
    const signed = signGithubWebhook(SECRET, issuesPayload());
    expect(signed).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signed).toBe(`sha256=${webhookSignature(SECRET, issuesPayload())}`);
    // different secret → different signature
    expect(signGithubWebhook('other', issuesPayload())).not.toBe(signed);
  });

  it('accepts a correctly signed delivery and dispatches the parsed event', async () => {
    const body = issuesPayload();
    const events: GithubWebhookEvent[] = [];
    const receiver = new GithubWebhookReceiver({
      secret: SECRET,
      onEvent: (event) => events.push(event),
    });
    const outcome = receiver.receive(deliver(body, signGithubWebhook(SECRET, body)));
    expect(outcome.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('issues');
    if (events[0]!.kind === 'issues') {
      expect(events[0]!.action).toBe('opened');
      expect(events[0]!.repoFullName).toBe(REPO);
      expect(events[0]!.issue.number).toBe(5);
    }
    expect(receiver.stats()).toMatchObject({ accepted: 1, rejected: 0 });
  });

  it('rejects wrong signatures (fail-closed)', () => {
    const body = issuesPayload();
    const receiver = new GithubWebhookReceiver({ secret: SECRET, onEvent: () => undefined });
    const outcome = receiver.receive(deliver(body, signGithubWebhook('wrong-secret', body)));
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain('signature mismatch');
    expect(receiver.stats().rejected).toBe(1);
    expect(receiver.stats().lastRejection).toContain('signature mismatch');
  });

  it('rejects missing and malformed signature headers', () => {
    const body = issuesPayload();
    const rejections: string[] = [];
    const receiver = new GithubWebhookReceiver({ secret: SECRET, onEvent: () => undefined, onRejected: (_d, reason) => rejections.push(reason) });

    // missing header
    const missing = receiver.receive({ headers: { 'x-github-event': 'issues' }, body });
    expect(missing.ok).toBe(false);
    expect(missing.reason).toContain('missing x-hub-signature-256');

    // malformed header (not sha256 hex)
    const malformed = receiver.receive(deliver(body, 'sha256=not-hex'));
    expect(malformed.ok).toBe(false);
    expect(malformed.reason).toContain('malformed signature header');

    // header case-insensitive lookup
    const body2 = prPayload();
    const caseInsensitive = receiver.receive({
      headers: { 'X-Hub-Signature-256': signGithubWebhook(SECRET, body2) },
      body: body2,
    });
    expect(caseInsensitive.ok).toBe(true);
    expect(rejections).toEqual(['missing x-hub-signature-256', 'malformed signature header']);
  });

  it('parses issue_comment, push and ping payloads into typed events', () => {
    const receiver = new GithubWebhookReceiver({ secret: SECRET, onEvent: () => undefined });

    const commentBody = JSON.stringify({
      action: 'created',
      repository: { full_name: REPO },
      issue: { id: 1, number: 5, title: 't', body: null, state: 'open', locked: false, labels: [], assignees: [], user: null, html_url: 'u', comments: 0, created_at: '2026-02-06T08:00:00Z', updated_at: '2026-02-06T08:00:00Z', closed_at: null },
      comment: { body: 'nice work', user: { login: 'reviewer' } },
    });
    const commentFrame = receiver.parseFrame({ data: commentBody, at: 0 });
    expect(commentFrame.kind).toBe('issue_comment');
    if (commentFrame.kind === 'issue_comment') {
      expect(commentFrame.commentBody).toBe('nice work');
      expect(commentFrame.commentAuthor).toBe('reviewer');
      expect(commentFrame.issue.number).toBe(5);
    }

    const pushBody = JSON.stringify({ repository: { full_name: REPO }, pusher: { name: 'octocat' }, ref: 'refs/heads/main', commits: [{ id: 'c1' }, { id: 'c2' }] });
    const pushFrame = receiver.parseFrame({ data: pushBody, at: 0 });
    expect(pushFrame.kind).toBe('push');
    if (pushFrame.kind === 'push') {
      expect(pushFrame.pusher).toBe('octocat');
      expect(pushFrame.ref).toBe('refs/heads/main');
      expect(pushFrame.commits).toEqual(['c1', 'c2']);
    }

    const pingFrame = receiver.parseFrame({ data: JSON.stringify({ zen: 'Design for failure.', repository: { full_name: REPO } }), at: 0 });
    expect(pingFrame.kind).toBe('ping');
    if (pingFrame.kind === 'ping') {
      expect(pingFrame.repoFullName).toBe(REPO);
    }
  });

  it('throws typed errors on non-JSON and unsupported payloads', () => {
    const receiver = new GithubWebhookReceiver({ secret: SECRET, onEvent: () => undefined });
    expect(() => receiver.parseFrame({ data: 'not json', at: 0 })).toThrow(ConnectorValidationError);
    expect(() => receiver.parseFrame({ data: JSON.stringify({ hello: 'world' }), at: 0 })).toThrow(/unsupported/);
  });

  it('fans valid deliveries into connector record changes and tracks stats', async () => {
    const http = new FakeDataHttp();
    http.stub('GET', '/user', { login: 'octocat', name: null, avatar_url: null });
    http.stub('GET', '/notifications', []);
    const harness = dataHarness('github', { defaultRepo: REPO, webhookSecret: SECRET });
    const connector = new GithubConnector(harness.ctx, {
      client: new GithubHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    await connector.connect();

    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    expect(connector.webhookStats()).toBeNull();

    const issueBody = issuesPayload('opened');
    expect(connector.receiveWebhook(deliver(issueBody, signGithubWebhook(SECRET, issueBody)))).toBe(true);
    const prBody = prPayload('synchronize');
    expect(connector.receiveWebhook(deliver(prBody, signGithubWebhook(SECRET, prBody)))).toBe(true);
    // tampered body under a valid signature for other bytes → rejected
    expect(connector.receiveWebhook(deliver(prBody.replace('engine', 'engine2'), signGithubWebhook(SECRET, prBody)))).toBe(false);

    await waitFor(() => received.length >= 2);
    expect(received).toContainEqual({ change: 'created', id: issueRecordId(REPO, 5) });
    expect(received).toContainEqual({ change: 'updated', id: prRecordId(REPO, 7) });
    const stats = connector.webhookStats();
    expect(stats).toMatchObject({ accepted: 2, rejected: 1 });
    expect(stats!.lastRejection).toContain('signature mismatch');
  });
});
