// ============================================================================
// Request validation schemas
// ----------------------------------------------------------------------------
//
// Every mutating API / validated-IPC route parses its body through one of
// these schemas before touching the engine. The vocabulary arrays come from
// the canonical `./domainConstants` barrel (Work engine's `./constants`).
// No @/ path aliases are introduced and zod is the only third-party import.
// The path-traversal / NUL refinements are security-relevant and are kept
// byte-for-byte from the source.
// ============================================================================

import { z } from 'zod';
import {
  ARTIFACT_FORMATS,
  CHANNEL_KINDS,
  CONSTRAINT_SCOPES,
  ENFORCEMENT_MODES,
  MEMORY_FACT_CATEGORIES,
  RUN_MESSAGE_ROLES,
  TOOL_NAMES,
  WORKSPACE_ACCESS_MODES,
} from './domainConstants';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------
export const idSchema = z.string().min(1).max(64);
export const pathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => p.startsWith('/'), 'Path must be absolute within the workspace mount')
  .refine((p) => !p.includes('\0') && !p.includes('..'), 'Path contains forbidden segments');
export const relPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => !p.startsWith('/') && !p.includes('\0'), 'Expected a relative path');
export const boundedText = (max: number) => z.string().min(1).max(max);

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
export const sessionBootstrapSchema = z.object({ scope: z.string().max(32).default('ui-renderer') });

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------
export const workspaceCreateSchema = z.object({
  name: boundedText(120),
  description: z.string().max(2000).default(''),
  accessMode: z.enum(WORKSPACE_ACCESS_MODES).default('read_write_snapshot'),
  enforcementMode: z.enum(ENFORCEMENT_MODES).default('prompt_and_lint'),
});
export const workspaceUpdateSchema = workspaceCreateSchema.partial().extend({
  isArchived: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Files / VFS
// ---------------------------------------------------------------------------
export const fileWriteSchema = z.object({
  workspaceId: idSchema,
  path: pathSchema,
  /** Text content OR base64 payload (binary). Exactly one must be present. */
  text: z.string().max(4 * 1024 * 1024).nullish(),
  base64: z.string().max(8 * 1024 * 1024).nullish(),
  origin: z.enum(['user_upload', 'agent_generated', 'seed', 'canvas_edit', 'terminal_write']).default('user_upload'),
});
export const fileEditSchema = z.object({
  workspaceId: idSchema,
  path: pathSchema,
  /** Unified-diff-ish edit: replace lines [startLine..endLine] with text. */
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  replacement: z.string().max(4 * 1024 * 1024),
});
export const fileMkdirSchema = z.object({
  workspaceId: idSchema,
  path: pathSchema,
});
export const fileDeleteSchema = z.object({
  workspaceId: idSchema,
  path: pathSchema,
  recursive: z.boolean().default(false),
});
export const fileMoveSchema = z.object({
  workspaceId: idSchema,
  fromPath: pathSchema,
  toPath: pathSchema,
});
export const fileListSchema = z.object({
  workspaceId: idSchema,
  path: pathSchema.default('/'),
  recursive: z.boolean().default(false),
});
export const classifyBytesSchema = z.object({
  fileName: z.string().min(1).max(255),
  base64: z.string().min(1).max(8 * 1024 * 1024),
  declaredMime: z.string().max(255).nullish(),
});

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------
export const runCreateSchema = z.object({
  workspaceId: idSchema,
  goal: boundedText(8000),
  title: z.string().max(200).nullish(),
  budgetUsdMicros: z.number().int().min(1000).max(100_000_000).default(500_000),
  channelOrigin: z.enum(['desktop_ui', 'slack', 'discord', 'telegram', 'matrix', 'whatsapp', 'scheduler', 'recipe']).default('desktop_ui'),
  modelRoute: z
    .object({
      planner: z.string().max(64).optional(),
      synthesizer: z.string().max(64).optional(),
      parser: z.string().max(64).optional(),
    })
    .default({}),
});
export const runControlSchema = z.object({
  action: z.enum(['pause', 'resume', 'abort', 'steer', 'rewind']),
  steerText: z.string().max(8000).optional(),
  checkpointId: z.string().max(64).optional(),
});
export const runListSchema = z.object({
  status: z.string().max(32).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

// ---------------------------------------------------------------------------
// Inbox & approvals
// ---------------------------------------------------------------------------
export const inboxResolveSchema = z.object({
  action: z.enum(['approve_once', 'trust_session', 'reject', 'edit_then_approve', 'dismiss', 'answer']),
  editedArgsJson: z.string().max(64 * 1024).nullish(),
  note: z.string().max(4000).nullish(),
  answer: z.string().max(8000).nullish(),
});

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------
export const constraintCreateSchema = z.object({
  workspaceId: idSchema.nullish(),
  scope: z.enum(CONSTRAINT_SCOPES).default('workspace'),
  ruleText: boundedText(2000),
  rationale: z.string().max(2000).default(''),
  enforcementMode: z.enum(ENFORCEMENT_MODES).default('prompt_and_lint'),
});
export const constraintUpdateSchema = z.object({
  ruleText: z.string().max(2000).optional(),
  rationale: z.string().max(2000).optional(),
  isActive: z.boolean().optional(),
  enforcementMode: z.enum(ENFORCEMENT_MODES).optional(),
});
export const glossaryUpsertSchema = z.object({
  workspaceId: idSchema,
  canonicalName: boundedText(160),
  synonyms: z.array(z.string().max(160)).max(24).default([]),
  authoritativeSource: boundedText(400),
  definitionSqlOrLogic: boundedText(4000),
  ownerTeam: boundedText(120),
  unit: z.string().max(60).default(''),
  isVerified: z.boolean().default(false),
});
export const factCreateSchema = z.object({
  workspaceId: idSchema.nullish(),
  category: z.enum(MEMORY_FACT_CATEGORIES),
  subject: boundedText(240),
  content: boundedText(8000),
  sourceRunId: idSchema.nullish(),
  confidence: z.number().min(0).max(1).default(1),
});
export const memorySearchSchema = z.object({
  query: z.string().max(400).default(''),
  workspaceId: idSchema.nullish(),
  kinds: z.array(z.enum(['fact', 'glossary', 'constraint'])).default(['fact', 'glossary', 'constraint']),
  limit: z.number().int().min(1).max(50).default(12),
});

// ---------------------------------------------------------------------------
// Artifacts
// ---------------------------------------------------------------------------
export const artifactUpsertSchema = z.object({
  runId: idSchema.nullish(),
  workspaceId: idSchema.nullish(),
  nodeId: idSchema.nullish(),
  title: boundedText(240),
  format: z.enum(ARTIFACT_FORMATS).default('markdown'),
  language: z.string().max(60).default(''),
  content: z.string().max(2 * 1024 * 1024).default(''),
  /** Optimistic concurrency: fail with 409 when the revision moved. */
  expectedRevision: z.number().int().min(1).nullish(),
  editedBy: z.enum(['human', 'agent']).default('human'),
});

// ---------------------------------------------------------------------------
// Recipes & skills
// ---------------------------------------------------------------------------
export const recipeUpsertSchema = z.object({
  workspaceId: idSchema.nullish(),
  name: boundedText(160),
  description: z.string().max(2000).default(''),
  yamlSource: boundedText(64_000),
  trigger: z.enum(['manual', 'cron', 'file_watch', 'webhook']).default('manual'),
  cronExpression: z.string().max(120).default(''),
  missedWakePolicy: z.enum(['skip', 'run_once_on_wake', 'catch_up_all']).default('skip'),
  status: z.enum(['disabled', 'armed', 'paused']).default('disabled'),
  allowedPaths: z.array(pathSchema).max(64).default([]),
  budgetUsdMicros: z.number().int().min(1000).max(100_000_000).default(250_000),
});
export const recipeRunSchema = z.object({ recipeId: idSchema });
export const skillUpsertSchema = z.object({
  workspaceId: idSchema.nullish(),
  name: boundedText(120),
  markdown: boundedText(128_000),
  allowedTools: z.array(z.enum(TOOL_NAMES)).max(64).default([]),
  parameters: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        type: z.enum(['string', 'number', 'boolean', 'path']),
        required: z.boolean().default(false),
        description: z.string().max(400).default(''),
      }),
    )
    .max(32)
    .default([]),
});

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------
export const channelUpdateSchema = z.object({
  toolProfile: z.enum(['read_and_draft_only', 'workspace_scoped', 'full_with_approvals']).optional(),
  requireMention: z.boolean().optional(),
  dmScope: z.enum(['per-channel-peer', 'global']).optional(),
});
export const pairingIssueSchema = z.object({ channelKind: z.enum(CHANNEL_KINDS) });
export const pairingClaimSchema = z.object({
  code: z.string().length(6),
  externalId: boundedText(120),
  displayName: z.string().max(120).default(''),
});
export const channelInboundSchema = z.object({
  channelKind: z.enum(CHANNEL_KINDS),
  peerExternalId: boundedText(120),
  peerDisplayName: z.string().max(120).default(''),
  text: boundedText(8000),
  mentions: z.array(z.string().max(60)).default([]),
});
export const peerUpdateSchema = z.object({
  toolProfile: z.enum(['read_and_draft_only', 'workspace_scoped', 'full_with_approvals']).optional(),
  status: z.enum(['pending', 'paired', 'revoked']).optional(),
});

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------
export const egressRuleUpsertSchema = z.object({
  workspaceId: idSchema,
  pattern: boundedText(255),
  matchType: z.enum(['exact_host', 'suffix_domain', 'wildcard']).default('suffix_domain'),
  effect: z.enum(['allow', 'block']).default('allow'),
  rationale: z.string().max(400).default(''),
});
export const egressCheckSchema = z.object({ url: z.string().url().max(2048) });
export const vaultUpsertSchema = z.object({
  keyPath: z
    .string()
    .min(3)
    .max(120)
    .regex(/^[a-z0-9._-]+$/i, 'Key path may contain letters, digits, dots, underscores and dashes'),
  kind: z.enum(['provider_api_key', 'oauth_refresh', 'channel_token', 'note']).default('provider_api_key'),
  displayName: boundedText(120),
  secret: boundedText(8192),
  hint: z.string().max(120).default(''),
});
export const contentGuardScanSchema = z.object({ text: z.string().max(512_000) });
export const policyExecuteSchema = z.object({
  toolName: z.enum(TOOL_NAMES),
  argsJson: z.string().max(64_000).default('{}'),
  workspaceId: idSchema,
  runId: idSchema.nullish(),
  /** Values (by JSON pointer) that carry untrusted provenance. */
  taintedPointers: z.array(z.string().max(120)).max(64).default([]),
});

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------
export const terminalSessionCreateSchema = z.object({
  workspaceId: idSchema,
  cwd: pathSchema.default('/'),
});
export const terminalExecSchema = z.object({
  command: z.string().min(1).max(4000),
  actor: z.enum(['human', 'agent']).default('human'),
});
export const terminalTakeOverSchema = z.object({ active: z.boolean() });

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------
export const browserSessionCreateSchema = z.object({
  workspaceId: idSchema,
  startUrl: z.string().url().max(2048),
});
export const browserNavigateSchema = z.object({ url: z.string().url().max(2048) });
export const browserActSchema = z.object({
  instruction: boundedText(1000),
  mode: z.enum(['act', 'extract']).default('act'),
});
export const browserTakeOverSchema = z.object({ active: z.boolean() });

// ---------------------------------------------------------------------------
// LLM
// ---------------------------------------------------------------------------
export const llmChatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(RUN_MESSAGE_ROLES), content: z.string().max(64_000) }))
    .min(1)
    .max(64),
  role: z.enum(['planner', 'synthesizer', 'parser']).default('synthesizer'),
  runId: idSchema.nullish(),
  maxTokens: z.number().int().min(16).max(8192).default(2048),
});

// ---------------------------------------------------------------------------
// Telemetry & health
// ---------------------------------------------------------------------------
export const telemetryQuerySchema = z.object({
  sinceMinutes: z.number().int().min(1).max(1440).default(60),
  limit: z.number().int().min(1).max(500).default(200),
});

export type WorkspaceCreateInput = z.infer<typeof workspaceCreateSchema>;
export type FileWriteInput = z.infer<typeof fileWriteSchema>;
export type RunCreateInput = z.infer<typeof runCreateSchema>;
export type InboxResolveInput = z.infer<typeof inboxResolveSchema>;
export type EgressRuleUpsertInput = z.infer<typeof egressRuleUpsertSchema>;
