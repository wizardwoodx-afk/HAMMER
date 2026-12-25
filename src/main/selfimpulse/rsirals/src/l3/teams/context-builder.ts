// Context builder for subagent turns (MASS): assembles per-role prompts from
// task, role spec, scratchpad state and message history under a character
// budget; deterministic truncation preserves the most recent content.

import type { RoleSpec, TeamTopology, PromptTemplate } from '../types.js';
import type { Task } from '../base.js';
import { renderTemplate, truncate } from '../util.js';
import { estimateTokens } from '../base.js';

export interface ContextBundle {
  readonly system: string;
  readonly user: string;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
  readonly maxOutputTokens: number;
}

export interface ContextBuildOptions {
  readonly maxPromptChars: number;
  readonly template?: PromptTemplate;
  readonly includeHistory: boolean;
  readonly includeScratchpad: boolean;
}

export const DEFAULT_CONTEXT_OPTIONS: ContextBuildOptions = {
  maxPromptChars: 12_000,
  includeHistory: true,
  includeScratchpad: true,
};

export interface ContextSource {
  readonly task: Task;
  readonly historyText?: string;
  readonly scratchpadText?: string;
}

/**
 * Build the system+user pair for one role turn. Template slot order is fixed
 * (task, history, scratchpad) so truncation always degrades history first.
 */
export function buildRoleContext(
  topology: TeamTopology,
  role: RoleSpec,
  source: ContextSource,
  options: Partial<ContextBuildOptions> = {},
): ContextBundle {
  const opts: ContextBuildOptions = { ...DEFAULT_CONTEXT_OPTIONS, ...options };
  const roleTemplates = (topology.templates ?? []).filter((t) => t.role === role.name);
  const template = opts.template ?? roleTemplates[0];

  const sections: string[] = [];
  sections.push(`## Task\n${source.task.description}`);
  if (source.task.expected) sections.push(`## Expected\n${source.task.expected}`);

  let truncated = false;
  if (opts.includeHistory && source.historyText) {
    // history gets at most 50% of the budget
    const budget = Math.floor(opts.maxPromptChars * 0.5);
    const h = source.historyText.length > budget
      ? truncate(source.historyText, budget)
      : source.historyText;
    if (h !== source.historyText) truncated = true;
    sections.push(`## Conversation history\n${h}`);
  }
  if (opts.includeScratchpad && source.scratchpadText) {
    // scratchpad gets at most 25%
    const budget = Math.floor(opts.maxPromptChars * 0.25);
    const s = source.scratchpadText.length > budget
      ? truncate(source.scratchpadText, budget)
      : source.scratchpadText;
    if (s !== source.scratchpadText) truncated = true;
    sections.push(`## Shared scratchpad\n${s}`);
  }

  let user = template
    ? renderTemplate(template.template, {
        task: `## Task\n${source.task.description}${source.task.expected ? `\n\n## Expected\n${source.task.expected}` : ''}`,
        history: opts.includeHistory ? source.historyText ?? '' : '',
        scratchpad: opts.includeScratchpad ? source.scratchpadText ?? '' : '',
        role: role.name,
      })
    : sections.join('\n\n');

  if (user.length > opts.maxPromptChars) {
    user = truncate(user, opts.maxPromptChars);
    truncated = true;
  }

  return {
    system: role.systemPrompt,
    user,
    estimatedTokens: estimateTokens(role.systemPrompt) + estimateTokens(user),
    truncated,
    maxOutputTokens: role.maxOutputTokens,
  };
}

/** Assemble a compact system prompt that embeds role responsibilities. */
export function roleSystemPrompt(role: RoleSpec, teammates: readonly string[]): string {
  const others = teammates.filter((t) => t !== role.name).join(', ');
  const base = role.systemPrompt.endsWith('.') || role.systemPrompt.endsWith('!')
    ? role.systemPrompt
    : `${role.systemPrompt}.`;
  const line = others.length > 0
    ? ` You collaborate with: ${others}. Address messages to the roles you need input from.`
    : ' You are working alone on this task.';
  return `${base}${line}`;
}

/** Fit N few-shot exemplars into a character budget, most-similar first. */
export function fitExemplars(
  exemplars: readonly { input: string; output: string }[],
  budgetChars: number,
  rank: (e: { input: string; output: string }) => number,
): readonly { input: string; output: string }[] {
  const ordered = [...exemplars].sort((a, b) => rank(b) - rank(a));
  const chosen: Array<{ input: string; output: string }> = [];
  let used = 0;
  for (const e of ordered) {
    const cost = e.input.length + e.output.length + 8;
    if (used + cost > budgetChars) break;
    chosen.push(e);
    used += cost;
  }
  return chosen;
}
