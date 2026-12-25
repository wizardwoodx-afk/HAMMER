/**
 * Shared vocabulary for tool execution contracts.
 *
 * The types below are the stable shapes exchanged by a tool, its caller and
 * the postcondition check that follows an execution. Argument readers and the
 * tokenizer keep the same file because every consumer needs the same strict
 * narrowing rules over untrusted payloads.
 */

import type { ApprovalCard, EgressDecision, InboxPayload } from '../../shared/apiContracts';
import { TOOL_REGISTRY, type ChannelOrigin, type InboxKind, type RiskTier, type ToolName } from '../../shared/domainConstants';
import type { Result } from '../types';

// ---------------------------------------------------------------------------
// Execution vocabulary
// ---------------------------------------------------------------------------

/** Postcondition contract attached to mutating tool executions. */
export interface ToolPostcondition {
  readonly check: string;
  readonly passed: boolean;
  readonly evidence: string;
}

/** An artifact row the tool directly wrote. */
export interface ToolArtifactRef {
  readonly id: string;
  readonly title: string;
  readonly format: string;
  readonly revision: number;
}

/** Draft content the tool produced that should land on the artifact canvas. */
export interface ToolArtifactHint {
  readonly title: string;
  readonly format: string;
  readonly content: string;
}

/** An item the caller should create as a tool side-effect. */
export interface ToolInboxHint {
  readonly kind: InboxKind;
  readonly title: string;
  readonly summary: string;
  readonly payload: InboxPayload;
}

/** Everything a tool execution may report back. */
export interface ToolExecOutput {
  readonly output: string;
  readonly postcondition: ToolPostcondition | null;
  readonly mutatedPaths?: ReadonlyArray<string>;
  readonly snapshot?: { readonly id: string; readonly reason: string };
  readonly artifactRefs?: ReadonlyArray<ToolArtifactRef>;
  readonly artifactHints?: ReadonlyArray<ToolArtifactHint>;
  readonly inboxHint?: ToolInboxHint;
}

/** Caller context a policy enforcement point needs before execution. */
export interface AgentToolContext {
  readonly workspaceId: string;
  readonly actorIdentity: string;
  readonly channelOrigin: ChannelOrigin;
  readonly taintedPointers?: ReadonlyArray<string>;
}

/** A previously resolved approval authorizing this exact execution. */
export interface PreApprovedInfo {
  readonly approvalId: string;
  readonly canonicalHash: string;
  readonly card?: ApprovalCard | null;
}

/** Input delivered to a single tool execution. */
export interface ToolExecuteInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly args: unknown;
  readonly ctx: AgentToolContext;
  readonly preApproved?: PreApprovedInfo;
}

/** One tool. `alwaysGate` forces the approval path before execution. */
export interface ToolSpec {
  readonly name: ToolName;
  readonly alwaysGate?: boolean;
  describe(args: unknown): string;
  execute(input: ToolExecuteInput): Promise<Result<ToolExecOutput>>;
}

/** Result of an execution: allowed, gated on a human, or denied. */
export type ToolExecution =
  | {
      readonly outcome: 'ok';
      readonly output: string;
      readonly postcondition: ToolPostcondition | null;
      readonly mutatedPaths: ReadonlyArray<string>;
      readonly snapshot?: { readonly id: string; readonly reason: string };
      readonly artifactRefs: ReadonlyArray<ToolArtifactRef>;
      readonly artifactHints: ReadonlyArray<ToolArtifactHint>;
      readonly approvalId: string | null;
      readonly tier: RiskTier;
    }
  | { readonly outcome: 'gated'; readonly approvalId: string; readonly card: ApprovalCard; readonly inboxItemId: string | null }
  | { readonly outcome: 'denied'; readonly reason: string; readonly tier: RiskTier };

/** Decision shape returned by a policy enforcement point. */
export interface PolicyDecision {
  readonly action: 'allow' | 'gate' | 'deny';
  readonly tier: RiskTier;
  readonly canonicalHash: string;
  readonly reason: string;
  readonly approvalId?: string;
  readonly egress?: EgressDecision;
}

// ---------------------------------------------------------------------------
// Postcondition builders
// ---------------------------------------------------------------------------

/** Build a passing postcondition verdict. */
export function pcPassed(check: string, evidence: string): ToolPostcondition {
  return { check, passed: true, evidence };
}

/** Build a failing postcondition verdict. */
export function pcFailed(check: string, evidence: string): ToolPostcondition {
  return { check, passed: false, evidence };
}

// ---------------------------------------------------------------------------
// Strict narrowing over unknown arguments
// ---------------------------------------------------------------------------

/** Return a plain record for an object value, or null for everything else. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  // SAFETY: the guards above exclude every non-object and every array.
  return value as Record<string, unknown>;
}

/** Read a string argument, falling back when the field is missing or wrong. */
export function argString(rec: Record<string, unknown>, key: string, fallback = ''): string {
  const value = rec[key];
  return typeof value === 'string' ? value : fallback;
}

/** Read a finite number argument, falling back on invalid values. */
export function argNumber(rec: Record<string, unknown>, key: string, fallback: number): number {
  const value = rec[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Read a boolean argument, falling back when the field is missing or wrong. */
export function argBool(rec: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = rec[key];
  return typeof value === 'boolean' ? value : fallback;
}

// ---------------------------------------------------------------------------
// Tokenizer (shared by relevance scoring and prompt construction)
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from', 'has', 'have',
  'how', 'i', 'in', 'is', 'it', 'its', 'me', 'my', 'of', 'on', 'or', 'our', 'please',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'this', 'to', 'up', 'us',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
  'you', 'your', 'all', 'any', 'can', 'do', 'does', 'find', 'get', 'give', 'into', 'no',
  'not', 'some', 'than', 'also', 'about', 'over', 'under', 'make', 'want', 'need',
]);

/** Lowercased significant tokens: alphanumeric runs minus stopwords. */
export function tokenize(text: string): string[] {
  const raw = text.toLowerCase().split(/[^a-z0-9_.-]+/).filter((token) => token.length >= 2);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    const trimmed = token.replace(/^[._-]+|[._-]+$/g, '');
    if (trimmed.length < 2 || STOPWORDS.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Build a compact search query from free text. */
export function searchQueryFrom(text: string, maxChars = 80): string {
  const query = tokenize(text).slice(0, 8).join(' ').trim();
  return query.length > 0 ? query.slice(0, maxChars) : text.trim().slice(0, maxChars);
}

// ---------------------------------------------------------------------------
// Tool catalog surface
// ---------------------------------------------------------------------------

/** Tier label for output surfaces. */
export function tierLabel(tier: RiskTier): string {
  return `T${tier}`;
}

/** Default tier for a tool name from the registry. */
export function toolTier(toolName: ToolName): RiskTier {
  return TOOL_REGISTRY[toolName].riskTier;
}

/** Compact, deterministic catalog listing for a prompt. */
export function toolCatalogSummary(): string {
  return Object.entries(TOOL_REGISTRY)
    .map(([name, spec]) => `- ${name} (${tierLabel(spec.riskTier)}, ${spec.mutating ? 'mutating' : 'read-only'}): ${spec.description}`)
    .join('\n');
}
