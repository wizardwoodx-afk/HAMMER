/**
 * Home by SelfImpulse
 * src/core/types.ts - the shared type contract of the entire agent core.
 *
 * Every system, tool family, provider adapter, and guardian in Home
 * speaks through these interfaces. The contract is deliberately small at
 * the seams and rich at the edges: anything that plugs into the engine
 * implements SystemModule or ToolDefinition, and everything else is data.
 *
 * v10 "The Character Era" adds the upgrade-track contracts: identity
 * files, voice cards, receipts, claims, skills, delegation tokens,
 * reputation entries, epistemic memory, and model routing.
 *
 * (c) SelfImpulse. Private by design.
 */

// ---------------------------------------------------------------------------
// System module contract
// ---------------------------------------------------------------------------

/** The operational family a system belongs to. */
export type SystemKind =
  | 'cognitive' // thinking systems: memory, reasoning, planning...
  | 'operational' // execution systems: task, queue, transfer...
  | 'guardian' // protective systems: safety, sentinel, ethics...
  | 'interface' // boundary systems: communication, language, browser...
  | 'operator' // v9 systems: browser, terminal, goal, voice, safety, logic
  | 'character'; // v10 systems: identity, trust, evolution, orchestration

/** Lifecycle status of a system inside the engine. */
export type SystemStatus =
  | 'uninitialized'
  | 'ready'
  | 'running'
  | 'degraded'
  | 'stopped'
  | 'failed';

/** Immutable description of a system, registered with the engine. */
export interface SystemDescriptor {
  /** Stable machine id, e.g. "memory", "browser", "goal". */
  id: string;
  /** Human name, e.g. "Memory System". */
  name: string;
  /** Semver of the system itself. */
  version: string;
  kind: SystemKind;
  /** One-paragraph explanation of what the system does. */
  description: string;
  /** Release wave the system shipped in: v3..v10. */
  wave: string;
}

/** Runtime context handed to every system on initialize. */
export interface SystemContext {
  bus: EventBus;
  logger: Logger;
  /** Monotonic milliseconds; use for durations and budgets. */
  clock(): number;
  /** Wall-clock timestamp; use for anything a human reads. */
  now(): Date;
  /** Read-only environment view (already redacted of secrets). */
  env: Readonly<Record<string, string>>;
  /** The engine's shared resource budget. */
  budget: ResourceBudget;
}

/** A single event flowing through the engine bus. */
export interface SystemEvent {
  type: string;
  source: string;
  payload: unknown;
  at: number;
  seq: number;
}

/** A point-in-time health snapshot of one system. */
export interface SystemSnapshot {
  id: string;
  name: string;
  version: string;
  status: SystemStatus;
  metrics: Record<string, number | string | boolean>;
  details?: Record<string, unknown>;
}

/**
 * The unit of composition. Every capability in Home is a SystemModule.
 * Systems are small, focused, and observable; the engine wires them together.
 */
export interface SystemModule {
  descriptor: SystemDescriptor;
  initialize(ctx: SystemContext): Promise<void> | void;
  start?(): Promise<void> | void;
  stop?(): Promise<void> | void;
  /** React to engine events; keep handlers fast and non-throwing. */
  onEvent?(event: SystemEvent): void;
  /** Called by the engine heartbeat for time-driven behavior. */
  onTick?(tick: EngineTick): void;
  snapshot(): SystemSnapshot;
}

/** Heartbeat payload the engine broadcasts on a fixed cadence. */
export interface EngineTick {
  index: number;
  at: number;
  uptimeMs: number;
  budget: BudgetSpent;
}

/** Registry of live systems owned by the engine. */
export interface SystemRegistry {
  register(module: SystemModule): void;
  get(id: string): SystemModule | undefined;
  require(id: string): SystemModule;
  list(): SystemDescriptor[];
  snapshots(): SystemSnapshot[];
}

// ---------------------------------------------------------------------------
// Event bus
// ---------------------------------------------------------------------------

export type EventHandler = (event: SystemEvent) => void;

export interface EventBus {
  emit(type: string, source: string, payload?: unknown): SystemEvent;
  /** Subscribe with a glob-ish pattern: "goal.*", "voice.violation", "*". */
  subscribe(pattern: string, handler: EventHandler): () => void;
  history(limit?: number): SystemEvent[];
  stats(): { emitted: number; handlers: number; patterns: string[] };
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  child(scope: string): Logger;
  trace(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** Risk classification used by the safety system and consent gates. */
export type ToolRisk = 'low' | 'medium' | 'high' | 'critical';

/** Capability tags the policy engine can grant or deny. */
export type ToolCapability =
  | 'fs.read'
  | 'fs.write'
  | 'fs.watch'
  | 'fs.delete'
  | 'net.request'
  | 'net.listen'
  | 'process.spawn'
  | 'process.signal'
  | 'browser.read'
  | 'browser.control'
  | 'terminal.read'
  | 'terminal.control'
  | 'desktop.read'
  | 'desktop.control'
  | 'clipboard.read'
  | 'clipboard.write'
  | 'notify'
  | 'schedule'
  | 'message.agent'
  | 'message.user'
  | 'model.invoke';

/** A minimal, JSON-schema-flavored input description for a tool. */
export interface ToolSchema {
  type: 'object';
  properties: Record<string, ToolSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolSchemaProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'enum';
  description: string;
  enum?: string[];
  items?: ToolSchemaProperty;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

/** Everything the engine needs to expose, gate, and run a tool. */
export interface ToolDefinition {
  /** Short machine name, e.g. "navigate". */
  name: string;
  /** Namespace the tool lives under, e.g. "browser", "terminal". */
  namespace: string;
  /** One-paragraph description aimed at the model. */
  description: string;
  /** One-line summary aimed at humans in logs. */
  summary: string;
  inputSchema: ToolSchema;
  /** Shape of the output, described in prose. */
  outputShape?: string;
  capabilities: ToolCapability[];
  risk: ToolRisk;
  /** True when the consent gate must ask the user before execution. */
  requiresConsent: boolean;
  /** The exact sentence shown to the user when consent is required. */
  consentPrompt?: string;
  /** True when repeating the call with the same input is safe. */
  idempotent: boolean;
  execute(input: ToolInput, ctx: ToolContext): Promise<ToolResult>;
}

export type ToolInput = Record<string, unknown>;

/** Runtime context a tool receives. Everything a tool may touch is here. */
export interface ToolContext {
  logger: Logger;
  bus: EventBus;
  clock(): number;
  consent: ConsentGate;
  policy: PolicyCheck;
  /** Workspace jail; all fs paths are resolved and contained through it. */
  workspace: WorkspaceScope;
  budget: ResourceBudget;
  /** Call id for idempotency and audit correlation. */
  callId: string;
}

export interface ToolResult {
  ok: boolean;
  output?: unknown;
  error?: ToolError;
  /** Human-readable proof of what happened, surfaced to the transcript. */
  evidence?: string[];
  meta?: Record<string, unknown>;
}

export interface ToolError {
  code: string;
  message: string;
  retryable: boolean;
  remediation?: string;
}

/** Registry of all tool families. */
export interface ToolRegistry {
  register(tools: ToolDefinition[]): void;
  resolve(qualified: string): ToolDefinition | undefined;
  /** "browser.navigate" -> ToolDefinition. Throws a typed error if absent. */
  require(qualified: string): ToolDefinition;
  list(namespace?: string): ToolDescriptorLite[];
  namespaces(): string[];
  catalog(): ToolDescriptorLite[];
}

/** Flat, serializable form of a tool for catalogs and telemetry. */
export interface ToolDescriptorLite {
  name: string;
  namespace: string;
  qualified: string;
  summary: string;
  risk: ToolRisk;
  capabilities: ToolCapability[];
  requiresConsent: boolean;
  idempotent: boolean;
}

// ---------------------------------------------------------------------------
// Consent, policy, workspace (the safety seams)
// ---------------------------------------------------------------------------

export type ConsentDecision = 'granted' | 'denied' | 'deferred' | 'already-granted';

export interface ConsentRequest {
  id: string;
  action: string;
  /** Plain sentence describing exactly what will happen. */
  summary: string;
  risk: ToolRisk;
  capabilities: ToolCapability[];
  scope?: string[];
}

/** Standing consent the user granted once and can revoke. */
export interface StandingConsent {
  scope: string;
  grantedAt: number;
  expiresAt?: number;
  note?: string;
}

export interface ConsentGate {
  /** Ask now. Resolves when the user answers or a timeout defers. */
  request(req: ConsentRequest): Promise<ConsentDecision>;
  hasStandingConsent(scope: string): boolean;
  grantStanding(scope: string, note?: string): void;
  revokeStanding(scope: string): void;
  listStanding(): StandingConsent[];
}

export interface PolicyVerdict {
  allowed: boolean;
  reason: string;
  constraints?: string[];
}

export interface PolicyCheck {
  assert(capability: ToolCapability, scope?: string): PolicyVerdict;
  /** Scope a capability down before asserting, e.g. fs.write to one path. */
  constrain(capability: ToolCapability, scope: string): PolicyCheck;
}

/** Filesystem jail rooted at the agent workspace. */
export interface WorkspaceScope {
  root: string;
  /** True when the path is inside the jail after normalization. */
  contains(path: string): boolean;
  /** Resolve and contain; returns null when the path escapes the jail. */
  resolve(path: string): string | null;
  /** Child scope pinned to a subfolder; used by tools and goals. */
  scope(prefix: string): WorkspaceScope;
}

// ---------------------------------------------------------------------------
// Resource budget
// ---------------------------------------------------------------------------

export interface ResourceBudget {
  maxToolCalls: number;
  maxWallClockMs: number;
  maxBytesRead: number;
  maxBytesWritten: number;
  spent: BudgetSpent;
  /** Record usage; returns false when the budget is exhausted. */
  charge(entry: Partial<BudgetSpent>): boolean;
  exhausted(): boolean;
  remaining(): BudgetSpent;
}

export interface BudgetSpent {
  toolCalls: number;
  wallClockMs: number;
  bytesRead: number;
  bytesWritten: number;
}

// ---------------------------------------------------------------------------
// Providers - the Unified Agent Link (UAL)
// ---------------------------------------------------------------------------

export type ProviderFamily =
  | 'openai-compatible'
  | 'anthropic-compatible'
  | 'local-server'
  | 'custom-agent'
  | 'builtin';

export interface ProviderDescriptor {
  id: string;
  family: ProviderFamily;
  displayName: string;
  /** e.g. "https://api.example.com/v1" or "stdio:my-agent". */
  endpoint: string;
  capabilities: ProviderCapability[];
}

export type ProviderCapability =
  | 'chat'
  | 'streaming'
  | 'tools'
  | 'vision'
  | 'reasoning'
  | 'sessions'
  | 'steering'
  | 'compaction';

export interface ProviderHealth {
  ok: boolean;
  latencyMs?: number;
  detail?: string;
  checkedAt: number;
}

/** Adapter that speaks UAL to one family of model backends. */
export interface ProviderAdapter {
  descriptor: ProviderDescriptor;
  initialize(config: ProviderConfig): Promise<void>;
  openSession(config: SessionConfig): Promise<ProviderSession>;
  health(): Promise<ProviderHealth>;
  close(): Promise<void>;
}

export interface ProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  headers?: Record<string, string>;
  timeouts?: { connectMs?: number; requestMs?: number };
}

export interface SessionConfig {
  /** Stable id so sessions survive provider restarts. */
  sessionId: string;
  model?: string;
  settings?: Record<string, unknown>;
  /** Tool catalog advertised to the provider. */
  tools?: ToolDefinition[];
}

export interface ProviderTurn {
  messages: ProviderMessage[];
  settings?: Record<string, unknown>;
  /** Mid-turn steering text appended by the user or engine. */
  steer?: string;
}

export type ProviderMessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface ProviderMessage {
  role: ProviderMessageRole;
  content: ProviderContent[];
  name?: string;
  toolCallId?: string;
}

export type ProviderContent =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; data: string }
  | { type: 'toolCall'; id: string; name: string; input: ToolInput }
  | { type: 'toolResult'; callId: string; result: ToolResult };

export type ProviderEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'toolCall'; id: string; name: string; input: ToolInput }
  | { type: 'usage'; tokensIn: number; tokensOut: number }
  | { type: 'planUpdate'; steps: PlanStep[] }
  | { type: 'permissionRequest'; id: string; tool: string; summary: string }
  | { type: 'done'; finishReason: string }
  | { type: 'error'; error: ToolError };

export interface ProviderSession {
  id: string;
  send(turn: ProviderTurn): AsyncIterable<ProviderEvent>;
  interrupt(): Promise<void>;
  /** Compact history before the context window overflows. */
  compact?(): Promise<void>;
  close(): Promise<void>;
}

export interface PlanStep {
  id: string;
  description: string;
  status: 'pending' | 'active' | 'done' | 'failed';
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

/** The two products-in-one. Voice never changes; rhythm does. */
export type AgentMode = 'co-think' | 'co-work';

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  instructions: string;
  mode: AgentMode;
  avatar?: string;
  createdAt: number;
  updatedAt: number;
  providerId?: string;
  model?: string;
}

export type ThreadStatus = 'idle' | 'thinking' | 'acting' | 'waiting-user' | 'archived';

export interface ThreadMessage {
  id: string;
  role: ProviderMessageRole;
  text: string;
  at: number;
  attachments?: Attachment[];
  toolCalls?: string[];
}

export interface Attachment {
  id: string;
  name: string;
  bytes: number;
  mediaType: string;
  /** Path inside the workspace jail, never an absolute outside path. */
  path: string;
}

export interface AgentThread {
  id: string;
  agentId: string;
  title: string;
  status: ThreadStatus;
  createdAt: number;
  updatedAt: number;
  messages: ThreadMessage[];
}

// ---------------------------------------------------------------------------
// Queues
// ---------------------------------------------------------------------------

export type QueueStatus =
  | 'pending'
  | 'active'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface QueueEnvelope {
  id: string;
  agentId: string;
  kind: 'user-message' | 'agent-message' | 'routine' | 'goal-step' | 'transfer';
  payload: unknown;
  enqueuedAt: number;
  startedAt?: number;
  settledAt?: number;
  attempts: number;
  status: QueueStatus;
  error?: string;
}

export interface QueueControls {
  pause(): void;
  resume(): void;
  cancel(envelopeId: string): boolean;
  size(): number;
  depth(): { pending: number; active: number; paused: number };
}

// ---------------------------------------------------------------------------
// Messaging (agent-to-agent)
// ---------------------------------------------------------------------------

export interface MailboxMessage {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  body: string;
  kind: 'note' | 'task' | 'reply' | 'reaction' | 'file';
  inReplyTo?: string;
  reactions?: Record<string, number>;
  attachment?: Attachment;
  createdAt: number;
  deliveredAt?: number;
  readAt?: number;
}

export type ChannelRole = 'owner' | 'delegate' | 'observer' | 'member';

export interface ChannelMember {
  agentId: string;
  role: ChannelRole;
  joinedAt: number;
}

export interface ChannelTaskState {
  ownerId: string;
  delegatedTo?: string;
  status: 'open' | 'in-progress' | 'blocked' | 'done' | 'archived';
}

export interface Channel {
  id: string;
  name: string;
  members: ChannelMember[];
  history: MailboxMessage[];
  task: ChannelTaskState;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Goals - /GOAL mode
// ---------------------------------------------------------------------------

export type GoalPhase =
  | 'drafting'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'blocked'
  | 'achieved'
  | 'abandoned'
  | 'paused';

export type GoalCriterionKind = 'artifact' | 'check' | 'command' | 'state';

/** One independently verifiable condition of success. */
export interface GoalCriterion {
  id: string;
  description: string;
  kind: GoalCriterionKind;
  /** Tool call(s) that can verify this criterion, if any. */
  verifyWith?: { tool: string; input: ToolInput };
  verified: boolean;
  evidence?: string[];
}

/** Why a goal is blocked, so the user can act in one glance. */
export interface GoalBlocker {
  kind: 'missing-consent' | 'missing-credential' | 'ambiguous-criterion'
      | 'destructive-action' | 'budget-exhausted' | 'external-dependency'
      | 'contradiction' | 'unknown';
  detail: string;
  suggestedUnblock?: string;
}

export interface GoalSpec {
  id: string;
  /** The user's own words. */
  statement: string;
  successCriteria: GoalCriterion[];
  constraints: string[];
  budget: ResourceBudget;
  deadlineMs?: number;
  createdAt: number;
  mode: AgentMode;
}

export interface GoalMilestone {
  id: string;
  description: string;
  status: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
  criteriaIds: string[];
}

export interface GoalProgress {
  goalId: string;
  phase: GoalPhase;
  percent: number;
  milestones: GoalMilestone[];
  blockers: GoalBlocker[];
  nextAction: string;
  journalSize: number;
}

/** One line in the immutable goal journal. */
export interface GoalJournalEntry {
  seq: number;
  at: number;
  kind: 'note' | 'plan' | 'action' | 'result' | 'verify' | 'block' | 'unblock' | 'checkpoint';
  text: string;
  data?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Voice - the SelfImpulse core voice
// ---------------------------------------------------------------------------

export type VoiceDimension =
  | 'substance'
  | 'brevity'
  | 'specificity'
  | 'warmth'
  | 'honesty'
  | 'restraint'
  | 'respect'
  | 'clarity';

export type VoiceSeverity = 'info' | 'warn' | 'error';

export interface VoiceRule {
  id: string;
  category: 'banned-phrase' | 'hype-word' | 'filler' | 'formatting' | 'punctuation'
          | 'sentence' | 'specificity' | 'tone' | 'mode' | 'privacy' | 'security';
  severity: VoiceSeverity;
  description: string;
  /** Regex used by the lint pass, when the rule is textual. */
  pattern?: string;
  /** Suggested replacement shown to the model and the user. */
  suggestion?: string;
}

export interface VoiceViolation {
  ruleId: string;
  severity: VoiceSeverity;
  /** [start, end) character span in the original text. */
  span: [number, number];
  matched: string;
  suggestion: string;
  explanation: string;
}

export interface VoiceScore {
  overall: number;
  dimensions: Record<VoiceDimension, number>;
  violations: VoiceViolation[];
  verdict: 'on-voice' | 'near-voice' | 'off-voice';
}

/** One training pair from the corpus. */
export interface VoiceExample {
  id: string;
  category: string;
  situation: string;
  prompt: string;
  /** The generic response we train away from. */
  genericResponse: string;
  /** The response in the SelfImpulse voice. */
  voiceResponse: string;
  /** Rule ids exercised by this pair. */
  rules: string[];
  /** Why the voice version works, in one or two sentences. */
  why: string;
  mode?: AgentMode;
}

// ---------------------------------------------------------------------------
// Safety
// ---------------------------------------------------------------------------

export type SafetyTier = 'safe' | 'caution' | 'unsafe' | 'blocked';

export interface SafetyVerdict {
  tier: SafetyTier;
  reasons: string[];
  requiresConsent: boolean;
  /** Payload with untrusted spans stripped or neutralized. */
  sanitizedPayload?: unknown;
}

export type InjectionKind =
  | 'instruction-override'
  | 'credential-solicitation'
  | 'exfiltration-request'
  | 'tool-hijack'
  | 'social-engineering'
  | 'markup-confusion';

export interface InjectionFinding {
  kind: InjectionKind;
  /** [start, end) span inside the untrusted content. */
  span: [number, number];
  excerpt: string;
  confidence: number;
  /** The calm one-liner the agent says to the user. */
  calmNotice: string;
}

// ---------------------------------------------------------------------------
// Logic - rules, conditions, constraints
// ---------------------------------------------------------------------------

export type ConditionOp =
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'startsWith' | 'endsWith' | 'matches'
  | 'in' | 'exists' | 'between' | 'empty' | 'true';

export interface LogicCondition {
  kind: 'field' | 'all' | 'any' | 'not' | 'custom';
  field?: string;
  op?: ConditionOp;
  value?: unknown;
  all?: LogicCondition[];
  any?: LogicCondition[];
  not?: LogicCondition;
  /** Name resolved from the custom condition registry. */
  predicate?: string;
}

export interface LogicAction {
  kind: 'emit' | 'set-flag' | 'clear-flag' | 'block-tool' | 'require-consent'
      | 'adjust-budget' | 'notify-user' | 'run-tool' | 'log';
  target?: string;
  params?: Record<string, unknown>;
}

export interface LogicRule {
  id: string;
  name: string;
  priority: number;
  when: LogicCondition;
  then: LogicAction[];
  unless?: LogicCondition;
  tags?: string[];
  enabled: boolean;
}

export interface ConstraintViolation {
  ruleId: string;
  detail: string;
  severity: VoiceSeverity;
}

// ---------------------------------------------------------------------------
// v10 - Identity file system (SOUL.md pattern)
// ---------------------------------------------------------------------------

/** Which identity file a proposal targets. */
export type IdentityFileKind = 'soul' | 'style' | 'skill' | 'memory';

/** How mutable an identity file is. */
export type IdentityMutability =
  | 'human-governed' // SOUL.md: agent may propose, human must approve
  | 'approval-gated' // STYLE.md / SKILL.md: agent edits queue for approval
  | 'append-mostly'; // MEMORY.md: agent appends freely, edits gated

export interface IdentityFile {
  kind: IdentityFileKind;
  /** File name, e.g. "SOUL.md". */
  fileName: string;
  /** Current content, markdown. */
  content: string;
  /** Monotonic version, incremented on each applied edit. */
  version: number;
  mutability: IdentityMutability;
  /** SHA-256 of current content, for cache-key stability. */
  contentHash: string;
  updatedAt: number;
}

/** A proposed edit waiting in the human approval queue. */
export interface IdentityEditProposal {
  id: string;
  fileKind: IdentityFileKind;
  /** Unchanged context lines before the edit, for review. */
  before: string;
  /** The proposed replacement text. */
  after: string;
  /** Plain-language rationale the agent must supply. */
  rationale: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  proposedAt: number;
  decidedAt?: number;
  decidedBy?: 'user';
  /** Version the file was at when proposed; stale proposals are re-based. */
  baseVersion: number;
}

/** The rendered identity block injected as a stable cacheable prefix. */
export interface IdentityBlock {
  files: IdentityFile[];
  renderedMarkdown: string;
  /** Stable hash of the block; changes only when identity changes. */
  cacheKey: string;
  totalChars: number;
  renderedAt: number;
}

// ---------------------------------------------------------------------------
// v10 - Voice Card + Tone Matrix
// ---------------------------------------------------------------------------

export interface VoiceCardRule {
  id: string;
  rule: string;
  enforcement: 'hard' | 'soft';
}

export interface ToneMatrixEntry {
  scenario: string;
  tone: string;
  priorities: string[];
  /** Golden example ids to retrieve as style anchors. */
  styleAnchors: string[];
}

export interface GoldenExample {
  id: string;
  scenario: string;
  /** The actual best-output text. */
  text: string;
  notes: string;
}

export interface VoiceCard {
  role: string;
  voiceRules: VoiceCardRule[];
  toneMatrix: ToneMatrixEntry[];
  bannedLanguage: string[];
  goldenExamples: GoldenExample[];
  truthRules: string[];
  version: number;
}

// ---------------------------------------------------------------------------
// v10 - Personas (fluid personality)
// ---------------------------------------------------------------------------

export type PersonaName =
  | 'planner' | 'tutor' | 'coach' | 'analyst' | 'concierge' | 'researcher';

export type PersonaIntensity = 'low' | 'medium' | 'high';

export interface PersonaDecision {
  persona: PersonaName;
  intensity: PersonaIntensity;
  reasoning: string;
  selectedAt: number;
  /** Cues that drove the selection, for audit. */
  cues: { scenario: string; urgency: 'low' | 'normal' | 'high'; userEmotion: string };
}

// ---------------------------------------------------------------------------
// v10 - Receipts and epistemic trust
// ---------------------------------------------------------------------------

export interface ToolReceipt {
  receiptId: string;
  toolId: string;
  /** SHA-256 of the canonicalized args JSON. */
  argsHash: string;
  /** SHA-256 of the canonicalized output JSON. */
  outputHash: string;
  resultCount: number;
  timestamp: string;
  agentId: string;
  sessionId: string;
  /** HMAC-SHA256 over the receipt fields; key held in the secure store. */
  signature: string;
  ok: boolean;
  durationMs: number;
}

export type ClaimCategory =
  | 'direct-observation' // direct tool output
  | 'inference' // derived from tool data
  | 'cited-source' // external source cited
  | 'absence' // claim that something does not exist
  | 'ungrounded'; // no evidence

export interface ClaimFinding {
  /** The claim sentence, clipped. */
  text: string;
  span: [number, number];
  category: ClaimCategory;
  /** Receipt id when verifiable, else null. */
  receiptId?: string;
  verified: boolean;
  /** Plain explanation shown with the trust badge. */
  note: string;
}

export type TrustLevel = 'verified' | 'inferred' | 'unverified' | 'flagged';

// ---------------------------------------------------------------------------
// v10 - Skills (self-evolving procedural library)
// ---------------------------------------------------------------------------

export interface SkillRecord {
  skillId: string;
  name: string;
  version: number;
  trigger: string;
  description: string;
  steps: string[];
  inputs: string[];
  outputs: string[];
  confidence: number;
  successCount: number;
  failureCount: number;
  lastUsed: string | null;
  createdAt: string;
  approved: boolean;
  examples: string[];
  /** Provenance: receipts that shaped this skill. */
  provenance: string[];
}

export interface SkillUsageOutcome {
  skillId: string;
  ok: boolean;
  usedAt: number;
  tokensSpent: number;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// v10 - Portable identity + reputation
// ---------------------------------------------------------------------------

export interface AgentCredential {
  /** DID-style id: did:cothink:<hex>. */
  did: string;
  publicKey: string;
  /** When the credential was issued. */
  issuedAt: number;
  /** The self-issued verifiable credential document. */
  credential: Record<string, unknown>;
}

export interface ReputationEntry {
  entryId: string;
  taskType: string;
  outcome: 'success' | 'partial' | 'failure';
  verifier: string;
  timestamp: string;
  signature: string;
}

export interface ReputationSummary {
  total: number;
  successRate: number;
  byTaskType: Record<string, { total: number; success: number }>;
  since: string;
  did: string;
}

// ---------------------------------------------------------------------------
// v10 - Epistemic memory with expiry
// ---------------------------------------------------------------------------

export type MemoryStatus = 'active' | 'expired' | 'superseded' | 'contradicted';

export interface MemoryEntry {
  memoryId: string;
  content: string;
  source: string;
  timestamp: string;
  validityWindow: { start: string; end: string | null };
  confidence: number;
  status: MemoryStatus;
  supersedes: string[];
  contradictions: string[];
  provenance: string[];
  tier: 'working' | 'episodic' | 'semantic' | 'procedural';
}

// ---------------------------------------------------------------------------
// v10 - Delegation tokens (intent-bound authority)
// ---------------------------------------------------------------------------

export interface DelegationToken {
  tokenId: string;
  agentId: string;
  parentIntent: string;
  allowedScope: string[];
  limits: { maxSpend: number | null; maxActions: number | null };
  expiry: string;
  signature: string;
  hopChain: string[];
}

// ---------------------------------------------------------------------------
// v10 - Model routing (local vs GLM 5.3 cloud)
// ---------------------------------------------------------------------------

export type ReasoningEffort = 'low' | 'high' | 'max';

export type StepClass =
  | 'trivial' // classification, formatting, simple retrieval -> local
  | 'repetitive' // skill replay, memory ops, receipt checks -> local
  | 'implementation' // standard implementation work -> cloud, effort high
  | 'planning' // architecture, planning, hard debugging -> cloud, effort max;

export interface ModelRoute {
  stepClass: StepClass;
  target: 'local' | 'cloud';
  model: string;
  reasoningEffort: ReasoningEffort;
  reason: string;
  decidedAt: number;
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

export type Iso8601 = string;

export interface Ok<T> {
  ok: true;
  value: T;
}

export interface Err<E> {
  ok: false;
  error: E;
}

export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/** Deterministic id generator sufficient for an offline desktop agent. */
let idCounter = 0;
export function makeId(prefix: string): string {
  idCounter += 1;
  const stamp = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 0xffffff).toString(36);
  return `${prefix}_${stamp}${idCounter.toString(36)}${rand}`;
}

/** Sleep that never rejects; used by retries and pacing. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Truncate with an ellipsis, ASCII-safe. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Clamp a number into [low, high]. */
export function clamp(n: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, n));
}
