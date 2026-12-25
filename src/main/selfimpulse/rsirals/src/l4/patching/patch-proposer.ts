/**
 * PatchProposer — the agent proposes patches to its own harness via the
 * ModelClient port (DGM arXiv:2505.22954: "the machine proposes code edits to
 * itself"; ReHarness arXiv:2610.12668: proposals are risk-routed through an
 * approval gate before evaluation). The proposer never applies patches; it
 * returns validated PatchProposals for the evolution loop.
 */
import { randomHex } from '../../core/utils/crypto.js';
import type { ModelClient, HarnessSourceStore } from '../ports.js';
import type { PatchKind, PatchProposal } from '../schemas.js';
import { PatchApplier, type PatchLimits } from './patch-applier.js';
import { inferPatchKind } from './scope-guard.js';

export interface ProposeOptions {
  /** Desired patch kind; the proposer biases its instructions accordingly. */
  kind?: PatchKind;
  /** Parent's per-suite scores + failure notes to steer the proposal. */
  feedback?: {
    suiteScores: Array<{ benchmarkId: string; score: number; passRate: number; notes?: string }>;
    weaknesses: string[];
    previousFailedPatchIds?: string[];
  };
  /** Cancellation + generation temperature. */
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
}

export interface ProposalResult {
  proposal: PatchProposal | null;
  /** Raw model output (stored for audit when parsing failed). */
  rawText: string;
  tokensUsed: number;
  /** Why no proposal was produced. */
  failureReason?: 'parse-failed' | 'validation-failed' | 'scope-violation' | 'no-diff-found';
  failureDetail?: string;
}

const PROPOSAL_SYSTEM = `You are the patch-proposal module of a self-improving agent harness (Darwin Gödel Machine protocol).
Propose ONE minimal, high-value patch to the harness source shown below.
Rules:
1. Output exactly one unified diff inside a \`\`\`diff fenced block. No other fenced blocks.
2. Never modify files under src/safety/, secret/credential files, or gate thresholds. Such patches are auto-rejected.
3. Keep the diff small: prefer <= 100 changed lines; touch as few files as possible.
4. After the diff, include a line "RATIONALE: <one paragraph>" explaining the expected benchmark impact.`;

/**
 * Builds the proposal prompt, calls the model, extracts + validates the diff.
 * Every validation failure is returned as structured `failureReason` data so
 * the loop can record rejections in the audit trail and retry with feedback.
 */
export class PatchProposer {
  private readonly applier: PatchApplier;
  private readonly client: ModelClient;
  private readonly proposerId: string;

  constructor(client: ModelClient, limits: PatchLimits, proposerId = 'dgm-proposer') {
    this.client = client;
    this.applier = new PatchApplier(limits);
    this.proposerId = proposerId;
  }

  /**
   * Ask the model for a patch against `baseVariantId`, validate it (parse,
   * scope guard, dry-run) and return a PatchProposal — or a structured
   * failure. The tree is NOT mutated here.
   */
  async propose(input: {
    baseVariantId: string;
    sources: HarnessSourceStore;
    options?: ProposeOptions;
  }): Promise<ProposalResult> {
    const opts = input.options ?? {};
    const files = await input.sources.listFiles();
    const treeSample = await this.renderTreeSample(input.sources, files);
    const messages = [
      { role: 'system' as const, content: this.systemPrompt(opts.kind) },
      {
        role: 'user' as const,
        content: this.userPrompt(input.baseVariantId, treeSample, opts.feedback),
      },
    ];
    const completion = await this.client.complete(messages, {
      temperature: opts.temperature ?? 0.7,
      maxTokens: opts.maxTokens ?? 8192,
      signal: opts.signal,
      metadata: { module: 'l4.patch-proposer', baseVariantId: input.baseVariantId },
    });

    const extraction = extractDiff(completion.text);
    const tokensUsed = completion.usage.inputTokens + completion.usage.outputTokens;
    if (!extraction.diff) {
      return {
        proposal: null,
        rawText: completion.text,
        tokensUsed,
        failureReason: 'no-diff-found',
        failureDetail: 'no ```diff fenced block in model output',
      };
    }

    try {
      const validation = await this.applier.validate(extraction.diff, input.sources);
      const kind = opts.kind ?? inferPatchKind(validation.files);
      const proposal: PatchProposal = {
        id: `patch-${randomHex(8)}`,
        kind,
        baseVariantId: input.baseVariantId,
        proposer: this.proposerId,
        diff: extraction.diff,
        files: validation.files,
        risk: validation.risk,
        rationale: extraction.rationale,
        checks: validation.checks,
        baseTreeHash: await input.sources.treeHash(),
        tokensUsed,
        createdAt: Date.now(),
      };
      return { proposal, rawText: completion.text, tokensUsed };
    } catch (e) {
      const name = (e as { name?: string }).name ?? '';
      const scopeViolation = name === 'PatchScopeViolationError';
      return {
        proposal: null,
        rawText: completion.text,
        tokensUsed,
        failureReason: scopeViolation ? 'scope-violation' : 'validation-failed',
        failureDetail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  private systemPrompt(kind?: PatchKind): string {
    const bias = kind
      ? `\nBias this proposal toward the '${kind}' part of the harness (prompt edits change templates; tool-config changes tool manifests; workflow changes orchestration; code changes TypeScript sources).`
      : '';
    return PROPOSAL_SYSTEM + bias;
  }

  private async renderTreeSample(sources: HarnessSourceStore, files: string[]): Promise<string> {
    const MAX_FILES = 12;
    const MAX_BYTES = 24_000;
    const parts: string[] = [];
    let budget = MAX_BYTES;
    for (const f of files.slice(0, MAX_FILES)) {
      let content: string;
      try {
        content = await sources.readFile(f);
      } catch {
        continue;
      }
      const snippet = content.length > budget ? content.slice(0, budget) + '\n... [truncated]' : content;
      budget -= snippet.length;
      parts.push(`--- FILE: ${f} ---\n${snippet}`);
      if (budget <= 0) break;
    }
    if (files.length > MAX_FILES) {
      parts.push(`... and ${files.length - MAX_FILES} more files (not shown)`);
    }
    return parts.join('\n\n');
  }

  private userPrompt(
    baseVariantId: string,
    treeSample: string,
    feedback?: ProposeOptions['feedback'],
  ): string {
    const lines = [
      `Base variant: ${baseVariantId}`,
      '',
      '=== CURRENT HARNESS SOURCE ===',
      treeSample,
      '',
      '=== EVALUATION FEEDBACK ===',
    ];
    if (feedback && feedback.suiteScores.length > 0) {
      for (const s of feedback.suiteScores) {
        lines.push(`- ${s.benchmarkId}: score=${s.score.toFixed(3)} passRate=${s.passRate.toFixed(3)}${s.notes ? ` notes=${s.notes}` : ''}`);
      }
    } else {
      lines.push('- no evaluation history (root variant)');
    }
    if (feedback) {
      for (const w of feedback.weaknesses) lines.push(`- weakness: ${w}`);
      if (feedback.previousFailedPatchIds && feedback.previousFailedPatchIds.length > 0) {
        lines.push(`- previously REJECTED patches (do not repeat them): ${feedback.previousFailedPatchIds.join(', ')}`);
      }
    }
    lines.push('', 'Propose one patch now. End with a RATIONALE line.');
    return lines.join('\n');
  }
}

export interface ExtractedDiff {
  diff: string | null;
  rationale: string;
}

/**
 * Extract the last ```diff fenced block plus a RATIONALE line from model
 * output. Tolerates ```diff / ```Diff / ``` diff header spellings.
 */
export function extractDiff(text: string): ExtractedDiff {
  const re = /```(?:diff|Diff|DIFF)\s*\n([\s\S]*?)```/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) last = m[1]!;
  const rationaleMatch = /RATIONALE:\s*([\s\S]*?)(?:\n```|\n$|$)/.exec(text);
  return {
    diff: last ? last.trimEnd() + '\n' : null,
    rationale: rationaleMatch ? rationaleMatch[1]!.trim().slice(0, 8000) : '',
  };
}
