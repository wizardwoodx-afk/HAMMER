/**
 * Lexical stance classification.
 *
 * Assigns support, refute or neutral to a document's stance toward a claim
 * using cue families plus lexical-overlap gating. The verdict reports the
 * exact cues that fired, so a dossier can quote the evidence for each edge.
 */

import { clamp01, contentTokens, lightStem, sharedTerms, textCosine } from "./textstats";

interface Cue {
  readonly pattern: RegExp;
  readonly weight: number;
  readonly label: string;
}

const SUPPORT_CUES: readonly Cue[] = Object.freeze([
  { pattern: /\b(?:consistent with|in line with|aligns with|agrees with|agreement with)\b/i, weight: 0.3, label: "agreement" },
  { pattern: /\b(?:confirms|confirmed|corroborates|corroborated|validates|validated|substantiates)\b/i, weight: 0.34, label: "explicit-confirmation" },
  { pattern: /\b(?:according to|as reported by)\b\s+[A-Z]/, weight: 0.18, label: "attribution" },
  { pattern: /\b(?:same|identical|matching|matches)\b.{0,40}\b(?:figure|number|result|finding|value|rate|count)\b/i, weight: 0.26, label: "same-figure" },
  { pattern: /\b(?:independently|similarly|likewise)\b/i, weight: 0.14, label: "parallel-finding" },
  { pattern: /\b(?:study|analysis|survey|report)\b.{0,60}\b(?:found|shows|showed|concluded|concludes)\b/i, weight: 0.12, label: "finding-language" },
  { pattern: /\b(?:yes|indeed|exactly|precisely|that is correct)\b/i, weight: 0.1, label: "affirmation" },
]);

const REFUTE_CUES: readonly Cue[] = Object.freeze([
  { pattern: /\b(?:contradicts|contradicted|contrary to|disputes|disputed|refutes|refuted|denies|denied|rebuts)\b/i, weight: 0.36, label: "explicit-contradiction" },
  { pattern: /\bno evidence\b|\bnot supported\b|\bunsupported\b|\bunfounded\b/i, weight: 0.34, label: "no-evidence" },
  { pattern: /\b(?:debunked|debunks|disproved|disproves|falsified|false|incorrect|inaccurate|wrong)\b/i, weight: 0.32, label: "falsification" },
  { pattern: /\b(?:however|but|although|nevertheless|despite this|in fact)\b.{0,120}\b(?:not|no|never|neither|declined|dropped|lower|failed)\b/i, weight: 0.22, label: "concessive-negation" },
  { pattern: /\b(?:is not|are not|was not|were not|did not|does not|do not|cannot|could not|will not|has not|have not)\b/i, weight: 0.24, label: "copula-negation" },
  { pattern: /\b(?:myth|misinformation|misleading|retracted|withdrawn|corrected)\b/i, weight: 0.3, label: "retraction-language" },
  { pattern: /\b(?:opposite|reversed|inverted|declined rather than|fell rather than)\b/i, weight: 0.26, label: "direction-reversal" },
  { pattern: /\b(?:challenge[sd]?|question[s]? the claim|cast doubt|doubts)\b/i, weight: 0.18, label: "doubt-cast" },
]);

const HEDGE_CUES: readonly Cue[] = Object.freeze([
  { pattern: /\b(?:allegedly|reportedly|apparently|seemingly|possibly|perhaps|maybe)\b/i, weight: 0.18, label: "hedge-attribution" },
  { pattern: /\b(?:some (?:argue|say|claim|believe)|critics|skeptics|unverified|claims? to)\b/i, weight: 0.16, label: "unverified-attribution" },
  { pattern: /\b(?:rumor|rumour|speculation|anecdotal|hearsay)\b/i, weight: 0.2, label: "weak-source-language" },
]);

/** Verdict of a stance classification. */
export interface StanceVerdict {
  readonly stance: "support" | "refute" | "neutral";
  readonly confidence: number;
  readonly cues: readonly string[];
  readonly overlap: number;
  readonly supportMass: number;
  readonly refuteMass: number;
  readonly hedgeMass: number;
}

/** Input for stance classification. */
export interface StanceInput {
  readonly claimText: string;
  readonly contextText: string;
  readonly minOverlap: number;
  readonly supportCueWeight: number;
  readonly refuteCueWeight: number;
}

/** Classify the stance of `contextText` toward `claimText`. */
export function classifyStance(input: StanceInput): StanceVerdict {
  const context = input.contextText;
  const overlap = clamp01(textCosine(input.claimText, context));
  const firedSupport = firedCues(SUPPORT_CUES, context);
  const firedRefute = firedCues(REFUTE_CUES, context);
  const firedHedge = firedCues(HEDGE_CUES, context);
  const supportMass = firedSupport.reduce((sum, cue) => sum + cue.weight, 0);
  const refuteMass = firedRefute.reduce((sum, cue) => sum + cue.weight, 0);
  const hedgeMass = firedHedge.reduce((sum, cue) => sum + cue.weight, 0);

  if (overlap < input.minOverlap || (supportMass === 0 && refuteMass === 0)) {
    return {
      stance: "neutral",
      confidence: overlap < input.minOverlap
        ? clamp01(overlap / Math.max(0.0001, input.minOverlap))
        : 0.1,
      cues: [...firedHedge.map((cue) => cue.label)],
      overlap,
      supportMass,
      refuteMass,
      hedgeMass,
    };
  }

  // Refute wins ties: a wrong "disputed" is recoverable, a wrong
  // "corroborated" poisons the dossier.
  const margin = 0.0001;
  const stance: "support" | "refute" = refuteMass + margin >= supportMass ? "refute" : "support";
  const winnerMass = stance === "refute" ? refuteMass : supportMass;
  const loserMass = stance === "refute" ? supportMass : refuteMass;
  const base = 1 - Math.exp(-2.2 * winnerMass);
  const contestFactor = 1 / (1 + 1.6 * loserMass);
  const hedgeFactor = 1 - Math.min(0.45, hedgeMass * 0.55);
  const overlapFactor = 0.55 + 0.45 * overlap;
  const confidence = clamp01(base * contestFactor * hedgeFactor * overlapFactor);
  const cues = [
    ...(stance === "refute" ? firedRefute : firedSupport).map((cue) => cue.label),
    ...firedHedge.map((cue) => cue.label),
  ];
  return { stance, confidence, cues: dedupe(cues), overlap, supportMass, refuteMass, hedgeMass };
}

function firedCues(cues: readonly Cue[], text: string): readonly Cue[] {
  const fired: Cue[] = [];
  const seen = new Set<string>();
  for (const cue of cues) {
    if (seen.has(cue.label)) continue;
    if (cue.pattern.test(text)) {
      fired.push(cue);
      seen.add(cue.label);
    }
  }
  return fired;
}

function dedupe(items: readonly string[]): readonly string[] {
  return [...new Set(items)];
}

const RISE_VERBS: ReadonlySet<string> = new Set([
  "increase", "increased", "increasing", "rise", "rose", "risen", "grew", "grow",
  "growing", "gained", "gains", "climbed", "surged", "soared", "expanded", "up",
  "doubled", "tripled", "improved", "accelerated", "strengthened", "higher",
]);

const FALL_VERBS: ReadonlySet<string> = new Set([
  "decrease", "decreased", "decreasing", "declined", "decline", "fell", "fall",
  "fallen", "dropped", "dropping", "shrank", "shrink", "reduced", "reduction",
  "down", "halved", "collapsed", "plummeted", "weakened", "lower", "slowed",
]);

/** Direction words present in a text. */
export function directionWords(text: string): readonly string[] {
  const tokens = contentTokens(text).map(lightStem);
  const rise = [...RISE_VERBS].map((word) => word.toLowerCase());
  const fall = [...FALL_VERBS].map((word) => word.toLowerCase());
  const words: string[] = [];
  for (const token of tokens) {
    if (rise.includes(token) || rise.some((word) => lightStem(word) === token)) words.push(token);
    if (fall.includes(token) || fall.some((word) => lightStem(word) === token)) words.push(token);
  }
  return dedupe(words);
}

/** True when a text mixes rise and fall direction families. */
export function mixedDirections(text: string): boolean {
  const tokens = new Set(contentTokens(text).map(lightStem));
  const riseHit = [...RISE_VERBS].some((word) => tokens.has(lightStem(word)));
  const fallHit = [...FALL_VERBS].some((word) => tokens.has(lightStem(word)));
  return riseHit && fallHit;
}

/** Shared subject terms of two claims, excluding direction words. */
export function conflictSubject(claimA: string, claimB: string): string {
  const shared = sharedTerms(claimA, claimB, 6);
  const direction = new Set([...directionWords(claimA), ...directionWords(claimB)].map(lightStem));
  const subject = shared.filter((term) => !direction.has(term));
  return subject.length > 0 ? subject.slice(0, 4).join(", ") : shared.slice(0, 3).join(", ");
}
