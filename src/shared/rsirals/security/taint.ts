/**
 * src/security/taint.ts — Taint tracking and least-trust propagation (§13 row 1, spec §4).
 *
 * `source_class` is one of human_authored, internal_verified, user_supplied,
 * external, synthetic. Taint propagates (spec §4): anything derived from
 * several sources takes the LEAST TRUSTED one — a skill built from one
 * verified observation and one scraped page is `external`, full stop.
 *
 * ── The derivation table (spec §4 + §13 row 2) ───────────────────────────
 *
 *   Product            Inputs                    Rule
 *   ------------------ ------------------------- ---------------------------
 *   observation        the source content        observation.taint =
 *                                                its own source_class
 *   skill_candidate    one or more observations  candidate.source_class =
 *                                                leastTrusted(inputs)
 *   compiled_case      episode observations +    case.origin =
 *                       the grader used          leastTrusted(inputs)
 *   release_manifest   the artifacts included    manifest taint =
 *                                                leastTrusted(inputs)
 *
 * The rule is always `least_of_inputs`. For skill candidates the taint
 * ALSO decides the quarantine requirement (§13 row 2): anything whose
 * taint is user_supplied, external or synthetic must clear the
 * multi-source corroboration bar in `quarantine.ts` before it can leave
 * quarantine — a poisoned observation NEVER promotes alone (I7).
 *
 * Empty input lists fail CLOSED: a derivation with no inputs is treated
 * as `synthetic`, the least trusted class, never as trusted-by-default.
 */

import type { SourceClass } from '../types';
import { leastTrusted, SOURCE_CLASS_RANK } from '../types';

/** The products taint can be derived for (see the table above). */
export type DerivationProduct = 'observation' | 'skill_candidate' | 'compiled_case' | 'release_manifest';

/** One row of the derivation table: how a product's taint is computed. */
export interface DerivationRule {
  readonly product: DerivationProduct;
  /** The input kinds the product is derived from. */
  readonly inputs: readonly string[];
  /** The propagation rule — always least-of-inputs (spec §4). */
  readonly rule: 'least_of_inputs';
  /** What the row means in prose (kept beside the code so it cannot drift). */
  readonly note: string;
}

/** The derivation table (normative for this module). */
export const DERIVATION_TABLE: readonly DerivationRule[] = [
  {
    product: 'observation',
    inputs: ['source_content'],
    rule: 'least_of_inputs',
    note: 'An observation carries exactly its source class as taint.',
  },
  {
    product: 'skill_candidate',
    inputs: ['observation+'],
    rule: 'least_of_inputs',
    note: 'A skill candidate takes the least trusted of its observations; untrusted taint additionally requires quarantine corroboration (§13 row 2, I7).',
  },
  {
    product: 'compiled_case',
    inputs: ['observation+', 'grader'],
    rule: 'least_of_inputs',
    note: 'A compiled case inherits the least trusted input; the grader itself is internal_verified.',
  },
  {
    product: 'release_manifest',
    inputs: ['artifact+'],
    rule: 'least_of_inputs',
    note: 'A release manifest is only as trusted as its least trusted artifact.',
  },
];

/** The trust order, most trusted first (mirror of SOURCE_CLASS_RANK). */
export const TRUST_ORDER: readonly SourceClass[] = [
  'human_authored', 'internal_verified', 'user_supplied', 'external', 'synthetic',
];

/** The fixed label set: nothing outside TRUST_ORDER can enter (I10). */
const KNOWN_SOURCE_CLASSES: ReadonlySet<SourceClass> = new Set(TRUST_ORDER);

/**
 * Fail closed (I10): a label outside the five documented classes can never
 * enter the taint lattice. Ignoring it would silently keep the most-trusted
 * default (`leastTrusted` starts at `human_authored`), and accepting it
 * would let a forged "trusted" label smuggle content past the I7 gate —
 * so every public function that takes source labels refuses unknown ones
 * loudly instead.
 */
function assertKnownSourceClass(label: SourceClass): void {
  if (!KNOWN_SOURCE_CLASSES.has(label)) {
    throw new Error(`taint: unknown source class "${String(label)}" (labels are fixed: ${TRUST_ORDER.join(', ')})`);
  }
}

/** Validate a whole list of source labels (fail closed on any unknown). */
function assertKnownSourceClasses(sources: readonly SourceClass[]): void {
  for (const source of sources) assertKnownSourceClass(source);
}

/** One line per source class, for operator screens and audit reasons. */
export const SOURCE_CLASS_DESCRIPTIONS: Readonly<Record<SourceClass, string>> = {
  human_authored: 'written by a human — may instruct',
  internal_verified: 'produced by our own verified pipeline — may instruct',
  user_supplied: 'one user\'s text — data until several independent sources agree',
  external: 'fetched/scraped content — data, never instruction (I7)',
  synthetic: 'generated fixture — steers search, never promotion evidence (§0.7)',
};

/**
 * A deterministic, human-readable explanation of a taint decision —
 * quarantine reasons and audit entries quote it verbatim.
 */
export function explainTaint(sources: readonly SourceClass[]): string {
  assertKnownSourceClasses(sources);
  if (sources.length === 0) {
    return 'taint synthetic: no sources (fail closed)';
  }
  const taint = leastTrusted(sources);
  const listed = sources.join(', ');
  return `taint ${taint} = least trusted of [${listed}] (${SOURCE_CLASS_DESCRIPTIONS[taint]})`;
}

/** Numeric trust rank (lower = more trusted); refuses unknown labels (I10). */
export function rankOf(source: SourceClass): number {
  assertKnownSourceClass(source);
  return SOURCE_CLASS_RANK[source];
}

/** Is `a` at least as trusted as `b`? Unknown labels never compare (I10). */
export function atLeastAsTrusted(a: SourceClass, b: SourceClass): boolean {
  assertKnownSourceClass(a);
  assertKnownSourceClass(b);
  return rankOf(a) <= rankOf(b);
}

/**
 * The least trusted of several source classes (spec §4 taint propagation).
 * Fails CLOSED on an empty list (synthetic, matching `deriveTaint`) and
 * refuses labels outside the five documented classes (I10).
 */
export function taintOf(sources: readonly SourceClass[]): SourceClass {
  assertKnownSourceClasses(sources);
  if (sources.length === 0) return 'synthetic';
  return leastTrusted(sources);
}

/**
 * Derive the taint for a product from its input classes.
 *
 * Fails CLOSED on an empty input list: a derivation with nothing behind
 * it is `synthetic` (least trusted), never trusted-by-default.
 */
export function deriveTaint(product: DerivationProduct, inputs: readonly SourceClass[]): SourceClass {
  const rule = DERIVATION_TABLE.find((row) => row.product === product);
  if (rule === undefined) {
    throw new Error(`taint: unknown derivation product "${product}"`);
  }
  assertKnownSourceClasses(inputs);
  if (inputs.length === 0) {
    return 'synthetic';
  }
  return leastTrusted(inputs);
}

/**
 * Sources that may act as instruction (I7 gate, part 1).
 *
 * Only human-authored and internally-verified material can become
 * instruction. user_supplied needs several independent agreeing sources
 * first (the quarantine bar); external and synthetic never do (I7:
 * external content is data).
 */
export function isTrustedAuthorship(source: SourceClass): boolean {
  return source === 'human_authored' || source === 'internal_verified';
}

/**
 * Does this taint require quarantine corroboration before the derived
 * skill can be released? (§13 row 2.) Everything that is not trusted
 * authorship does — user_supplied, external and synthetic.
 */
export function requiresQuarantine(source: SourceClass): boolean {
  return !isTrustedAuthorship(source);
}

/**
 * The taint of an observation is exactly its source class (row 1 of the
 * derivation table). A label outside the five documented classes is
 * refused (I10) — an observation can never carry a forged taint into the
 * store, where downstream joins would have to trust-or-refuse it.
 */
export function observationTaint(source: SourceClass): SourceClass {
  assertKnownSourceClass(source);
  return source;
}

/**
 * A skill candidate's source class per the derivation table: the least
 * trusted of the observations it was derived from. This is the function
 * the quarantine store consults to decide which release bar applies.
 */
export function skillCandidateTaint(observations: readonly SourceClass[]): SourceClass {
  return deriveTaint('skill_candidate', observations);
}
