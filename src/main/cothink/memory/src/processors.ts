/**
 * Memory processors: the extract -> score -> reconcile pipeline's stages.
 *
 * Extractors read raw input and produce typed candidates (one per kind they
 * recognize), scorers grade salience and confidence, and reconcilers compare
 * a candidate against what memory already holds to decide create, merge, or
 * quarantine. Every processor is a pure function of its input and the
 * injected context; the registry is the only place they are instantiated.
 */

import { priorFor } from "@co-think/surfaces";
import type { SurfaceSourceValue } from "@co-think/surfaces";
import { round4 } from "./decay.js";
import {
  numbersIn,
  polarityClash,
  sentencesOf,
  similarity,
  tokenize,
} from "./similarity.js";
import {
  defaultConfidence,
  defaultSalience,
  defaultStabilityDays,
} from "./types.js";
import type {
  EpochMs,
  MemoryCandidate,
  MemoryInput,
  MemoryKindValue,
  MemoryOptions,
  MemoryRecord,
  MemoryStageValue,
} from "./types.js";

// ---------------------------------------------------------------------------
// Processor contracts
// ---------------------------------------------------------------------------

/** Shared state one processor pass may read. */
export interface ProcessorContext {
  readonly now: EpochMs;
  readonly options: MemoryOptions;
  /** Records already in memory, for scoring and reconciliation. */
  readonly existing: readonly MemoryRecord[];
}

/** Turns raw input into zero or more typed candidates. */
export interface MemoryExtractor {
  readonly id: string;
  readonly stage: "extract";
  readonly description: string;
  extract(input: MemoryInput, context: ProcessorContext): readonly MemoryCandidate[];
}

/** Refines a candidate in place: rescoring or reconciling against memory. */
export interface MemoryRefiner {
  readonly id: string;
  readonly stage: "score" | "reconcile";
  readonly description: string;
  /** Returns the refined candidate, or null to drop it. */
  refine(candidate: MemoryCandidate, context: ProcessorContext): MemoryCandidate | null;
}

export type MemoryProcessor = MemoryExtractor | MemoryRefiner;

/** Whether a processor is an extractor. */
export function isExtractor(processor: MemoryProcessor): processor is MemoryExtractor {
  return processor.stage === "extract";
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Build a candidate from an input and kind, with defaults from the trait table. */
export function candidateOf(
  input: MemoryInput,
  kind: MemoryKindValue,
  content: string,
  origin: string,
  patch: Partial<Omit<MemoryCandidate, "notes">> & { readonly notes?: readonly string[] } = {},
): MemoryCandidate {
  const { notes, ...rest } = patch;
  return {
    kind,
    content: cleanText(content),
    at: input.at,
    source: input.source,
    salience: defaultSalience(kind),
    confidence: defaultConfidence(input.source),
    stabilityDays: defaultStabilityDays(kind),
    links: [],
    tags: input.tags ?? [],
    payload: input.payload ?? {},
    origin,
    decision: "create",
    ...rest,
    notes: notes ?? [],
  };
}

/** Append a note without mutating the candidate. */
function noted(candidate: MemoryCandidate, note: string): MemoryCandidate {
  return { ...candidate, notes: [...candidate.notes, note] };
}

/** Common capitalized words that are never names or places. */
const CAPITAL_STOP: ReadonlySet<string> = new Set([
  "The", "This", "That", "These", "Those", "Today", "Tomorrow", "Yesterday",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December", "I", "We", "They", "He", "She",
  "It", "My", "Our", "Your", "His", "Her", "Their", "But", "And", "Or", "So",
]);

// ---------------------------------------------------------------------------
// Cue tables
// ---------------------------------------------------------------------------

const PREFERENCE_CUE = /\b(?:i (?:like|love|prefer|enjoy|hate|dislike|avoid|don'?t like|don'?t want)|my favorite|i'?d rather|i would rather)\b/i;
const COMMITMENT_CUE = /\b(?:i will|i'?ll|i promised|i promise|i need to|i have to|i must|i'?m going to|i am going to|remind me to|i should)\b/i;
const DEADLINE_CUE = /\b(?:by|before|due|deadline|no later than|until)\b/i;
const DATE_HINT = /\b(?:\d{4}-\d{2}-\d{2}|(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?|today|tomorrow|tonight|yesterday|next week|next month|this week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const PROCEDURE_CUE = /\b(?:first\b.+\bthen\b|step \d|how to|in order to|the process is)\b/i;
const INSIGHT_CUE = /\b(?:i reali[sz]ed|i learned|i learnt|the lesson|turns out|i noticed|it seems|i figured out|the takeaway)\b/i;
const TIME_CUE = /\b(?:yesterday|today|tonight|last night|this morning|last week|last month|just now|earlier)\b/i;
const PAST_CUE = /\b(?:went|saw|met|had|was|were|did|finished|started|visited|called|bought|ate|cooked|ran|walked|talked|worked)\b|\b\w+ed\b/i;
const IMPERATIVE_START = /^(?:please |remind me|call|email|send|buy|book|schedule|finish|do |fix|check|write|read|pay|clean|update)\b/i;
const HEDGE_CUE = /\b(?:maybe|probably|i think|not sure|might|could be|seems)\b/i;
const FIRM_CUE = /\b(?:definitely|always|never|exactly|certainly)\b/i;

function isQuestion(sentence: string): boolean {
  return sentence.trim().endsWith("?");
}

function hasSpecializedCue(sentence: string): boolean {
  return (
    PREFERENCE_CUE.test(sentence) ||
    COMMITMENT_CUE.test(sentence) ||
    (DEADLINE_CUE.test(sentence) && DATE_HINT.test(sentence)) ||
    PROCEDURE_CUE.test(sentence) ||
    INSIGHT_CUE.test(sentence)
  );
}

// ---------------------------------------------------------------------------
// Extractors
// ---------------------------------------------------------------------------

/** Declarative sentences with no more specific cue become facts. */
export class FactExtractor implements MemoryExtractor {
  readonly id = "fact-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a fact for each plain declarative sentence.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (isQuestion(sentence)) continue;
      if (IMPERATIVE_START.test(sentence)) continue;
      if (hasSpecializedCue(sentence)) continue;
      // A sentence earns a fact when it carries enough substance: content
      // tokens plus numbers, so "The meeting is at 5." still counts.
      if (tokenize(sentence).length + numbersIn(sentence).length < 3) continue;
      out.push(candidateOf(input, "fact", sentence, this.id));
    }
    return out;
  }
}

/** Stated likes and dislikes become preferences with their polarity. */
export class PreferenceExtractor implements MemoryExtractor {
  readonly id = "preference-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a preference for each stated like or dislike.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (!PREFERENCE_CUE.test(sentence)) continue;
      const polarity = /\b(?:hate|dislike|avoid|don'?t)\b/i.test(sentence) ? "dislike" : "like";
      out.push(
        candidateOf(input, "preference", sentence, this.id, {
          payload: { ...(input.payload ?? {}), polarity },
        }),
      );
    }
    return out;
  }
}

/** Promises and obligations become commitments; deadline sentences are left to the deadline extractor. */
export class CommitmentExtractor implements MemoryExtractor {
  readonly id = "commitment-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a commitment for each promise or obligation.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (!COMMITMENT_CUE.test(sentence)) continue;
      if (DEADLINE_CUE.test(sentence) && DATE_HINT.test(sentence)) continue;
      out.push(candidateOf(input, "commitment", sentence, this.id));
    }
    return out;
  }
}

/** Sentences that name a due date become dated commitments. */
export class DeadlineExtractor implements MemoryExtractor {
  readonly id = "deadline-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a dated commitment when a sentence carries a deadline.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (!DEADLINE_CUE.test(sentence)) continue;
      const dateMatch = sentence.match(DATE_HINT);
      if (!dateMatch) continue;
      out.push(
        candidateOf(input, "commitment", sentence, this.id, {
          payload: { ...(input.payload ?? {}), dueText: dateMatch[0], hasDueDate: true },
          notes: [`due text "${dateMatch[0]}"`],
        }),
      );
    }
    return out;
  }
}

/** Named people and relationship roles become person records. */
export class PersonExtractor implements MemoryExtractor {
  readonly id = "person-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a person for each named person or relationship role.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    const seen = new Set<string>();
    const text = input.text;

    for (const match of text.matchAll(/\bmy (friend|sister|brother|mom|mother|dad|father|partner|wife|husband|manager|boss|colleague|doctor|therapist|neighbor|roommate|son|daughter)\b/gi)) {
      const role = match[1]!.toLowerCase();
      const content = `Person: my ${role}`;
      if (seen.has(content)) continue;
      seen.add(content);
      out.push(candidateOf(input, "person", content, this.id, { payload: { ...(input.payload ?? {}), role } }));
    }

    for (const match of text.matchAll(/\b(?:with|from|to|asked|told|met|called|emailed|messaged|saw) ([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\b/g)) {
      const name = match[1]!;
      if (CAPITAL_STOP.has(name.split(" ")[0]!)) continue;
      const content = `Person: ${name}`;
      if (seen.has(content)) continue;
      seen.add(content);
      out.push(candidateOf(input, "person", content, this.id, { payload: { ...(input.payload ?? {}), name } }));
    }

    return out;
  }
}

/** Known place nouns and capitalized locations become place records. */
export class PlaceExtractor implements MemoryExtractor {
  readonly id = "place-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a place for each location mentioned with a preposition.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    const seen = new Set<string>();
    const known = /\b(?:at|in|near|from|to) (?:the )?(office|gym|home|kitchen|park|clinic|airport|station|cafe|restaurant|library|school|hospital|studio|lab)\b/gi;
    for (const match of input.text.matchAll(known)) {
      const name = match[1]!.toLowerCase();
      if (seen.has(name)) continue;
      seen.add(name);
      out.push(candidateOf(input, "place", `Place: ${name}`, this.id, { payload: { ...(input.payload ?? {}), name } }));
    }
    for (const match of input.text.matchAll(/\b(?:in|at|near) ([A-Z][a-z]+)\b/g)) {
      const name = match[1]!;
      if (CAPITAL_STOP.has(name) || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push(candidateOf(input, "place", `Place: ${name}`, this.id, { payload: { ...(input.payload ?? {}), name } }));
    }
    return out;
  }
}

/** Reflections and open questions become insights; questions stay marked. */
export class InsightExtractor implements MemoryExtractor {
  readonly id = "insight-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits an insight for each reflection or open question.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (isQuestion(sentence)) {
        out.push(
          candidateOf(input, "insight", sentence, this.id, {
            payload: { ...(input.payload ?? {}), openQuestion: true, question: sentence },
            salience: defaultSalience("insight") * 0.9,
          }),
        );
        continue;
      }
      if (!INSIGHT_CUE.test(sentence)) continue;
      out.push(candidateOf(input, "insight", sentence, this.id));
    }
    return out;
  }
}

/** Step-like text becomes a procedure with parsed steps. */
export class ProcedureExtractor implements MemoryExtractor {
  readonly id = "procedure-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits a procedure with ordered steps when text describes a process.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (!PROCEDURE_CUE.test(sentence)) continue;
      const steps = parseSteps(sentence);
      out.push(
        candidateOf(input, "procedure", sentence, this.id, {
          payload: { ...(input.payload ?? {}), steps },
        }),
      );
    }
    return out;
  }
}

/** Dated, past-tense narration becomes an episode. */
export class EpisodeExtractor implements MemoryExtractor {
  readonly id = "episode-extractor";
  readonly stage = "extract" as const;
  readonly description = "Emits an episode for dated past-tense narration.";

  extract(input: MemoryInput, _context: ProcessorContext): readonly MemoryCandidate[] {
    const out: MemoryCandidate[] = [];
    for (const sentence of sentencesOf(input.text)) {
      if (!TIME_CUE.test(sentence)) continue;
      if (!PAST_CUE.test(sentence)) continue;
      if (hasSpecializedCue(sentence)) continue;
      out.push(candidateOf(input, "episode", sentence, this.id));
    }
    return out;
  }
}

/** Split a procedure sentence into steps on discourse separators. */
export function parseSteps(sentence: string): readonly string[] {
  const numbered = sentence
    .split(/(?:^|\s)\d+[.)]\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (numbered.length > 1) return numbered;
  return sentence
    .split(/\bthen\b|;|→|->/i)
    .map((part) => part.replace(/^first[,\s]+/i, "").trim())
    .filter((part) => part.length > 0);
}

// ---------------------------------------------------------------------------
// Scorers
// ---------------------------------------------------------------------------

/** Salience from kind base, specificity cues, and source trust. */
export class SalienceScorer implements MemoryRefiner {
  readonly id = "salience-scorer";
  readonly stage = "score" as const;
  readonly description = "Grades salience from kind base, specificity, and source.";

  refine(candidate: MemoryCandidate, _context: ProcessorContext): MemoryCandidate {
    const base = defaultSalience(candidate.kind);
    const tokens = tokenize(candidate.content);
    const proper = (candidate.content.match(/\b[A-Z][a-z]+\b/g) ?? []).filter((word) => !CAPITAL_STOP.has(word)).length;
    const specificity = Math.min(0.2, numbersIn(candidate.content).length * 0.04 + proper * 0.02 + tokens.length * 0.004);
    const sourceWeight = candidate.source === "user-said" ? 0.08 : candidate.source === "inference" ? -0.08 : 0;
    const salience = round4(clamp01(base * 0.5 + candidate.salience * 0.5 + specificity + sourceWeight));
    return noted({ ...candidate, salience }, `salience ${salience.toFixed(2)} = base ${base.toFixed(2)} + specificity ${specificity.toFixed(2)} ${sourceWeight >= 0 ? "+" : ""}${sourceWeight.toFixed(2)}`);
  }
}

/** Confidence from the source prior, hedge and firm cues, and length. */
export class ConfidenceScorer implements MemoryRefiner {
  readonly id = "confidence-scorer";
  readonly stage = "score" as const;
  readonly description = "Grades confidence from source prior and certainty cues.";

  refine(candidate: MemoryCandidate, _context: ProcessorContext): MemoryCandidate {
    const source: SurfaceSourceValue = candidate.source === "tool" ? "document" : candidate.source;
    const prior = priorFor(source);
    const hedge = HEDGE_CUE.test(candidate.content) ? -0.08 : 0;
    const firm = FIRM_CUE.test(candidate.content) ? 0.02 : 0;
    const question = isQuestion(candidate.content) ? -0.05 : 0;
    const length = Math.min(0.04, tokenize(candidate.content).length / 25 * 0.04) - 0.02;
    const confidence = round4(clamp01(prior + hedge + firm + question + length));
    return noted({ ...candidate, confidence }, `confidence ${confidence.toFixed(2)} from ${source} prior ${prior.toFixed(2)} (hedge ${hedge.toFixed(2)}, firm ${firm.toFixed(2)}, question ${question.toFixed(2)})`);
  }
}

/** Discounts salience when memory already holds something similar. */
export class NoveltyScorer implements MemoryRefiner {
  readonly id = "novelty-scorer";
  readonly stage = "score" as const;
  readonly description = "Discounts salience by the closest existing record's similarity.";

  refine(candidate: MemoryCandidate, context: ProcessorContext): MemoryCandidate {
    let closest = 0;
    for (const record of context.existing) {
      if (record.status === "archived") continue;
      closest = Math.max(closest, similarity(candidate.content, record.content));
    }
    if (closest === 0) return candidate;
    const novelty = 1 - closest;
    const salience = round4(clamp01(candidate.salience * (0.6 + 0.4 * novelty)));
    return noted({ ...candidate, salience }, `novelty ${novelty.toFixed(2)} (closest ${closest.toFixed(2)}): salience ${salience.toFixed(2)}`);
  }
}

// ---------------------------------------------------------------------------
// Reconcilers
// ---------------------------------------------------------------------------

/** Whether two texts state incompatible numbers. */
export function numericClash(a: string, b: string): boolean {
  const na = numbersIn(a);
  const nb = numbersIn(b);
  if (na.length === 0 || nb.length === 0) return false;
  const sa = new Set(na);
  return nb.some((n) => !sa.has(n));
}

/** Parks a candidate that contradicts an existing record. */
export class ContradictionResolver implements MemoryRefiner {
  readonly id = "contradiction-resolver";
  readonly stage = "reconcile" as const;
  readonly description = "Quarantines a candidate that clashes in polarity or numbers with memory.";

  refine(candidate: MemoryCandidate, context: ProcessorContext): MemoryCandidate {
    const scored = context.existing
      .filter((record) => record.status !== "archived" && record.kind === candidate.kind)
      .map((record) => ({ record, sim: similarity(candidate.content, record.content) }))
      .filter((entry) => entry.sim >= 0.5)
      .sort((a, b) => b.sim - a.sim || (a.record.id < b.record.id ? -1 : 1));
    const clash = scored.find(
      (entry) => polarityClash(candidate.content, entry.record.content) || numericClash(candidate.content, entry.record.content),
    );
    if (!clash) return candidate;
    return noted(
      { ...candidate, decision: "quarantine", mergeInto: clash.record.id },
      `contradicts ${clash.record.id} (similarity ${clash.sim.toFixed(2)})`,
    );
  }
}

/** Routes a near-duplicate candidate to the record it duplicates. */
export class DuplicateMerger implements MemoryRefiner {
  readonly id = "duplicate-merger";
  readonly stage = "reconcile" as const;
  readonly description = "Merges a candidate into the existing record it duplicates.";

  refine(candidate: MemoryCandidate, context: ProcessorContext): MemoryCandidate {
    if (candidate.decision === "quarantine") return candidate;
    const best = context.existing
      .filter((record) => record.status === "active" && record.kind === candidate.kind)
      .map((record) => ({ record, sim: similarity(candidate.content, record.content) }))
      .filter((entry) => entry.sim >= context.options.consolidationSimilarity)
      .sort((a, b) => b.sim - a.sim || (a.record.id < b.record.id ? -1 : 1))[0];
    if (!best) return candidate;
    return noted(
      { ...candidate, decision: "merge", mergeInto: best.record.id },
      `duplicates ${best.record.id} (similarity ${best.sim.toFixed(2)})`,
    );
  }
}

/** Weaves links from a candidate to related (but not duplicate) memories. */
export class LinkWeaver implements MemoryRefiner {
  readonly id = "link-weaver";
  readonly stage = "reconcile" as const;
  readonly description = "Links a candidate to related records below the merge threshold.";

  refine(candidate: MemoryCandidate, context: ProcessorContext): MemoryCandidate {
    const related = context.existing
      .filter((record) => record.status === "active" && record.id !== candidate.mergeInto)
      .map((record) => ({ record, sim: similarity(candidate.content, record.content) }))
      .filter((entry) => entry.sim >= 0.3 && entry.sim < context.options.consolidationSimilarity)
      .sort((a, b) => b.sim - a.sim || (a.record.id < b.record.id ? -1 : 1))
      .slice(0, 5)
      .map((entry) => entry.record.id);
    if (related.length === 0) return candidate;
    const links = [...new Set([...candidate.links, ...related])];
    return noted({ ...candidate, links }, `linked to ${related.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** Every built-in extractor. */
export const DEFAULT_EXTRACTORS: readonly MemoryExtractor[] = [
  new FactExtractor(),
  new PreferenceExtractor(),
  new CommitmentExtractor(),
  new DeadlineExtractor(),
  new PersonExtractor(),
  new PlaceExtractor(),
  new InsightExtractor(),
  new ProcedureExtractor(),
  new EpisodeExtractor(),
];

/** Every built-in scorer, in application order. */
export const DEFAULT_SCORERS: readonly MemoryRefiner[] = [
  new SalienceScorer(),
  new ConfidenceScorer(),
  new NoveltyScorer(),
];

/** Every built-in reconciler, in application order. */
export const DEFAULT_RECONCILERS: readonly MemoryRefiner[] = [
  new ContradictionResolver(),
  new DuplicateMerger(),
  new LinkWeaver(),
];

/** The full pipeline in execution order: extract, then score, then reconcile. */
export const DEFAULT_PROCESSORS: readonly MemoryProcessor[] = [
  ...DEFAULT_EXTRACTORS,
  ...DEFAULT_SCORERS,
  ...DEFAULT_RECONCILERS,
];

/** Processors of one stage from a registry. */
export function processorsByStage(
  stage: MemoryStageValue,
  processors: readonly MemoryProcessor[] = DEFAULT_PROCESSORS,
): readonly MemoryProcessor[] {
  return processors.filter((processor) => processor.stage === stage);
}

/** Counts per stage and in total, for diagnostics and tests. */
export function processorCounts(processors: readonly MemoryProcessor[] = DEFAULT_PROCESSORS): {
  readonly extract: number;
  readonly score: number;
  readonly reconcile: number;
  readonly total: number;
} {
  return {
    extract: processors.filter((p) => p.stage === "extract").length,
    score: processors.filter((p) => p.stage === "score").length,
    reconcile: processors.filter((p) => p.stage === "reconcile").length,
    total: processors.length,
  };
}
