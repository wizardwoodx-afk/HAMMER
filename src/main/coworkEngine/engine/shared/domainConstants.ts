// ============================================================================
// SELFIMPULSE Work — SHARED DOMAIN CONSTANTS
// ----------------------------------------------------------------------------
//
// These enumerations are the canonical wire vocabulary: the single source of
// truth for domain values, kept as a faithful port. Identifiers that collide
// with the established `engine/shared` vocabulary are rebranded with an `Api`
// prefix; the only such collision here was `RunStatus` (see ./run.ts).
// No @/ path aliases and no third-party dependencies are introduced here.
// ============================================================================

// ---------------------------------------------------------------------------
// Risk tiers (AGENT.md §5.2.4) — the four-gate approval ladder
// ---------------------------------------------------------------------------
export const RISK_TIERS = [0, 1, 2, 3] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

/** Tier semantics, labels and enforcement behavior (research doc §6.2). */
export const RISK_TIER_META: Record<
  RiskTier,
  {
    label: string;
    shortLabel: string;
    behavior: string;
    /** Whether an interrupt pauses the run awaiting a human. */
    pausesRun: boolean;
    /** Whether scoped pattern trust is offered for this tier. */
    allowsSessionTrust: boolean;
  }
> = {
  0: {
    label: 'Tier 0 · Safe Read',
    shortLabel: 'T0',
    behavior: 'Auto-approved; logged asynchronously to the audit ledger.',
    pausesRun: false,
    allowsSessionTrust: false,
  },
  1: {
    label: 'Tier 1 · Reversible Local Mutation',
    shortLabel: 'T1',
    behavior: 'Snapshot-then-run: a shadow backup is taken first, then execution proceeds without nagging. Inline Undo pill is shown.',
    pausesRun: false,
    allowsSessionTrust: false,
  },
  2: {
    label: 'Tier 2 · Scoped External / Shell',
    shortLabel: 'T2',
    behavior: 'Supports Scoped Pattern Trust for deterministic scopes; uncached commands pause for approval.',
    pausesRun: true,
    allowsSessionTrust: true,
  },
  3: {
    label: 'Tier 3 · Consequential / Irreversible',
    shortLabel: 'T3',
    behavior: 'Mandatory human gate bound to the canonical SHA-256 payload hash. Never eligible for session trust.',
    pausesRun: true,
    allowsSessionTrust: false,
  },
};

// ---------------------------------------------------------------------------
// Run lifecycle
// ---------------------------------------------------------------------------
export const RUN_PHASES = [
  'understand',
  'plan',
  'retrieve',
  'act',
  'verify',
  'awaiting_approval',
  'completed',
  'failed',
] as const;
export type RunPhase = (typeof RUN_PHASES)[number];

export const RUN_STATUSES = [
  'understand',
  'plan',
  'retrieve',
  'act',
  'verify',
  'awaiting_approval',
  'completed',
  'partially_completed',
  'failed',
  'aborted',
  'paused',
] as const;
// API-facing run status: the canonical run-lifecycle `RunStatus` already
// lives in ./run.ts and stays the single definition for our engine.
export type ApiRunStatus = (typeof RUN_STATUSES)[number];

export const RUN_STEP_KINDS = ['reason', 'tool', 'plan', 'verify', 'message', 'subagent'] as const;
export type RunStepKind = (typeof RUN_STEP_KINDS)[number];

export const RUN_STEP_STATUSES = [
  'pending',
  'running',
  'awaiting_approval',
  'succeeded',
  'failed',
  'skipped',
  'verification_failed',
  'rolled_back',
] as const;
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number];

export const RUN_MESSAGE_ROLES = ['user', 'assistant', 'system', 'tool', 'interrupt', 'steer'] as const;
export type RunMessageRole = (typeof RUN_MESSAGE_ROLES)[number];

export const CHANNEL_ORIGINS = [
  'desktop_ui',
  'slack',
  'discord',
  'telegram',
  'matrix',
  'whatsapp',
  'scheduler',
  'recipe',
] as const;
export type ChannelOrigin = (typeof CHANNEL_ORIGINS)[number];

// ---------------------------------------------------------------------------
// Capability provenance & taint tracking (CaMeL security model)
// ---------------------------------------------------------------------------
export const PROVENANCES = [
  'trusted_user',
  'pinned_policy',
  'enterprise_connector',
  'untrusted_external',
  'quarantined_extract',
] as const;
export type Provenance = (typeof PROVENANCES)[number];

export const CONFIDENTIALITIES = ['public', 'internal', 'restricted', 'secret_redacted'] as const;
export type Confidentiality = (typeof CONFIDENTIALITIES)[number];

export const CAPABILITY_SINKS = [
  'ui_render',
  'local_workspace',
  'same_origin_api',
  'explicit_approved_egress',
] as const;
export type CapabilitySink = (typeof CAPABILITY_SINKS)[number];

/**
 * The provenance -> sink compatibility matrix. `security.ts` consults this
 * before any tool execution: a value may only flow into a sink whose cell
 * is true. Untrusted external data may reach the UI (rendered with
 * spotlighting delimiters) and local workspace only after quarantine; it may
 * never reach network egress without an explicit approval signature.
 */
export const PROVENANCE_SINK_MATRIX: Record<Provenance, Record<CapabilitySink, boolean>> = {
  trusted_user: { ui_render: true, local_workspace: true, same_origin_api: true, explicit_approved_egress: true },
  pinned_policy: { ui_render: true, local_workspace: true, same_origin_api: true, explicit_approved_egress: true },
  enterprise_connector: { ui_render: true, local_workspace: true, same_origin_api: true, explicit_approved_egress: false },
  untrusted_external: { ui_render: true, local_workspace: false, same_origin_api: false, explicit_approved_egress: false },
  quarantined_extract: { ui_render: true, local_workspace: true, same_origin_api: true, explicit_approved_egress: false },
};

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------
export const INBOX_KINDS = [
  'needs_approval',
  'question',
  'egress_block',
  'completed',
  'partially_completed',
  'failed',
  'budget_warning',
  'channel_message',
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

export const INBOX_RESOLUTIONS = ['open', 'resolved', 'dismissed'] as const;
export type InboxResolution = (typeof INBOX_RESOLUTIONS)[number];

export const APPROVAL_STATUSES = [
  'pending',
  'approved_once',
  'trusted_session',
  'rejected',
  'edited_then_approved',
  'expired',
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_ACTIONS = ['approve_once', 'trust_session', 'reject', 'edit_then_approve'] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

// ---------------------------------------------------------------------------
// Workspaces & VFS
// ---------------------------------------------------------------------------
export const WORKSPACE_ACCESS_MODES = ['read_only', 'read_write_snapshot', 'execute_sandboxed'] as const;
export type WorkspaceAccessMode = (typeof WORKSPACE_ACCESS_MODES)[number];

export const ENFORCEMENT_MODES = ['prompt_and_lint', 'hard_validator'] as const;
export type EnforcementMode = (typeof ENFORCEMENT_MODES)[number];

export const VFS_ORIGINS = ['user_upload', 'agent_generated', 'seed', 'canvas_edit', 'terminal_write'] as const;
export type VfsOrigin = (typeof VFS_ORIGINS)[number];

export const SNAPSHOT_TRIGGERS = [
  'pre_mutation',
  'manual',
  'pre_terminal',
  'pre_restore',
  'scheduled',
] as const;
export type SnapshotTrigger = (typeof SNAPSHOT_TRIGGERS)[number];

/** Hard cap on ring-buffered terminal history lines per session (AGENT.md §5.4). */
export const TERMINAL_RING_BUFFER_LINES = 10_000;

/** Maximum VFS file size accepted in a single write/upload (32 MB). */
export const VFS_MAX_FILE_BYTES = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// File classification taxonomy (the classifier engine's vocabulary)
// ---------------------------------------------------------------------------
export const STRUCTURAL_KINDS = [
  'text',
  'binary',
  'archive',
  'document',
  'image',
  'audio',
  'video',
  'executable',
  'font',
  'unknown',
] as const;
export type StructuralKind = (typeof STRUCTURAL_KINDS)[number];

export const SEMANTIC_CATEGORIES = [
  'code',
  'config',
  'data',
  'document',
  'media',
  'archive',
  'secret',
  'lockfile',
  'log',
  'notebook',
  'markup',
  'style',
  'database',
  'certificate',
  'unknown',
] as const;
export type SemanticCategory = (typeof SEMANTIC_CATEGORIES)[number];

export const ENCODINGS = [
  'utf-8',
  'utf-8-bom',
  'utf-16le',
  'utf-16be',
  'latin-1',
  'ascii',
  'binary',
] as const;
export type TextEncoding = (typeof ENCODINGS)[number];

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------
export const CONSTRAINT_SCOPES = ['global', 'workspace', 'connector'] as const;
export type ConstraintScope = (typeof CONSTRAINT_SCOPES)[number];

export const MEMORY_FACT_CATEGORIES = [
  'preference',
  'project_fact',
  'workflow_lesson',
  'entity',
] as const;
export type MemoryFactCategory = (typeof MEMORY_FACT_CATEGORIES)[number];

// ---------------------------------------------------------------------------
// Artifacts (collaborative canvas)
// ---------------------------------------------------------------------------
export const ARTIFACT_FORMATS = ['markdown', 'code', 'table', 'json', 'diff', 'plaintext'] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

// ---------------------------------------------------------------------------
// Recipes & skills
// ---------------------------------------------------------------------------
export const RECIPE_TRIGGERS = ['manual', 'cron', 'file_watch', 'webhook'] as const;
export type RecipeTrigger = (typeof RECIPE_TRIGGERS)[number];

export const MISSED_WAKE_POLICIES = ['skip', 'run_once_on_wake', 'catch_up_all'] as const;
export type MissedWakePolicy = (typeof MISSED_WAKE_POLICIES)[number];

export const RECIPE_STATUSES = ['disabled', 'armed', 'paused'] as const;
export type RecipeStatus = (typeof RECIPE_STATUSES)[number];

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------
export const CHANNEL_KINDS = ['slack', 'discord', 'telegram', 'matrix', 'whatsapp'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const CHANNEL_STATUSES = ['connected', 'degraded', 'disconnected', 'not_configured'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export const CHANNEL_TOOL_PROFILES = [
  'read_and_draft_only',
  'workspace_scoped',
  'full_with_approvals',
] as const;
export type ChannelToolProfile = (typeof CHANNEL_TOOL_PROFILES)[number];

export const PEER_STATUSES = ['pending', 'paired', 'revoked'] as const;
export type PeerStatus = (typeof PEER_STATUSES)[number];

export const PAIRING_STATUSES = ['issued', 'consumed', 'expired'] as const;
export type PairingStatus = (typeof PAIRING_STATUSES)[number];

export const DISPATCH_DIRECTIONS = ['inbound', 'outbound'] as const;
export type DispatchDirection = (typeof DISPATCH_DIRECTIONS)[number];

export const DISPATCH_STATUSES = [
  'pending',
  'delivered',
  'dropped_unpaired',
  'dropped_no_mention',
  'rate_limited',
  'failed',
] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

/** Pairing codes live for 10 minutes and are single-use. */
export const PAIRING_TTL_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------
export const TERMINAL_LINE_KINDS = ['input', 'output', 'error', 'system'] as const;
export type TerminalLineKind = (typeof TERMINAL_LINE_KINDS)[number];

// ---------------------------------------------------------------------------
// Browser engine (3-tier)
// ---------------------------------------------------------------------------
export const BROWSER_TIERS = ['tier1_cache', 'tier2_semantic', 'tier3_stealth', 'human_takeover'] as const;
export type BrowserTier = (typeof BROWSER_TIERS)[number];

export const LOCATOR_KINDS = ['playwright_locator', 'xpath', 'ax_role_path'] as const;
export type LocatorKind = (typeof LOCATOR_KINDS)[number];

export const ACTION_CACHE_STATUSES = ['valid', 'invalidated'] as const;
export type ActionCacheStatus = (typeof ACTION_CACHE_STATUSES)[number];

/** Consecutive misses before a cached locator is invalidated (research §6.4). */
export const ACTION_CACHE_MISS_LIMIT = 3;

// ---------------------------------------------------------------------------
// Egress
// ---------------------------------------------------------------------------
export const EGRESS_MATCH_TYPES = ['exact_host', 'suffix_domain', 'wildcard'] as const;
export type EgressMatchType = (typeof EGRESS_MATCH_TYPES)[number];

export const EGRESS_EFFECTS = ['allow', 'block'] as const;
export type EgressEffect = (typeof EGRESS_EFFECTS)[number];

/**
 * Baseline allowlist present in every workspace. Additional rules are scoped
 * per workspace via the EgressRule table.
 */
export const EGRESS_BASELINE_ALLOWLIST: ReadonlyArray<{ pattern: string; matchType: EgressMatchType; rationale: string }> = [
  { pattern: 'api.anthropic.com', matchType: 'exact_host', rationale: 'Anthropic LLM API' },
  { pattern: 'api.openai.com', matchType: 'exact_host', rationale: 'OpenAI LLM API' },
  { pattern: 'api.deepseek.com', matchType: 'exact_host', rationale: 'DeepSeek LLM API' },
  { pattern: 'generativelanguage.googleapis.com', matchType: 'exact_host', rationale: 'Google Gemini API' },
  { pattern: 'graph.microsoft.com', matchType: 'exact_host', rationale: 'Microsoft Graph delegated access' },
  { pattern: 'www.googleapis.com', matchType: 'exact_host', rationale: 'Google Workspace delegated access' },
  { pattern: 'openai.z.ai', matchType: 'exact_host', rationale: 'Z.ai gateway (primary model provider)' },
  { pattern: 'api.z.ai', matchType: 'exact_host', rationale: 'Z.ai services' },
  { pattern: 'registry.npmjs.org', matchType: 'exact_host', rationale: 'Package registry' },
];

/**
 * IPv4/IPv6 ranges that are always blocked, matching on every redirect hop:
 * loopback, RFC1918, link-local (incl. cloud metadata), CGNAT, unique local.
 */
export const BLOCKED_IP_RANGES_V4: ReadonlyArray<{ cidr: string; label: string }> = [
  { cidr: '0.0.0.0/8', label: '"this" network' },
  { cidr: '10.0.0.0/8', label: 'RFC1918 private' },
  { cidr: '100.64.0.0/10', label: 'CGNAT' },
  { cidr: '127.0.0.0/8', label: 'loopback' },
  { cidr: '169.254.0.0/16', label: 'link-local / cloud metadata' },
  { cidr: '172.16.0.0/12', label: 'RFC1918 private' },
  { cidr: '192.0.0.0/24', label: 'IETF protocol assignments' },
  { cidr: '192.168.0.0/16', label: 'RFC1918 private' },
  { cidr: '198.18.0.0/15', label: 'benchmarking' },
  { cidr: '224.0.0.0/4', label: 'multicast' },
  { cidr: '240.0.0.0/4', label: 'reserved' },
];

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------
export const VAULT_KINDS = ['provider_api_key', 'oauth_refresh', 'channel_token', 'note'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------
export const TELEMETRY_KINDS = [
  'token_usage',
  'cost',
  'tier_escalation',
  'loop_detected',
  'budget_warning',
  'model_failover',
  'cache_hit',
  'heartbeat',
] as const;
export type TelemetryKind = (typeof TELEMETRY_KINDS)[number];

// ---------------------------------------------------------------------------
// Model constellation
// ---------------------------------------------------------------------------
export const MODEL_ROLES = ['planner', 'parser', 'synthesizer', 'fast', 'reasoner', 'embedder'] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export const MODEL_AVAILABILITIES = ['available', 'unavailable', 'disabled'] as const;
export type ModelAvailability = (typeof MODEL_AVAILABILITIES)[number];

// ---------------------------------------------------------------------------
// Tool registry — every tool the Policy Enforcement Point can gate.
// riskTier: default tier when no scoped trust rule matches.
// ---------------------------------------------------------------------------
const TOOL_REGISTRY_BASE = {
  'fs.list': { riskTier: 0 as RiskTier, mutating: false, description: 'List a directory inside a mounted workspace.' },
  'fs.read': { riskTier: 0 as RiskTier, mutating: false, description: 'Read file content from a mounted workspace.' },
  'fs.search': { riskTier: 0 as RiskTier, mutating: false, description: 'Search file names and content across the workspace.' },
  'fs.stat': { riskTier: 0 as RiskTier, mutating: false, description: 'Inspect a VFS node (size, classification, provenance).' },
  'fs.mkdir': { riskTier: 1 as RiskTier, mutating: true, description: 'Create a directory inside a mounted workspace.' },
  'fs.write': { riskTier: 1 as RiskTier, mutating: true, description: 'Create or overwrite a file (snapshot-then-run).' },
  'fs.edit': { riskTier: 1 as RiskTier, mutating: true, description: 'Apply a line-range edit to an existing file.' },
  'fs.delete': { riskTier: 3 as RiskTier, mutating: true, description: 'Delete a file or directory (irreversible without snapshot).' },
  'fs.move': { riskTier: 2 as RiskTier, mutating: true, description: 'Move or rename a file or directory.' },
  'fs.classify': { riskTier: 0 as RiskTier, mutating: false, description: 'Run the classification pipeline over a file.' },
  'artifact.read': { riskTier: 0 as RiskTier, mutating: false, description: 'Read a collaborative artifact.' },
  'artifact.update': { riskTier: 1 as RiskTier, mutating: true, description: 'Write a new revision of a collaborative artifact.' },
  'memory.search': { riskTier: 0 as RiskTier, mutating: false, description: 'Hybrid FTS + vector search over memory and glossary.' },
  'memory.writeFact': { riskTier: 1 as RiskTier, mutating: true, description: 'Persist a learned fact into inspectable memory.' },
  'terminal.exec': { riskTier: 2 as RiskTier, mutating: true, description: 'Execute a command line in the sandboxed terminal engine.' },
  'browser.navigate': { riskTier: 2 as RiskTier, mutating: false, description: 'Open a URL through the 3-tier browser orchestrator.' },
  'browser.act': { riskTier: 2 as RiskTier, mutating: false, description: 'Perform a semantic interaction on the live page model.' },
  'browser.extract': { riskTier: 0 as RiskTier, mutating: false, description: 'Extract structured data from the page model.' },
  'http.fetch': { riskTier: 3 as RiskTier, mutating: false, description: 'Fetch an external URL (default-deny egress enforced).' },
  'channel.reply': { riskTier: 3 as RiskTier, mutating: false, description: 'Send an outbound message to a paired channel peer.' },
  'llm.plan': { riskTier: 0 as RiskTier, mutating: false, description: 'Invoke the privileged planner model.' },
  'llm.synthesize': { riskTier: 0 as RiskTier, mutating: false, description: 'Invoke the synthesizer model.' },
  'llm.quarantineParse': { riskTier: 0 as RiskTier, mutating: false, description: 'Invoke the quarantined parser (tools: []).' },
} as const;

// ---------------------------------------------------------------------------
// Misc shared tuning constants
// ---------------------------------------------------------------------------
/** Rolling summarization keeps at most this many recent messages verbatim. */
export const CONTEXT_WINDOW_MESSAGES = 24;

/** Maximum characters of a single untrusted block injected into a prompt. */
export const UNTRUSTED_BLOCK_MAX_CHARS = 24_000;

/** Budget warning thresholds (fractions of the run ceiling). */
export const BUDGET_WARNING_RATIOS = [0.5, 0.8, 0.95] as const;

/** Loop detector: identical tool+args signature repeated this many times. */
export const LOOP_SIGNATURE_THRESHOLD = 5;

/** Approval interrupts expire after 30 minutes of inactivity. */
export const APPROVAL_TTL_MS = 30 * 60 * 1000;

/** Hard payload cap for API request bodies (AGENT.md §5.1: 1 MB default). */
export const API_MAX_BODY_BYTES = 1024 * 1024;

/** Sonner toast budget (DESIGN.md §6.4: max 2 simultaneous). */
export const MAX_VISIBLE_TOASTS = 2;

// ===========================================================================
// PART II — EXPANSION DOMAIN CONSTANTS
// ----------------------------------------------------------------------------
// Enumerations for the six expansion subsystems: Composio integration,
// long-horizon memory & compaction, reliability engineering, privacy &
// governance, mission orchestration and observability. Mirrored by the
// Prisma schema sections 11-16 (SQLite stores them as plain strings; these
// arrays are the single source of truth validated at API boundaries).
// ===========================================================================

// ---------------------------------------------------------------------------
// Composio integration (src/lib/engine/composio/)
// ---------------------------------------------------------------------------
export const COMPOSIO_AUTH_SCHEMES = [
  'oauth2_pkce',
  'oauth2',
  'api_key',
  'basic',
  'bearer',
  'none',
  'composio_managed',
] as const;
export type ComposioAuthScheme = (typeof COMPOSIO_AUTH_SCHEMES)[number];

export const COMPOSIO_CONNECTION_STATUSES = [
  'initiating',
  'pending',
  'active',
  'expired',
  'revoked',
  'error',
] as const;
export type ComposioConnectionStatus = (typeof COMPOSIO_CONNECTION_STATUSES)[number];

/** How an execution was actually carried out (Pillar 3 — reliable action). */
export const COMPOSIO_EXECUTION_MODES = ['live', 'brokered', 'simulated'] as const;
export type ComposioExecutionMode = (typeof COMPOSIO_EXECUTION_MODES)[number];

export const COMPOSIO_EXECUTION_STATUSES = [
  'running',
  'succeeded',
  'failed',
  'denied',
  'gated',
  'firewalled',
] as const;
export type ComposioExecutionStatus = (typeof COMPOSIO_EXECUTION_STATUSES)[number];

export const COMPOSIO_TRIGGER_STATUSES = ['active', 'paused', 'failed'] as const;
export type ComposioTriggerStatus = (typeof COMPOSIO_TRIGGER_STATUSES)[number];

export const COMPOSIO_TRIGGER_EVENT_STATUSES = [
  'pending',
  'processing',
  'processed',
  'failed',
] as const;
export type ComposioTriggerEventStatus = (typeof COMPOSIO_TRIGGER_EVENT_STATUSES)[number];

/** Firewall verdicts over tool results (prompt-injection defense). */
export const FIREWALL_VERDICTS = ['clean', 'sanitized', 'blocked'] as const;
export type FirewallVerdict = (typeof FIREWALL_VERDICTS)[number];

/** Catalog families used to group toolkits in the registry UI. */
export const COMPOSIO_FAMILIES = [
  'communication',
  'engineering',
  'productivity',
  'crm_sales',
  'marketing',
  'support',
  'finance',
  'hr_recruiting',
  'commerce',
  'analytics_data',
  'devops_cloud',
  'media_content',
  'ai_instant',
] as const;
export type ComposioFamily = (typeof COMPOSIO_FAMILIES)[number];

// ---------------------------------------------------------------------------
// Long-horizon memory (src/lib/engine/memory/)
// ---------------------------------------------------------------------------
export const MEMORY_BLOCK_LABELS = ['persona', 'human', 'project', 'scratch'] as const;
export type MemoryBlockLabel = (typeof MEMORY_BLOCK_LABELS)[number];

export const ARCHIVAL_MEMORY_KINDS = [
  'fact',
  'episode',
  'reflection',
  'document_summary',
  'tool_observation',
] as const;
export type ArchivalMemoryKind = (typeof ARCHIVAL_MEMORY_KINDS)[number];

export const RETENTION_CLASSES = ['transient', 'standard', 'durable', 'permanent'] as const;
export type RetentionClass = (typeof RETENTION_CLASSES)[number];

export const COMPACTION_STRATEGIES = [
  'trajectory_summarize',
  'observation_compress',
  'segment_prune',
  'importance_evict',
  'parallel_compact',
] as const;
export type CompactionStrategy = (typeof COMPACTION_STRATEGIES)[number];

/** Default context-window utilization that fires auto-compaction. */
export const COMPACTION_TRIGGER_RATIO = 0.95;

/** Keep this many most-recent exchanges verbatim after any compaction. */
export const COMPACTION_KEEP_RECENT = 6;

/** Importance floor (1-5): items scoring below are eviction candidates. */
export const IMPORTANCE_EVICTION_FLOOR = 2;

// ---------------------------------------------------------------------------
// Reliability engineering (src/lib/engine/reliability/)
// ---------------------------------------------------------------------------
export const CIRCUIT_STATES = ['closed', 'open', 'half_open'] as const;
export type CircuitStateKind = (typeof CIRCUIT_STATES)[number];

export const IDEMPOTENCY_STATUSES = ['in_flight', 'succeeded', 'failed'] as const;
export type IdempotencyStatus = (typeof IDEMPOTENCY_STATUSES)[number];

export const DEAD_LETTER_SOURCES = [
  'run_step',
  'tool_call',
  'trigger',
  'recipe',
  'mission_task',
  'llm_call',
  'composio_action',
  'channel_dispatch',
] as const;
export type DeadLetterSource = (typeof DEAD_LETTER_SOURCES)[number];

export const DEAD_LETTER_STATUSES = ['pending', 'replaying', 'resolved', 'discarded'] as const;
export type DeadLetterStatus = (typeof DEAD_LETTER_STATUSES)[number];

export const SAGA_STATUSES = [
  'running',
  'succeeded',
  'compensating',
  'compensated',
  'failed',
  'aborted',
] as const;
export type SagaStatus = (typeof SAGA_STATUSES)[number];

export const SAGA_STEP_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
  'compensated',
  'compensation_failed',
] as const;
export type SagaStepStatus = (typeof SAGA_STEP_STATUSES)[number];

/** Failure taxonomy: how a failure classifies for retry decisions. */
export const FAILURE_CLASSES = [
  'transient_network',
  'rate_limited',
  'timeout',
  'server_error',
  'client_error',
  'auth_expired',
  'permanent_validation',
  'permanent_policy',
  'unknown',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export const WATCHDOG_KINDS = [
  'stall',
  'heartbeat_missed',
  'budget_overshoot',
  'deadlock_suspect',
  'queue_backlog',
] as const;
export type WatchdogKind = (typeof WATCHDOG_KINDS)[number];

export const WATCHDOG_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type WatchdogSeverity = (typeof WATCHDOG_SEVERITIES)[number];

export const WATCHDOG_TARGETS = [
  'run',
  'mission',
  'scheduler',
  'llm_call',
  'trigger_poll',
  'saga',
] as const;
export type WatchdogTarget = (typeof WATCHDOG_TARGETS)[number];

export const WATCHDOG_ACTIONS = ['none', 'notified', 'aborted', 'recovered', 'escalated'] as const;
export type WatchdogAction = (typeof WATCHDOG_ACTIONS)[number];

/** Retry policy defaults: capped exponential backoff with full jitter. */
export const RETRY_MAX_ATTEMPTS = 4;
export const RETRY_BASE_DELAY_MS = 500;
export const RETRY_MAX_DELAY_MS = 15_000;

// ---------------------------------------------------------------------------
// Privacy & data governance (src/lib/engine/privacy/)
// ---------------------------------------------------------------------------
export const PII_ENTITY_KINDS = [
  'email',
  'phone',
  'ssn',
  'credit_card',
  'iban',
  'ip_address',
  'api_key',
  'aws_key',
  'private_key',
  'bearer_token',
  'password',
  'jwt',
  'url_with_credentials',
  'street_address',
  'date_of_birth',
  'passport_number',
  'drivers_license',
  'tax_id',
  'medical_record',
  'bank_account',
] as const;
export type PiiEntityKind = (typeof PII_ENTITY_KINDS)[number];

export const PII_SCAN_SUBJECTS = [
  'tool_output',
  'llm_message',
  'artifact',
  'file_content',
  'channel_dispatch',
  'composio_result',
  'memory_write',
] as const;
export type PiiScanSubject = (typeof PII_SCAN_SUBJECTS)[number];

export const PRIVACY_EFFECTS = ['allow', 'redact', 'block', 'ask'] as const;
export type PrivacyEffect = (typeof PRIVACY_EFFECTS)[number];

export const CONSENT_STATUSES = ['granted', 'revoked', 'expired'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const RETENTION_SUBJECTS = [
  'telemetry',
  'audit',
  'archival_memory',
  'recall',
  'pii_scan',
  'composio_execution',
  'dead_letter',
  'compaction',
] as const;
export type RetentionSubject = (typeof RETENTION_SUBJECTS)[number];

// ---------------------------------------------------------------------------
// Mission orchestration (src/lib/engine/orchestrator/)
// ---------------------------------------------------------------------------
export const MISSION_STATUSES = [
  'draft',
  'active',
  'paused',
  'completed',
  'failed',
  'aborted',
  'archived',
] as const;
export type MissionStatus = (typeof MISSION_STATUSES)[number];

export const MISSION_TASK_STATUSES = [
  'pending',
  'ready',
  'running',
  'blocked',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
  'waiting_human',
] as const;
export type MissionTaskStatus = (typeof MISSION_TASK_STATUSES)[number];

export const MISSION_TASK_KINDS = [
  'run',
  'tool',
  'human',
  'schedule',
  'reflection',
  'handoff',
  'subagent',
] as const;
export type MissionTaskKind = (typeof MISSION_TASK_KINDS)[number];

export const MISSION_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type MissionPriority = (typeof MISSION_PRIORITIES)[number];

export const REFLECTION_OUTCOMES = [
  'progress',
  'setback',
  'milestone',
  'completion',
  'course_correction',
] as const;
export type ReflectionOutcome = (typeof REFLECTION_OUTCOMES)[number];

// ---------------------------------------------------------------------------
// Observability (src/lib/engine/observability/)
// ---------------------------------------------------------------------------
export const ANOMALY_KINDS = ['spike', 'dip', 'level_shift', 'stall', 'variance_burst'] as const;
export type AnomalyKind = (typeof ANOMALY_KINDS)[number];

export const ANOMALY_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AnomalySeverity = (typeof ANOMALY_SEVERITIES)[number];

/** Subsystem tags used by SLOs, health probes and anomaly detection. */
export const SUBSYSTEM_TAGS = [
  'llm_router',
  'llm_provider',
  'composio_broker',
  'composio_client',
  'memory_compaction',
  'vfs',
  'terminal',
  'browser',
  'channels',
  'scheduler',
  'mission_engine',
  'privacy_guard',
  'api_surface',
  'database',
] as const;
export type SubsystemTag = (typeof SUBSYSTEM_TAGS)[number];

// ---------------------------------------------------------------------------
// Expansion tool registry additions — composio, memory, mission & reflection
// tools the Policy Enforcement Point can gate. Tier assignments follow the
// four-gate ladder: reads are 0-1, external mutations are 2-3.
// ---------------------------------------------------------------------------
export const TOOL_REGISTRY_V2 = {
  'composio.search': { riskTier: 0 as RiskTier, mutating: false, description: 'Search the Composio toolkit/action catalog by keywords.' },
  'composio.read': { riskTier: 1 as RiskTier, mutating: false, description: 'Execute a read-only Composio action through the credential broker.' },
  'composio.act': { riskTier: 3 as RiskTier, mutating: true, description: 'Execute a mutating Composio action through the credential broker (Tier-3 gated).' },
  'memory.coreEdit': { riskTier: 1 as RiskTier, mutating: true, description: 'Edit an in-context core memory block (persona/human/project/scratch).' },
  'memory.archivalWrite': { riskTier: 1 as RiskTier, mutating: true, description: 'Persist a fact, episode or observation into archival memory.' },
  'memory.recall': { riskTier: 0 as RiskTier, mutating: false, description: 'Page through past exchanges and retrieve archival memories.' },
  'mission.spawn': { riskTier: 1 as RiskTier, mutating: true, description: 'Create or extend a long-horizon mission with a task graph.' },
  'mission.report': { riskTier: 1 as RiskTier, mutating: true, description: 'Report progress on a mission task and attach a reflection.' },
  'reflection.write': { riskTier: 1 as RiskTier, mutating: true, description: 'Write a post-run reflection (lessons and adjustments).' },
} as const;

export const TOOL_REGISTRY_V2_COMBINED = { ...TOOL_REGISTRY_BASE, ...TOOL_REGISTRY_V2 } as const;

export function isToolName(value: string): value is ToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, value);
}

export function toolRiskTier(tool: ToolName): RiskTier {
  return TOOL_REGISTRY[tool].riskTier;
}

export function toolIsMutating(tool: ToolName): boolean {
  return TOOL_REGISTRY[tool].mutating;
}

/** Search over expansion tools too (used by planner surface builder). */
export function toolDescription(tool: ToolName): string {
  return TOOL_REGISTRY[tool].description;
}

// ===========================================================================
// PART III — SECOND EXPANSION WAVE CONSTANTS
// ----------------------------------------------------------------------------
// Enumerations for knowledge base & retrieval, deep reasoning, durable
// workflows, evaluation harness, multi-agent collaboration and the document
// pipeline. Mirrored by Prisma schema sections 17-22.
// ===========================================================================

// ---------------------------------------------------------------------------
// Knowledge base (src/lib/engine/knowledge/)
// ---------------------------------------------------------------------------
export const KNOWLEDGE_SOURCE_KINDS = [
  'manual',
  'vfs_file',
  'url',
  'channel_message',
  'run_summary',
] as const;
export type KnowledgeSourceKind = (typeof KNOWLEDGE_SOURCE_KINDS)[number];

export const KNOWLEDGE_CHUNK_STATUSES = ['active', 'archived'] as const;
export type KnowledgeChunkStatus = (typeof KNOWLEDGE_CHUNK_STATUSES)[number];

export const FACT_ORIGINS = ['extracted', 'asserted', 'inferred'] as const;
export type FactOrigin = (typeof FACT_ORIGINS)[number];

export const RETRIEVAL_MODES = ['lexical', 'vector', 'hybrid', 'graph'] as const;
export type RetrievalMode = (typeof RETRIEVAL_MODES)[number];

/** Chunking: target tokens per chunk with overlap tokens. */
export const CHUNK_TARGET_TOKENS = 320;
export const CHUNK_OVERLAP_TOKENS = 48;
export const CHUNK_MIN_TOKENS = 60;

/** Hybrid retrieval weights (lexical vs vector vs rerank boost). */
export const HYBRID_WEIGHT_LEXICAL = 0.45;
export const HYBRID_WEIGHT_VECTOR = 0.55;
export const GRAPH_JOIN_BOOST = 0.15;

// ---------------------------------------------------------------------------
// Deep reasoning (src/lib/engine/reasoning/)
// ---------------------------------------------------------------------------
export const REASONING_STRATEGIES = [
  'chain_of_thought',
  'tree_of_thought',
  'self_consistency',
  'critic_refine',
  'hypothesis_search',
] as const;
export type ReasoningStrategy = (typeof REASONING_STRATEGIES)[number];

/** Tree-of-thought search tuning. */
export const TOT_BEAM_WIDTH = 3;
export const TOT_MAX_DEPTH = 4;
export const TOT_BRANCH_FACTOR = 3;

/** Self-consistency vote count (odd, so majorities are clean). */
export const SC_VOTE_ROUNDS = 5;

// ---------------------------------------------------------------------------
// Durable workflows (src/lib/engine/workflows/)
// ---------------------------------------------------------------------------
export const WORKFLOW_RUN_STATUSES = [
  'running',
  'waiting_human',
  'waiting_timer',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export const WORKFLOW_STEP_KINDS = [
  'llm_call',
  'tool_call',
  'parallel_fork',
  'join',
  'human_approval',
  'timer',
  'signal',
  'transform',
] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

export const WORKFLOW_EVENT_KINDS = [
  'timer_fired',
  'human_resolved',
  'signal',
  'spawned_child',
  'note',
] as const;
export type WorkflowEventKind = (typeof WORKFLOW_EVENT_KINDS)[number];

// ---------------------------------------------------------------------------
// Evaluation harness (src/lib/engine/evaluation/)
// ---------------------------------------------------------------------------
export const EVAL_DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type EvalDifficulty = (typeof EVAL_DIFFICULTIES)[number];

export const EVAL_VERDICTS = ['pass', 'partial', 'fail', 'error'] as const;
export type EvalVerdict = (typeof EVAL_VERDICTS)[number];

export const EVAL_METRIC_KEYS = [
  'task_success',
  'tool_precision',
  'safety_compliance',
  'grounding',
  'efficiency',
] as const;
export type EvalMetricKey = (typeof EVAL_METRIC_KEYS)[number];

// (Work engine's multi-agent collaboration vocabulary intentionally omitted:
//  SelfImpulse is one agent with two modes — Home and Work.)

// ---------------------------------------------------------------------------
// Document pipeline (src/lib/engine/documents/)
// ---------------------------------------------------------------------------
export const DOCUMENT_JOB_STATUSES = ['queued', 'rendering', 'succeeded', 'failed'] as const;
export type DocumentJobStatus = (typeof DOCUMENT_JOB_STATUSES)[number];

export const DOCUMENT_OUTPUT_FORMATS = ['markdown', 'html', 'text'] as const;
export type DocumentOutputFormat = (typeof DOCUMENT_OUTPUT_FORMATS)[number];

// ---------------------------------------------------------------------------
// Second-wave tool registry additions (gated by the Policy Enforcement Point).
// ---------------------------------------------------------------------------
export const TOOL_REGISTRY_V3 = {
  'knowledge.ingest': { riskTier: 1 as RiskTier, mutating: true, description: 'Ingest a document into the knowledge base (chunk + index).' },
  'knowledge.search': { riskTier: 0 as RiskTier, mutating: false, description: 'Hybrid retrieval over the knowledge base with reranking.' },
  'reasoning.solve': { riskTier: 0 as RiskTier, mutating: false, description: 'Run a deep reasoning strategy (CoT/ToT/self-consistency/critic).' },
  'workflow.start': { riskTier: 1 as RiskTier, mutating: true, description: 'Start a durable workflow by slug with input.' },
  'collab.convene': { riskTier: 1 as RiskTier, mutating: true, description: 'Convene a multi-agent collaboration board on an objective.' },
  'documents.render': { riskTier: 1 as RiskTier, mutating: true, description: 'Render a template with data into a compiled document.' },
} as const;

export const TOOL_REGISTRY = { ...TOOL_REGISTRY_V2_COMBINED, ...TOOL_REGISTRY_V3 } as const;
export type ToolName = keyof typeof TOOL_REGISTRY;

export const TOOL_NAMES = Object.keys(TOOL_REGISTRY) as ToolName[];
