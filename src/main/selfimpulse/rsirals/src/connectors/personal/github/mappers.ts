/**
 * GitHub → NormalizedRecord mapping: issues/PRs → 'ticket' records (with a
 * pullRequest flag in fields), repositories → 'doc' records, notifications →
 * 'note' records. Record ids are prefixed to disambiguate the surface:
 * `issue/<owner/repo>/<n>`, `pr/<owner/repo>/<n>`, `repo/<owner/repo>`,
 * `notification/<id>`.
 */
import type { GithubIssue, GithubNotification, GithubPullRequest, GithubRepo, GithubUser } from './client.js';
import { NormalizedRecordSchema, type NormalizedRecord, type RecordActor } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** GitHub record kinds. */
export const GITHUB_KINDS: readonly NormalizedRecord['kind'][] = ['ticket', 'doc', 'note'];

/** Canonical record id for an issue. */
export function issueRecordId(fullName: string, number: number): string {
  return `issue/${fullName}/${number}`;
}

/** Canonical record id for a PR. */
export function prRecordId(fullName: string, number: number): string {
  return `pr/${fullName}/${number}`;
}

/** Canonical record id for a repo. */
export function repoRecordId(fullName: string): string {
  return `repo/${fullName}`;
}

/** Canonical record id for a notification. */
export function notificationRecordId(id: string): string {
  return `notification/${id}`;
}

/** User → RecordActor. */
export function actorOf(user: GithubUser | null): RecordActor | null {
  if (user === null) return null;
  return { platformUserId: user.login, displayName: user.login, email: null };
}

/** Map an issue into a ticket record. */
export function mapGithubIssue(issue: GithubIssue, fullName: string, platform = 'github'): NormalizedRecord {
  const isPr = issue.pullRequest !== undefined;
  const record: NormalizedRecord = {
    id: isPr ? prRecordId(fullName, issue.number) : issueRecordId(fullName, issue.number),
    platform,
    kind: 'ticket',
    title: issue.title,
    description: issue.body ?? '',
    status: issue.state === 'closed' ? 'done' : 'open',
    priority: 'none',
    assignees: issue.assignees.map((u) => ({ platformUserId: u.login, displayName: u.login, email: null })),
    reporter: actorOf(issue.user),
    labels: issue.labels.map((l) => l.name),
    parentId: repoRecordId(fullName),
    url: issue.htmlUrl,
    attachments: [],
    timing: null,
    createdAt: Date.parse(issue.createdAt) || 0,
    updatedAt: Date.parse(issue.updatedAt) || 0,
    deletedAt: null,
    version: 1,
    fields: {
      number: issue.number,
      repoFullName: fullName,
      isPullRequest: isPr,
      state: issue.state,
      locked: issue.locked,
      commentCount: issue.comments,
      closedAt: issue.closedAt !== null ? Date.parse(issue.closedAt) || null : null,
      ...(issue.pullRequest !== undefined ? { prMergedAt: issue.pullRequest.mergedAt !== null ? Date.parse(issue.pullRequest.mergedAt) || null : null } : {}),
    },
  };
  return validated(record, 'github', 'issue');
}

/** Map a PR into a ticket record (with PR-specific fields). */
export function mapGithubPullRequest(pr: GithubPullRequest, fullName: string, platform = 'github'): NormalizedRecord {
  const record: NormalizedRecord = {
    id: prRecordId(fullName, pr.number),
    platform,
    kind: 'ticket',
    title: pr.title,
    description: pr.body ?? '',
    status: pr.merged ? 'done' : pr.state === 'closed' ? 'cancelled' : 'in-progress',
    priority: 'none',
    assignees: pr.requestedReviewers.map((u) => ({ platformUserId: u.login, displayName: u.login, email: null })),
    reporter: actorOf(pr.user),
    labels: [pr.head.ref, ...(pr.draft ? ['draft'] : [])],
    parentId: repoRecordId(fullName),
    url: pr.htmlUrl,
    attachments: [],
    timing: null,
    createdAt: Date.parse(pr.createdAt) || 0,
    updatedAt: Date.parse(pr.updatedAt) || 0,
    deletedAt: null,
    version: 1,
    fields: {
      number: pr.number,
      repoFullName: fullName,
      isPullRequest: true,
      state: pr.state,
      locked: false,
      commentCount: 0,
      closedAt: pr.mergedAt !== null ? Date.parse(pr.mergedAt) || null : null,
      draft: pr.draft,
      merged: pr.merged,
      mergeable: pr.mergeable,
      headRef: pr.head.ref,
      headSha: pr.head.sha,
      baseRef: pr.base.ref,
      reviewers: pr.requestedReviewers.map((u) => u.login),
    },
  };
  return validated(record, 'github', 'pullRequest');
}

/** Map a repository into a doc record. */
export function mapGithubRepo(repo: GithubRepo, platform = 'github'): NormalizedRecord {
  const record: NormalizedRecord = {
    id: repoRecordId(repo.fullName),
    platform,
    kind: 'doc',
    title: repo.fullName,
    description: repo.description ?? '',
    status: 'open',
    priority: 'none',
    assignees: [{ platformUserId: repo.owner.login, displayName: repo.owner.login, email: null }],
    reporter: null,
    labels: [repo.language ?? 'unknown', repo.private ? 'private' : 'public'],
    parentId: null,
    url: repo.htmlUrl,
    attachments: [],
    timing: null,
    createdAt: 0,
    updatedAt: Date.parse(repo.pushedAt ?? repo.updatedAt ?? '') || 0,
    deletedAt: null,
    version: 1,
    fields: {
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
      stars: repo.stars,
      forks: repo.forks,
      openIssues: repo.openIssues,
      cloneUrl: repo.cloneUrl,
      owner: repo.owner.login,
    },
  };
  return validated(record, 'github', 'repo');
}

/** Map a notification into a note record. */
export function mapGithubNotification(notification: GithubNotification, platform = 'github'): NormalizedRecord {
  const record: NormalizedRecord = {
    id: notificationRecordId(notification.id),
    platform,
    kind: 'note',
    title: notification.subject.title,
    description: notification.reason,
    status: notification.unread ? 'open' : 'done',
    priority: 'none',
    assignees: [],
    reporter: null,
    labels: [notification.reason, notification.subject.type],
    parentId: repoRecordId(notification.repository.fullName),
    url: notification.repository.htmlUrl,
    attachments: [],
    timing: null,
    createdAt: Date.parse(notification.updatedAt) || 0,
    updatedAt: Date.parse(notification.updatedAt) || 0,
    deletedAt: null,
    version: 1,
    fields: {
      notificationId: notification.id,
      repoFullName: notification.repository.fullName,
      subjectType: notification.subject.type,
      reason: notification.reason,
      unread: notification.unread,
      lastReadAt: notification.lastReadAt !== null ? Date.parse(notification.lastReadAt) || null : null,
    },
  };
  return validated(record, 'github', 'notification');
}

/** Parse a github record id into its surface parts. */
export function parseGithubRecordId(id: string): { surface: 'issue' | 'pr' | 'repo' | 'notification'; fullName: string; number: number | null } | null {
  const m = /^(issue|pr|repo|notification)\/(.+)$/.exec(id);
  if (m === null) return null;
  const surface = m[1] as 'issue' | 'pr' | 'repo' | 'notification';
  if (surface === 'issue' || surface === 'pr') {
    const parts = m[2]!.split('/');
    const number = Number(parts.pop());
    return { surface, fullName: parts.join('/'), number: Number.isFinite(number) ? number : null };
  }
  return { surface, fullName: m[2]!, number: null };
}

/** Validate + return a mapped record. */
function validated(record: NormalizedRecord, platform: string, what: string): NormalizedRecord {
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod(platform, parsed.error);
  }
  void what;
  return parsed.data;
}
