/**
 * GitHub App + Enterprise payload schemas (enterprise connector): app
 * installation resources, org repos/teams/members, branch protection,
 * Projects v2 GraphQL projections, rate-limit header snapshots, installation
 * event webhooks and the connector config. Fail-closed mapping.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Validate + throw helper. */
export function parseGitHubPayload<T extends z.ZodTypeAny>(schema: T, input: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod(`github-enterprise ${what}`, result.error);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

/** GitHub App / Enterprise connector config. */
export const GitHubEnterpriseConfigSchema = z.object({
  /** GitHub App id (JWT iss claim). */
  appId: z.number().int().positive(),
  /** App installation to operate as (multi-install: pass per-Api call). */
  installationId: z.number().int().positive().nullable().default(null),
  /** API base (github.com or Enterprise Server https://gh.acme.com/api/v3). */
  apiBase: z.string().default('https://api.github.com'),
  /** Org (or Enterprise org) the app is installed on. */
  org: z.string().min(1),
  /** Webhook secret (X-Hub-Signature-256 verification). */
  webhookSecret: z.string().min(1),
  /** Rate-limit budget: max fraction of the per-hour installation budget to use locally. */
  rateBudgetRatio: z.number().min(0.05).max(1).default(0.8),
  /** Per-run minimum calls to keep in reserve before shedding load. */
  rateReserve: z.number().int().min(0).default(50),
});
export type GitHubEnterpriseConfig = z.infer<typeof GitHubEnterpriseConfigSchema>;

/* ------------------------------------------------------------------ */
/* App + installations                                                 */
/* ------------------------------------------------------------------ */

/** App installation resource. */
export const GitHubInstallationSchema = z.object({
  id: z.number().int().positive(),
  account: z.object({ login: z.string().default(''), id: z.number().int().default(0), type: z.string().default('Organization') }).nullable().default(null),
  repository_selection: z.enum(['all', 'selected']).default('all'),
  events: z.array(z.string()).default([]),
  created_at: z.string().nullable().default(null),
  updated_at: z.string().nullable().default(null),
});
export type GitHubInstallation = z.infer<typeof GitHubInstallationSchema>;

/** Installation access-token response. */
export const GitHubInstallationTokenSchema = z.object({
  token: z.string().min(1),
  expires_at: z.string().min(1),
  permissions: z.record(z.string(), z.string()).default({}),
  repository_selection: z.enum(['all', 'selected']).default('all'),
});
export type GitHubInstallationToken = z.infer<typeof GitHubInstallationTokenSchema>;

/* ------------------------------------------------------------------ */
/* Org surface                                                         */
/* ------------------------------------------------------------------ */

/** Repository resource (subset). */
export const GitHubRepoSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  full_name: z.string().default(''),
  private: z.boolean().default(false),
  archived: z.boolean().default(false),
  default_branch: z.string().default('main'),
  html_url: z.string().nullable().default(null),
  updated_at: z.string().nullable().default(null),
  permissions: z.object({ admin: z.boolean().default(false), push: z.boolean().default(false), pull: z.boolean().default(true) }).nullable().default(null),
});
export type GitHubRepo = z.infer<typeof GitHubRepoSchema>;

/** Team resource. */
export const GitHubTeamSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().default(''),
  slug: z.string().default(''),
  description: z.string().nullable().default(null),
  privacy: z.enum(['secret', 'closed']).default('closed'),
  members_count: z.number().int().nullable().default(null),
});
export type GitHubTeam = z.infer<typeof GitHubTeamSchema>;

/** Org member resource. */
export const GitHubMemberSchema = z.object({
  login: z.string().min(1),
  id: z.number().int().positive(),
  site_admin: z.boolean().default(false),
  type: z.string().default('User'),
});
export type GitHubMember = z.infer<typeof GitHubMemberSchema>;

/** Issue resource (installation events + issue records). */
export const GitHubIssueSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string().default(''),
  body: z.string().nullable().default(null),
  state: z.enum(['open', 'closed']).default('open'),
  user: z.object({ login: z.string().default(''), id: z.number().int().default(0) }).nullable().default(null),
  labels: z.array(z.object({ name: z.string().default('') })).default([]),
  html_url: z.string().nullable().default(null),
  created_at: z.string().nullable().default(null),
  updated_at: z.string().nullable().default(null),
  closed_at: z.string().nullable().default(null),
});
export type GitHubIssue = z.infer<typeof GitHubIssueSchema>;

/** Branch protection rule (read surface). */
export const GitHubBranchProtectionSchema = z.object({
  url: z.string().nullable().default(null),
  required_status_checks: z
    .object({
      enforcement_level: z.enum(['off', 'non_admins', 'everyone']).default('off'),
      contexts: z.array(z.string()).default([]),
      checks: z.array(z.object({ context: z.string().default(''), app_id: z.number().int().nullable().default(null) })).default([]),
    })
    .nullable()
    .default(null),
  enforce_admins: z.object({ enabled: z.boolean().default(false) }).nullable().default(null),
  required_pull_request_reviews: z
    .object({
      dismiss_stale_reviews: z.boolean().default(false),
      require_code_owner_reviews: z.boolean().default(false),
      required_approving_review_count: z.number().int().default(0),
    })
    .nullable()
    .default(null),
  restrictions: z.unknown().nullable().default(null),
  allow_force_pushes: z.boolean().nullable().default(null),
  allow_deletions: z.boolean().nullable().default(null),
});
export type GitHubBranchProtection = z.infer<typeof GitHubBranchProtectionSchema>;

/* ------------------------------------------------------------------ */
/* Projects v2 (GraphQL projections)                                   */
/* ------------------------------------------------------------------ */

/** Projects v2 project (GraphQL projection). */
export const GitHubProjectV2Schema = z.object({
  id: z.string().min(1),
  number: z.number().int().positive(),
  title: z.string().default(''),
  closed: z.boolean().default(false),
  /** Total items (totalCount projection). */
  items: z.object({ totalCount: z.number().int().default(0) }).nullable().default(null),
  url: z.string().nullable().default(null),
});
export type GitHubProjectV2 = z.infer<typeof GitHubProjectV2Schema>;

/** Projects v2 item (a card). */
export const GitHubProjectV2ItemSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['ISSUE', 'DRAFT_ISSUE', 'PULL_REQUEST', 'REDRAFTED_ISSUE']).default('ISSUE'),
  content: z
    .object({
      __typename: z.string().default('Issue'),
      number: z.number().int().default(0),
      title: z.string().default(''),
      state: z.string().default('OPEN'),
      url: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  fieldValues: z.unknown().nullable().default(null),
});
export type GitHubProjectV2Item = z.infer<typeof GitHubProjectV2ItemSchema>;

/** GraphQL response envelope (errors first — GraphQL returns 200 + errors). */
export const GraphQlResponseSchema = z.object({
  data: z.record(z.string(), z.unknown()).nullable().default(null),
  errors: z
    .array(z.object({ type: z.string().nullable().default(null), message: z.string().default('') }))
    .nullable()
    .default(null),
});

/* ------------------------------------------------------------------ */
/* Webhooks (installation events)                                      */
/* ------------------------------------------------------------------ */

/** GitHub webhook delivery headers. */
export interface GitHubWebhookDelivery {
  event: string;
  /** X-Hub-Signature-256: `sha256=<hex>`. */
  signature: string;
  rawBody: string;
  /** X-GitHub-Delivery guid. */
  deliveryId: string;
}

/** Installation event payload (created/deleted/suspend/unsuspend + repos). */
export const GitHubInstallationEventSchema = z.object({
  action: z.enum(['created', 'deleted', 'suspend', 'unsuspend', 'new_permissions_accepted']),
  installation: GitHubInstallationSchema,
  repositories: z.array(z.object({ id: z.number().int(), name: z.string(), full_name: z.string().default(''), private: z.boolean().default(false) })).default([]),
  sender: z.object({ login: z.string().default('') }).nullable().default(null),
});
export type GitHubInstallationEvent = z.infer<typeof GitHubInstallationEventSchema>;

/** Issues event payload. */
export const GitHubIssuesEventSchema = z.object({
  action: z.enum(['opened', 'edited', 'closed', 'reopened', 'assigned', 'unassigned', 'labeled', 'unlabeled', 'deleted']),
  issue: GitHubIssueSchema,
  repository: z.object({ id: z.number().int(), name: z.string(), full_name: z.string().default(''), private: z.boolean().default(false) }),
  installation: z.object({ id: z.number().int() }).nullable().default(null),
});
export type GitHubIssuesEvent = z.infer<typeof GitHubIssuesEventSchema>;
