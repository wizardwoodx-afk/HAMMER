import { clamp } from '../../../kernel/src/foundation.js';

/** One candidate segment competing for context space. */
export interface ContextSegment {
  /** Stable identity for debugging. */
  readonly id: string;
  /** Originating subsystem, e.g. "memory". */
  readonly source: string;
  /** Rendered text of the segment. */
  readonly text: string;
  /** 0..1 relevance score computed by the source. */
  readonly relevance: number;
  /** Estimated token cost (rough: chars/4 when unknown). */
  readonly tokenCost: number;
  /** Mandatory segments are included regardless of budget pressure. */
  readonly mandatory: boolean;
  /** Ordering hint; lower packs earlier. */
  readonly order: number;
}

/** The assembled context payload. */
export interface ContextWindow {
  readonly segments: readonly ContextSegment[];
  readonly totalTokens: number;
  readonly budget: number;
  readonly dropped: readonly { readonly id: string; readonly reason: string }[];
  readonly assembledAt: number;
}

/** Budget policy for assembly. */
export interface WindowBudget {
  readonly maxTokens: number;
  /** Tokens reserved for mandatory segments before optional ones. */
  readonly reserveForMandatory: number;
}

export const DEFAULT_WINDOW_BUDGET: WindowBudget = {
  maxTokens: 8000,
  reserveForMandatory: 2000,
};

/** Rough token estimator: ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * ContextWindowBuilder: deterministic, budget-respecting assembler.
 */
export class ContextWindowBuilder {
  private readonly budget: WindowBudget;

  constructor(budget: WindowBudget = DEFAULT_WINDOW_BUDGET) {
    this.budget = budget;
  }

  /** Assemble a window from candidates. */
  build(candidates: readonly ContextSegment[]): ContextWindow {
    const dropped: { id: string; reason: string }[] = [];
    const now = Date.now();

    // Mandatory first — they are always in unless they alone blow the budget.
    const mandatory = candidates.filter((c) => c.mandatory);
    const optional = candidates
      .filter((c) => !c.mandatory)
      .sort((a, b) => score(b) - score(a) || a.order - b.order);

    let tokens = 0;
    const included: ContextSegment[] = [];

    for (const seg of mandatory) {
      if (tokens + seg.tokenCost > this.budget.maxTokens) {
        dropped.push({ id: seg.id, reason: 'mandatory segment exceeded total budget' });
        continue;
      }
      included.push(seg);
      tokens += seg.tokenCost;
    }

    if (tokens > this.budget.reserveForMandatory) {
      const over = tokens - this.budget.reserveForMandatory;
      dropped.push({ id: '__reserve__', reason: `mandatory segments exceeded reserve by ${over} tokens` });
    }

    for (const seg of optional) {
      if (tokens + seg.tokenCost > this.budget.maxTokens) {
        dropped.push({ id: seg.id, reason: 'budget exhausted' });
        continue;
      }
      included.push(seg);
      tokens += seg.tokenCost;
    }

    included.sort((a, b) => a.order - b.order || score(b) - score(a));

    return {
      segments: included,
      totalTokens: tokens,
      budget: this.budget.maxTokens,
      dropped,
      assembledAt: now,
    };
  }

  /** Render the window as a prompt-ready string. */
  render(window: ContextWindow): string {
    const blocks = window.segments.map((seg) => `<${seg.source} relevance="${seg.relevance.toFixed(2)}">\n${seg.text}\n</${seg.source}>`);
    return blocks.join('\n\n');
  }
}

/** Score a segment: relevance dominates, freshness is a tiebreak input. */
function score(seg: ContextSegment): number {
  return clamp(seg.relevance, 0, 1) * 100 - seg.tokenCost / 100;
}

/** Helper: build a segment with estimated tokens. */
export function segment(
  id: string,
  source: string,
  text: string,
  relevance: number,
  options?: { mandatory?: boolean; order?: number; tokenCost?: number },
): ContextSegment {
  return {
    id,
    source,
    text,
    relevance: clamp(relevance, 0, 1),
    tokenCost: options?.tokenCost ?? estimateTokens(text),
    mandatory: options?.mandatory ?? false,
    order: options?.order ?? 50,
  };
}
