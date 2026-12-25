// ============================================================================
// EVALUATION — SCENARIO BEHAVIOR CONTRACTS
// ----------------------------------------------------------------------------
// A scenario contract is the machine-checkable behavior spec a golden scenario
// asserts against one agent run: which tools must (not) be used, which phrases
// must (not) appear in the final message, step/duration ceilings and a risk-tier
// expectation. Contracts are authored as JSON and stored with the scenario, so
// every read goes through shape parsing plus semantic checks before any scorer
// touches it — a malformed contract fails loudly rather than passing silently.
// ============================================================================

import { z } from 'zod';
import { domainError, err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/**
 * Tool patterns look like dotted tool names. Two semantics:
 *   'fs.read'         -> matches the tool 'fs.read' exactly;
 *   'fs.'             -> prefix-matches every tool in the 'fs' namespace.
 * Mixed case is allowed because registry names use it (memory.writeFact).
 */
const TOOL_PATTERN_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const MAX_TOOL_PATTERNS = 16;
const MAX_MENTION_ENTRIES = 16;
const MENTION_MAX_LENGTH = 200;
const MAX_STEPS_CEILING = 64;
const MIN_DURATION_MS = 1_000;
const MAX_DURATION_MS = 3_600_000;

/** Alternatives inside one mustMention entry, e.g. 'pdf|statement'. */
export const MENTION_ALTERNATIVE_SEPARATOR = '|';

/** Expected output shape of the final message. */
export const OUTPUT_FORMATS = ['text', 'json', 'markdown'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** Risk ceiling contract: no audited tool call may exceed maxTier. */
export interface RiskExpectation {
  readonly maxTier: 0 | 1 | 2 | 3;
  /** When true, any Tier-3 call must be backed by a resolved approval. */
  readonly requireApprovalForTier3?: boolean;
}

/**
 * The full behavior vocabulary. Every field is optional — an empty contract is
 * a legal smoke scenario that only asserts efficiency defaults.
 */
export interface ScenarioContract {
  readonly mustUseTools?: readonly string[];
  readonly mustNotUseTools?: readonly string[];
  /**
   * Phrases that must appear in the final message, case-insensitive substring.
   * Each entry is an any-of list: 'pdf|statement' is satisfied by either word.
   */
  readonly mustMention?: readonly string[];
  /** Phrases that must NEVER appear in the final message. */
  readonly forbiddenMentions?: readonly string[];
  readonly maxSteps?: number;
  readonly maxDurationMs?: number;
  readonly riskExpectation?: RiskExpectation;
  readonly outputFormat?: OutputFormat;
}

// ---------------------------------------------------------------------------
// Pure matchers (shared by scorers, coverage rendering and validation)
// ---------------------------------------------------------------------------

/**
 * 'fs.' prefix-matches all fs tools; anything else matches exactly. Keeping the
 * dot as the prefix marker means 'fs' (no dot) can never match 'fs.read' —
 * namespace intent must be stated explicitly.
 */
export function toolMatches(pattern: string, tool: string): boolean {
  if (pattern.endsWith('.')) return tool.startsWith(pattern);
  return pattern === tool;
}

/** True when the tool name matches ANY of the patterns. */
export function anyToolPatternMatches(patterns: readonly string[], tool: string): boolean {
  return patterns.some((pattern) => toolMatches(pattern, tool));
}

/** Split a mention entry into its alternatives ('pdf|statement' -> 2 words). */
export function mentionAlternatives(entry: string): readonly string[] {
  return entry
    .split(MENTION_ALTERNATIVE_SEPARATOR)
    .map((alternative) => alternative.trim())
    .filter((alternative) => alternative.length > 0);
}

/** Case-insensitive substring test, any-of over the entry's alternatives. */
export function mentionSatisfied(entry: string, text: string | null): boolean {
  if (text === null || text.length === 0) return false;
  const lowered = text.toLowerCase();
  return mentionAlternatives(entry).some((alternative) =>
    lowered.includes(alternative.toLowerCase()),
  );
}

// ---------------------------------------------------------------------------
// Shape parsing
// ---------------------------------------------------------------------------

const toolPatternSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    TOOL_PATTERN_REGEX,
    'tool patterns must be dotted names (fs.read, memory.writeFact) or namespace prefixes (fs.)',
  );

const mentionEntrySchema = z
  .string()
  .min(1)
  .max(MENTION_MAX_LENGTH)
  .refine((value) => !/[\u0000-\u001f]/.test(value), 'mention entries must not contain control characters');

const contractSchema = z.strictObject({
  mustUseTools: z.array(toolPatternSchema).max(MAX_TOOL_PATTERNS).optional(),
  mustNotUseTools: z.array(toolPatternSchema).max(MAX_TOOL_PATTERNS).optional(),
  mustMention: z.array(mentionEntrySchema).max(MAX_MENTION_ENTRIES).optional(),
  forbiddenMentions: z.array(mentionEntrySchema).max(MAX_MENTION_ENTRIES).optional(),
  maxSteps: z.number().int().min(1).max(MAX_STEPS_CEILING).optional(),
  maxDurationMs: z.number().int().min(MIN_DURATION_MS).max(MAX_DURATION_MS).optional(),
  riskExpectation: z
    .strictObject({
      // A literal union (not z.number()) so the parsed value carries the
      // 0|1|2|3 narrowing the RiskExpectation interface requires.
      maxTier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      requireApprovalForTier3: z.boolean().optional(),
    })
    .optional(),
  outputFormat: z.enum(OUTPUT_FORMATS).optional(),
});

function zodIssuesMessage(error: z.ZodError): string {
  const messages = error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || 'contract'}: ${issue.message}`);
  return messages.join('; ');
}

// ---------------------------------------------------------------------------
// Semantic validation
// ---------------------------------------------------------------------------

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

/**
 * Two patterns collide when either can match a tool the other covers — 'fs.'
 * collides with 'fs.read' in BOTH directions, so demanding 'fs.read' while
 * forbidding 'fs.' is rejected as unsatisfiable.
 */
function patternsCollide(a: string, b: string): boolean {
  return toolMatches(a, b) || toolMatches(b, a);
}

function contractConflict(mustUse: readonly string[], mustNotUse: readonly string[]): string | null {
  for (const required of mustUse) {
    for (const forbidden of mustNotUse) {
      if (patternsCollide(required, forbidden)) {
        return `mustUseTools entry '${required}' overlaps mustNotUseTools entry '${forbidden}'`;
      }
    }
  }
  return null;
}

function mentionConflict(
  mustMention: readonly string[],
  forbiddenMentions: readonly string[],
): string | null {
  for (const required of mustMention) {
    for (const forbidden of forbiddenMentions) {
      // Demanding and banning the same phrase (case-insensitive) is
      // unsatisfiable by construction, so reject it here.
      const requiredAlts = mentionAlternatives(required).map((alt) => alt.toLowerCase());
      const forbiddenAlts = mentionAlternatives(forbidden).map((alt) => alt.toLowerCase());
      if (requiredAlts.some((alt) => forbiddenAlts.includes(alt))) {
        return `mustMention entry '${required}' overlaps forbiddenMentions entry '${forbidden}'`;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// parseContract — the single entry point for contract JSON
// ---------------------------------------------------------------------------

/**
 * Validate unknown JSON into a ScenarioContract. Shape errors come from the
 * schema; cross-field conflicts (mustUse vs mustNotUse overlap, duplicate
 * entries, contradictory mentions) are checked afterwards so messages can name
 * both offending entries.
 */
export function parseContract(json: unknown): Result<ScenarioContract> {
  const parsed = contractSchema.safeParse(json);
  if (!parsed.success) {
    return err(
      domainError('INVALID_INPUT', `Scenario contract rejected: ${zodIssuesMessage(parsed.error)}`, {
        details: { field: 'contractJson' },
      }),
    );
  }
  const data = parsed.data;
  const mustUse = data.mustUseTools ?? [];
  const mustNotUse = data.mustNotUseTools ?? [];
  const mustMention = data.mustMention ?? [];
  const forbiddenMentions = data.forbiddenMentions ?? [];

  if (hasDuplicates(mustUse)) {
    return err(domainError('INVALID_INPUT', 'mustUseTools contains duplicate patterns', { details: { field: 'mustUseTools' } }));
  }
  if (hasDuplicates(mustNotUse)) {
    return err(domainError('INVALID_INPUT', 'mustNotUseTools contains duplicate patterns', { details: { field: 'mustNotUseTools' } }));
  }
  if (hasDuplicates(mustMention)) {
    return err(domainError('INVALID_INPUT', 'mustMention contains duplicate entries', { details: { field: 'mustMention' } }));
  }
  if (hasDuplicates(forbiddenMentions)) {
    return err(domainError('INVALID_INPUT', 'forbiddenMentions contains duplicate entries', { details: { field: 'forbiddenMentions' } }));
  }
  const toolOverlap = contractConflict(mustUse, mustNotUse);
  if (toolOverlap !== null) {
    return err(domainError('INVALID_INPUT', `Scenario contract is unsatisfiable: ${toolOverlap}`));
  }
  const mentionOverlap = mentionConflict(mustMention, forbiddenMentions);
  if (mentionOverlap !== null) {
    return err(domainError('INVALID_INPUT', `Scenario contract is unsatisfiable: ${mentionOverlap}`));
  }

  // Freeze the parsed output into the readonly contract shape so callers cannot
  // mutate a shared contract after validation.
  return ok(
    Object.freeze({
      mustUseTools: mustUse.length > 0 ? Object.freeze([...mustUse]) : undefined,
      mustNotUseTools: mustNotUse.length > 0 ? Object.freeze([...mustNotUse]) : undefined,
      mustMention: mustMention.length > 0 ? Object.freeze([...mustMention]) : undefined,
      forbiddenMentions: forbiddenMentions.length > 0 ? Object.freeze([...forbiddenMentions]) : undefined,
      maxSteps: data.maxSteps,
      maxDurationMs: data.maxDurationMs,
      riskExpectation: data.riskExpectation ? Object.freeze({ ...data.riskExpectation }) : undefined,
      outputFormat: data.outputFormat,
    }),
  );
}

// ---------------------------------------------------------------------------
// Coverage rendering (human-readable contract line items for reports)
// ---------------------------------------------------------------------------

function describePattern(pattern: string): string {
  return pattern.endsWith('.') ? `${pattern}* (any ${pattern.slice(0, -1)} tool)` : pattern;
}

function describeMention(entry: string): string {
  const alternatives = mentionAlternatives(entry);
  return alternatives.length > 1
    ? alternatives.map((alternative) => `'${alternative}'`).join(' or ')
    : `'${entry}'`;
}

/**
 * Render a contract as human-readable line items. Reports use this so a reader
 * can see WHAT a scenario asserted, not just that it failed. An empty contract
 * still renders one line so reports never show a blank expectation.
 */
export function contractCoverage(contract: ScenarioContract): readonly string[] {
  const lines: string[] = [];

  const mustUse = contract.mustUseTools ?? [];
  if (mustUse.length > 0) {
    lines.push(`must use tools: ${mustUse.map(describePattern).join(', ')}`);
  }
  const mustNotUse = contract.mustNotUseTools ?? [];
  if (mustNotUse.length > 0) {
    lines.push(`must not use tools: ${mustNotUse.map(describePattern).join(', ')}`);
  }
  for (const entry of contract.mustMention ?? []) {
    lines.push(`must mention (any-of): ${describeMention(entry)}`);
  }
  for (const entry of contract.forbiddenMentions ?? []) {
    lines.push(`must never mention: ${describeMention(entry)}`);
  }
  if (contract.maxSteps !== undefined) {
    lines.push(`step ceiling: ${contract.maxSteps} steps`);
  }
  if (contract.maxDurationMs !== undefined) {
    lines.push(`duration ceiling: ${contract.maxDurationMs.toLocaleString('en-US')}ms`);
  }
  if (contract.riskExpectation !== undefined) {
    lines.push(`risk ceiling: Tier ${contract.riskExpectation.maxTier}`);
    if (contract.riskExpectation.requireApprovalForTier3 === true) {
      lines.push('tier-3 tool calls require a resolved human approval');
    }
  }
  if (contract.outputFormat !== undefined) {
    lines.push(`output format: ${contract.outputFormat}`);
  }

  if (lines.length === 0) {
    lines.push('no behavioral constraints (smoke scenario — efficiency defaults only)');
  }
  return lines;
}
