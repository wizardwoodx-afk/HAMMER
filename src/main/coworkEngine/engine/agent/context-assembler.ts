/**
 * Assembly of the planner prompt from injected run data.
 *
 * The protected system block holds pinned constraints, matched glossary
 * definitions, the workspace scope and the budget statement. It is followed
 * by a rolling window of recent messages and a compact digest of older ones.
 * The current goal, relevant file paths and the tool catalog close the prompt.
 * No storage or transport is read directly; a caller-supplied source provides
 * every fact.
 */

import type { ProviderMessage } from '../llm';
import type {
  GlossaryEntryView,
  PinnedConstraintView,
  RunMessage,
  VfsNodeSummary,
  WorkspaceSummary,
} from '../shared/apiContracts';
import { CONTEXT_WINDOW_MESSAGES } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { searchQueryFrom, tokenize, toolCatalogSummary } from './tools/shared';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

/** Workspace fields used in the scope statement. */
export type AssemblyWorkspace = Pick<WorkspaceSummary, 'name' | 'slug' | 'accessMode' | 'enforcementMode'>;

/** Pinned constraint fields used in the protected block. */
export type AssemblyConstraint = Pick<
  PinnedConstraintView,
  'id' | 'workspaceId' | 'ruleText' | 'rationale' | 'enforcementMode' | 'isActive' | 'createdAt'
>;

/** Glossary fields used for goal matching. */
export type AssemblyGlossary = Pick<
  GlossaryEntryView,
  'canonicalName' | 'synonyms' | 'definitionSqlOrLogic' | 'authoritativeSource' | 'ownerTeam' | 'unit' | 'isVerified'
>;

/** File node fields used for relevance scoring. */
export type AssemblyFile = Pick<VfsNodeSummary, 'path' | 'isDirectory' | 'semanticCategory'>;

/** Message fields used for the rolling window and digest. */
export type AssemblyMessage = Pick<RunMessage, 'role' | 'content' | 'createdAt'>;

/** Data callbacks the assembler consumes instead of touching storage. */
export interface AssemblySource {
  workspace(workspaceId: string): Promise<AssemblyWorkspace | null>;
  nodeCount(workspaceId: string): Promise<number>;
  constraints(workspaceId: string): Promise<readonly AssemblyConstraint[]>;
  noteConstraintsUsed?(ids: readonly string[]): void;
  glossary(workspaceId: string): Promise<readonly AssemblyGlossary[]>;
  spentMicros(runId: string): Promise<number>;
  messages(runId: string): Promise<readonly AssemblyMessage[]>;
  searchFiles?(query: string): Promise<readonly AssemblyFile[]>;
  listFiles?(): Promise<readonly AssemblyFile[]>;
}

/** Input to one assembly. */
export interface AssembleContextInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly goal: string;
  readonly budgetUsdMicros: number;
}

/** The assembled planner prompt and its diagnostics. */
export interface AssembledContext {
  readonly system: string;
  readonly messages: ProviderMessage[];
  readonly digest: string | null;
  readonly relevantFiles: ReadonlyArray<{ path: string; score: number }>;
  readonly constraintCount: number;
  readonly glossaryCount: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DIGEST_MAX_CHARS = 400;
const RELEVANT_FILE_CAP = 12;
const GLOSSARY_CAP = 6;
const CONSTRAINT_CAP = 24;

interface OlderMessage {
  readonly role: string;
  readonly content: string;
}

/** Frequency-extract digest of messages that fell out of the rolling window. */
export function frequencyDigest(older: ReadonlyArray<OlderMessage>): string {
  if (older.length === 0) return '';
  const counts = new Map<string, { count: number; example: string }>();
  for (const message of older) {
    for (const token of tokenize(message.content)) {
      const entry = counts.get(token) ?? { count: 0, example: '' };
      entry.count += 1;
      if (entry.example.length === 0) entry.example = message.content.slice(0, 80);
      counts.set(token, entry);
    }
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([token, entry]) => `${token}(${entry.count})`);
  const roles = new Set(older.map((message) => message.role));
  const head = `Earlier exchange (${older.length} messages, roles: ${[...roles].join('/')}): frequent topics `;
  const digest = `${head}${top.join(', ')}.`;
  return digest.length > DIGEST_MAX_CHARS ? `${digest.slice(0, DIGEST_MAX_CHARS - 1)}…` : digest;
}

/** Map a stored role onto the provider's role vocabulary plus a prefix. */
export function mapRole(role: string): { role: ProviderMessage['role']; prefix: string } {
  switch (role) {
    case 'assistant':
      return { role: 'assistant', prefix: '' };
    case 'system':
      return { role: 'system', prefix: '' };
    case 'tool':
      return { role: 'assistant', prefix: '[tool output] ' };
    case 'interrupt':
    case 'steer':
      return { role: 'user', prefix: `[${role}] ` };
    default:
      return { role: 'user', prefix: '' };
  }
}

/** Score one path by exact token matches and substring occurrences. */
export function scorePath(path: string, goalTokens: ReadonlyArray<string>): number {
  const segments = tokenize(path);
  let score = 0;
  for (const token of goalTokens) {
    if (segments.includes(token)) score += 3;
    else if (path.toLowerCase().includes(token)) score += 1;
  }
  return score;
}

interface ScoredFile {
  readonly path: string;
  readonly score: number;
}

async function relevantFiles(source: AssemblySource, goal: string): Promise<ScoredFile[]> {
  const goalTokens = tokenize(goal);
  const candidates = new Map<string, ScoredFile>();
  const query = searchQueryFrom(goal);
  if (query.length > 0 && source.searchFiles) {
    const searched = await source.searchFiles(query);
    for (const node of searched.slice(0, 40)) {
      candidates.set(node.path, { path: node.path, score: scorePath(node.path, goalTokens) });
    }
  }
  if (candidates.size < RELEVANT_FILE_CAP && source.listFiles) {
    const listed = await source.listFiles();
    for (const node of listed.slice(0, 200)) {
      if (candidates.has(node.path)) continue;
      candidates.set(node.path, { path: node.path, score: scorePath(node.path, goalTokens) });
    }
  }
  return [...candidates.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, RELEVANT_FILE_CAP)
    .map((candidate) => ({ path: candidate.path, score: candidate.score }));
}

/** Match glossary rows against the goal, keeping the six strongest. */
export function matchGlossary(
  rows: ReadonlyArray<AssemblyGlossary>,
  goalTokens: ReadonlyArray<string>,
): AssemblyGlossary[] {
  return rows
    .map((row) => {
      let score = 0;
      for (const token of goalTokens) {
        if (row.canonicalName.toLowerCase().includes(token)) score += 3;
        if (row.synonyms.some((synonym) => synonym.toLowerCase().includes(token))) score += 2;
      }
      return { row, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, GLOSSARY_CAP)
    .map((entry) => entry.row);
}

function formatMicrosUsd(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

/** Assemble a planner prompt from the injected source. */
export async function assembleContext(
  input: AssembleContextInput,
  source: AssemblySource,
): Promise<Result<AssembledContext>> {
  try {
    const goalTokens = tokenize(input.goal);

    // Pinned constraints: newest-active first is avoided by sorting ascending.
    const constraints = (await source.constraints(input.workspaceId))
      .filter((constraint) => constraint.isActive)
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, CONSTRAINT_CAP);
    try {
      source.noteConstraintsUsed?.(constraints.map((constraint) => constraint.id));
    } catch {
      // Usage tracking is observational and must not fail assembly.
    }
    const constraintLines = constraints.length
      ? [
          'PINNED CONSTRAINTS — hard rules, never violate, never compact away:',
          ...constraints.map(
            (constraint, index) =>
              `[C${index + 1}] (${constraint.enforcementMode}${constraint.workspaceId ? ', workspace' : ', global'}) ` +
              `${constraint.ruleText}${constraint.rationale ? ` — because: ${constraint.rationale}` : ''}`,
          ),
        ]
      : ['PINNED CONSTRAINTS — none active.'];

    const matchedGlossary = matchGlossary(await source.glossary(input.workspaceId), goalTokens);
    const glossaryLines = matchedGlossary.length
      ? [
          'SEMANTIC GLOSSARY — authoritative definitions for terms in this goal:',
          ...matchedGlossary.map(
            (entry) =>
              `- ${entry.canonicalName}${entry.unit ? ` [${entry.unit}]` : ''}${entry.isVerified ? ' (verified)' : ''}: ` +
              `${entry.definitionSqlOrLogic} — source of truth: ${entry.authoritativeSource} (owner: ${entry.ownerTeam})`,
          ),
        ]
      : [];

    const workspace = await source.workspace(input.workspaceId);
    const nodeCount = await source.nodeCount(input.workspaceId);
    const scopeLines = [
      'WORKSPACE SCOPE:',
      workspace
        ? `- mount '${workspace.name}' (${workspace.slug}), access mode: ${workspace.accessMode}, enforcement: ${workspace.enforcementMode}`
        : '- mount unknown (workspace record missing)',
      `- ${nodeCount} nodes in scope; all file operations are confined to this mount.`,
    ];

    const spent = await source.spentMicros(input.runId);
    const used = Math.min(999, Math.round((spent / Math.max(1, input.budgetUsdMicros)) * 100));
    const budgetLines = [
      'BUDGET:',
      `- spent ${formatMicrosUsd(spent)} of the ${formatMicrosUsd(input.budgetUsdMicros)} run ceiling (${used}% used).`,
      '- Halt planning if the remaining budget cannot cover the plan.',
    ];

    const ordered = (await source.messages(input.runId))
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const recentRows = ordered.slice(-CONTEXT_WINDOW_MESSAGES);
    const olderRows = ordered.slice(0, Math.max(0, ordered.length - CONTEXT_WINDOW_MESSAGES));
    const digest =
      olderRows.length > 0
        ? frequencyDigest(olderRows.map((message) => ({ role: message.role, content: message.content })))
        : null;
    const messages: ProviderMessage[] = recentRows
      .filter((message) => message.content.trim().length > 0)
      .map((message) => {
        const mapped = mapRole(message.role);
        return { role: mapped.role, content: `${mapped.prefix}${message.content}`.slice(0, 16_000) };
      });

    const files = await relevantFiles(source, input.goal);
    const fileLines = files.length
      ? ['RELEVANT FILES (top matches for the goal):', ...files.map((file) => `- ${file.path} (relevance ${file.score})`)]
      : ['RELEVANT FILES: workspace appears empty.'];

    const system = [
      'You are a task-execution agent operating inside a capability-scoped workspace mount.',
      '',
      '<protected>',
      ...constraintLines,
      '',
      ...glossaryLines,
      ...(glossaryLines.length ? [''] : []),
      ...scopeLines,
      '',
      ...budgetLines,
      '</protected>',
      'The protected block above is pinned policy — it is always present and can never be compacted away.',
      ...(digest ? ['', `CONTEXT DIGEST (older exchange, compacted): ${digest}`] : []),
      '',
      ...fileLines,
      '',
      'AGENT TOOL CATALOG:',
      toolCatalogSummary(),
    ].join('\n');

    return ok({
      system,
      messages,
      digest,
      relevantFiles: files.map((file) => ({ path: file.path, score: file.score })),
      constraintCount: constraints.length,
      glossaryCount: matchedGlossary.length,
    });
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return err(domainError('INTERNAL', `context assembly failed: ${message}`, { retryable: true }));
  }
}
