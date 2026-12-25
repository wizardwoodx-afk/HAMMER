/**
 * PatchCritic — an independent second model pass over a patch proposal
 * before it is applied (DGM arXiv:2505.22954 proposes→tests; ReHarness
 * arXiv:2610.12668 adds an explicit review stage to cut the patch-error
 * rate). The critic receives the diff + parent evaluation feedback and must
 * answer in a strict verdict format; malformed critiques are treated as
 * REJECT (fail-closed). The critic can never approve a patch the scope guard
 * already denied — it runs AFTER scope validation, only to reject.
 */
import { randomHex } from '../../core/utils/crypto.js';
import type { ModelClient } from '../ports.js';
import type { PatchProposal } from '../schemas.js';

export type CritiqueVerdict = 'APPROVE' | 'REJECT';

export interface CritiqueIssue {
  severity: 'minor' | 'major';
  file?: string;
  message: string;
}

export interface CritiqueResult {
  verdict: CritiqueVerdict;
  /** Short free-text justification from the critic (audited). */
  justification: string;
  issues: CritiqueIssue[];
  /** True when the critic output failed the verdict format (→ REJECT). */
  malformed: boolean;
  tokensUsed: number;
  critiqueId: string;
  /** Which critic instance produced this (audit provenance). */
  critic: string;
}

export interface CritiqueInput {
  proposal: PatchProposal;
  /** Base tree sample (path → content) the diff was proposed against. */
  baseFiles?: Record<string, string>;
  /** Recent rejected patch ids so the critic can flag repetition. */
  recentRejected?: string[];
  signal?: AbortSignal;
  temperature?: number;
}

const CRITIC_SYSTEM = `You are the patch-review critic of a self-improving agent harness (Darwin Gödel Machine protocol).
Review the proposed diff for: correctness, scope creep, duplicated past mistakes, vague rationale, and benchmark-relevance.
Respond EXACTLY in this format (no other text):
VERDICT: APPROVE|REJECT
ISSUES: <semicolon-separated list of "severity:file:message" items, or "none">
JUSTIFICATION: <one paragraph>`;

export class PatchCritic {
  readonly id: string;
  private readonly client: ModelClient;
  /** Proposals with diffs larger than this are auto-REJECT (review cost). */
  private readonly maxDiffBytes: number;

  constructor(client: ModelClient, options: { criticId?: string; maxDiffBytes?: number } = {}) {
    this.client = client;
    this.id = options.criticId ?? 'dgm-critic';
    this.maxDiffBytes = options.maxDiffBytes ?? 131_072;
  }

  /** Run the critic over one proposal. Never throws for verdict outcomes. */
  async critique(input: CritiqueInput): Promise<CritiqueResult> {
    const proposal = input.proposal;
    const base: Omit<CritiqueResult, 'verdict' | 'justification' | 'issues' | 'malformed'> = {
      tokensUsed: 0,
      critiqueId: `critique-${randomHex(6)}`,
      critic: this.id,
    };

    if (Buffer.byteLength(proposal.diff, 'utf8') > this.maxDiffBytes) {
      return {
        ...base,
        verdict: 'REJECT',
        justification: `diff exceeds critic review budget (${this.maxDiffBytes} bytes)`,
        issues: [{ severity: 'major', message: 'oversized diff — split into smaller patches' }],
        malformed: false,
      };
    }

    const messages = [
      { role: 'system' as const, content: CRITIC_SYSTEM },
      { role: 'user' as const, content: this.renderUserPrompt(input) },
    ];
    const completion = await this.client.complete(messages, {
      temperature: input.temperature ?? 0.2,
      maxTokens: 2048,
      signal: input.signal,
      metadata: { module: 'l4.patch-critic', patchId: proposal.id },
    });
    base.tokensUsed = completion.usage.inputTokens + completion.usage.outputTokens;
    const parsed = parseCritique(completion.text);
    if (!parsed) {
      return {
        ...base,
        verdict: 'REJECT',
        justification: 'critic output did not match the required verdict format',
        issues: [{ severity: 'major', message: 'malformed critique — fail-closed REJECT' }],
        malformed: true,
      };
    }
    return {
      ...base,
      verdict: parsed.verdict,
      justification: parsed.justification,
      issues: parsed.issues,
      malformed: false,
    };
  }

  private renderUserPrompt(input: CritiqueInput): string {
    const p = input.proposal;
    const lines = [
      `PATCH ${p.id} (kind=${p.kind}, risk=${p.risk}, files=${p.files.join(', ')})`,
      `RATIONALE: ${p.rationale || '(none provided)'}`,
      '',
      '=== DIFF ===',
      p.diff,
      '',
    ];
    if (input.baseFiles) {
      lines.push('=== BASE FILES (touched only, truncated) ===');
      for (const [path, content] of Object.entries(input.baseFiles)) {
        if (!p.files.includes(path)) continue;
        lines.push(`--- ${path} ---`);
        lines.push(content.length > 4000 ? content.slice(0, 4000) + '\n... [truncated]' : content);
      }
    }
    if (input.recentRejected && input.recentRejected.length > 0) {
      lines.push('', `Recently REJECTED patch ids (reject near-identical proposals): ${input.recentRejected.join(', ')}`);
    }
    lines.push('', 'Produce VERDICT / ISSUES / JUSTIFICATION now.');
    return lines.join('\n');
  }
}

export interface ParsedCritique {
  verdict: CritiqueVerdict;
  justification: string;
  issues: CritiqueIssue[];
}

/**
 * Strict critique parser. Accepts:
 *   VERDICT: APPROVE|REJECT
 *   ISSUES: major:file.ts:msg; minor::msg | none
 *   JUSTIFICATION: <paragraph>
 */
export function parseCritique(text: string): ParsedCritique | null {
  const verdictM = /^\s*VERDICT:\s*(APPROVE|REJECT)\s*$/im.exec(text);
  if (!verdictM) return null;
  const issuesM = /^\s*ISSUES:\s*(.*)$/im.exec(text);
  const justM = /^\s*JUSTIFICATION:\s*([\s\S]*?)\s*$/im.exec(text);
  const issues: CritiqueIssue[] = [];
  const issuesRaw = issuesM?.[1]?.trim() ?? 'none';
  if (issuesRaw.toLowerCase() !== 'none' && issuesRaw.length > 0) {
    for (const part of issuesRaw.split(';')) {
      const trimmed = part.trim();
      if (trimmed === '') continue;
      const segs = trimmed.split(':');
      if (segs.length < 2) return null; // malformed issue format → fail-closed
      const severity = segs[0]!.trim().toLowerCase();
      if (severity !== 'minor' && severity !== 'major') return null;
      const [file, message] = segs.length >= 3
        ? [segs[1]!.trim(), segs.slice(2).join(':').trim()]
        : ['', segs[1]!.trim()];
      issues.push({
        severity: severity as 'minor' | 'major',
        ...(file.length > 0 ? { file } : {}),
        message,
      });
    }
  }
  return {
    verdict: verdictM[1] as CritiqueVerdict,
    justification: justM?.[1]?.trim().slice(0, 2000) ?? '',
    issues,
  };
}
