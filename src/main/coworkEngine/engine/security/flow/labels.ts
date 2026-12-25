/**
 * Trust-label vocabulary for information flowing through the engine.
 *
 * A single table gives the meaning of every label: its rank in a seven-point
 * total order (0 = most trusted, 6 = least trusted), the zone it originates
 * from, and why untrusted content is treated as attacker-influenceable until
 * something proves otherwise. Everything here is pure data and pure functions:
 * no I/O, no clock, no storage.
 *
 * Invariants:
 *   - the order is stable; `weakestLabel` always selects the less-trusted side
 *     and `labelRank` agrees with that choice for every pair;
 *   - trust never upgrades by mixing; untrusted content may supply data but
 *     never control flow, targets, or authority.
 */

import { domainError } from '../../shared/wireErrors';
import { err, ok, type Result } from '../types';

/* Vocabulary */

/** The seven trust labels, strongest first; index equals rank. */
export const TRUST_LABELS = [
  'trusted_user_input',
  'app_derived',
  'sandbox_output',
  'document_content',
  'connector_content',
  'web_content',
  'model_output',
] as const;

export type TrustLabel = (typeof TRUST_LABELS)[number];

/**
 * Labels whose content is attacker-influenceable by construction: it comes
 * from outside the reviewed core (connected accounts, files, the internet,
 * generated text, or programs handling untrusted input). Content with one of
 * these labels may inform data, never control flow or authority.
 */
export const UNTRUSTED_LABELS: ReadonlySet<TrustLabel> = new Set<TrustLabel>([
  'sandbox_output',
  'document_content',
  'connector_content',
  'web_content',
  'model_output',
]);

/** True when the label's content must be treated as attacker-influenceable. */
export function isUntrusted(label: TrustLabel): boolean {
  return UNTRUSTED_LABELS.has(label);
}

/**
 * Rank of each label, 0 (most trusted) to 6 (least trusted).
 *
 *   0. trusted_user_input — typed or confirmed by the human and attested by
 *      the host before any runtime logic saw it; the only label allowed to
 *      authorize anything by itself.
 *   1. app_derived — produced by deterministic engine code from data it may
 *      trust.
 *   2. sandbox_output — reviewed programs whose inputs may not be reviewed.
 *   3. document_content — file text; a classic injection channel.
 *   4. connector_content — connected accounts, writable by third parties.
 *   5. web_content — arbitrary internet content, attacker-controlled.
 *   6. model_output — generated text; the direct carrier of injected
 *      instructions aimed at the runtime. Data only, never control flow.
 */
export const LABEL_TRUST_RANK: Readonly<Record<TrustLabel, number>> = Object.freeze({
  trusted_user_input: 0,
  app_derived: 1,
  sandbox_output: 2,
  document_content: 3,
  connector_content: 4,
  web_content: 5,
  model_output: 6,
});

/** All labels sorted most-trusted to least-trusted, derived from the rank table. */
export const LABEL_TRUST_ORDER: readonly TrustLabel[] = (Object.keys(
  LABEL_TRUST_RANK,
) as TrustLabel[])
  .slice()
  .sort((a, b) => LABEL_TRUST_RANK[a] - LABEL_TRUST_RANK[b]);

/* Zones of origin */

/**
 * Zones that can produce labeled values. The approval surface only renders
 * prepared actions, so no label maps to it:
 *   Z0 — host process, the only zone that may attest user input;
 *   Z2 — renderer display, renders but never originates data;
 *   Z3 — engine utility process, plans and journals;
 *   Z4 — extraction, schema-validated typed values from untrusted text;
 *   Z5 — sandbox tier, document parsing and reviewed local programs;
 *   external — outside the application boundary (web, connectors).
 */
export type FlowZone = 'Z0' | 'Z2' | 'Z3' | 'Z4' | 'Z5' | 'external';

export const FLOW_ZONE_FOR_LABEL: Readonly<Record<TrustLabel, FlowZone>> = {
  trusted_user_input: 'Z0',
  app_derived: 'Z3',
  sandbox_output: 'Z5',
  document_content: 'Z5',
  connector_content: 'external',
  web_content: 'external',
  model_output: 'Z4',
};

/** The zone the label originates from. */
export function labelZone(label: TrustLabel): FlowZone {
  return FLOW_ZONE_FOR_LABEL[label];
}

/* Human-readable surface */

/** One-line description per label, shared by approval surfaces and audit records. */
export const LABEL_DESCRIPTIONS: Readonly<Record<TrustLabel, string>> = {
  trusted_user_input:
    'Typed or explicitly confirmed by you; attested by the host before any runtime logic saw it.',
  app_derived: 'Computed by deterministic engine code from data it is allowed to trust.',
  sandbox_output:
    'Produced by a reviewed program inside the sandbox; the program was reviewed, its inputs may not have been.',
  document_content:
    'Read from a file. Files are a common injection channel; treat as data only.',
  connector_content:
    'Came from one of your connected accounts (mail, calendar, drive). Anyone who can write to that account can influence it.',
  web_content:
    'Fetched from the open internet. Fully attacker-controllable; never carries authority.',
  model_output:
    'Generated by a language model. The direct carrier of injected instructions; may supply data, never control flow or targets.',
};

/** Human-readable one-liner for the label. */
export function labelDescription(label: TrustLabel): string {
  return LABEL_DESCRIPTIONS[label];
}

const UNTRUSTED_REASONS: Readonly<Partial<Record<TrustLabel, readonly string[]>>> = {
  sandbox_output: [
    'produced by code whose inputs may be untrusted even though the code was reviewed',
    'a sandbox escape or misconfiguration would silently upgrade its trust',
  ],
  document_content: [
    'parsed from files that may have been downloaded or shared by others',
    'document formats carry active content (macros, embedded scripts, hidden text)',
    'parsed in the sandbox tier precisely because it must not be trusted',
  ],
  connector_content: [
    'originates outside the application boundary (external zone)',
    'the connected account can be written to by third parties (any sender of a message)',
    'content is attacker-influenceable without any local compromise',
  ],
  web_content: [
    'fetched from the open internet; the server is fully attacker-controlled',
    'no authentication relationship exists between the user and the content author',
    'page text may be crafted specifically to redirect the runtime',
  ],
  model_output: [
    'generated text can contain instructions aimed at the runtime itself',
    'the model may have been influenced by injected content earlier in the same context',
    'outputs are schema-validated at most; semantics are never guaranteed',
  ],
};

/**
 * Why a label is treated as untrusted; empty for trusted labels. Consults
 * `isUntrusted` so the reason table and the membership set cannot disagree.
 */
export function untrustedReasons(label: TrustLabel): readonly string[] {
  if (!isUntrusted(label)) {
    return [];
  }
  const specific = UNTRUSTED_REASONS[label];
  if (specific !== undefined) {
    return specific;
  }
  return ['marked untrusted by the label set; no more specific rationale is registered'];
}

/* Algebra */

/** The less trusted of two labels; higher rank wins. Ranks are distinct. */
export function weakestLabel(a: TrustLabel, b: TrustLabel): TrustLabel {
  return LABEL_TRUST_RANK[b] > LABEL_TRUST_RANK[a] ? b : a;
}

/** True when `a` is at least as trusted as `b`. */
export function isAtLeastAsTrusted(a: TrustLabel, b: TrustLabel): boolean {
  return LABEL_TRUST_RANK[a] <= LABEL_TRUST_RANK[b];
}

/** 0 (most trusted) through 6 (least trusted). */
export function labelRank(label: TrustLabel): number {
  return LABEL_TRUST_RANK[label];
}

/** Negative when `a` is more trusted than `b`, positive when less, zero when equal. */
export function compareLabels(a: TrustLabel, b: TrustLabel): number {
  return LABEL_TRUST_RANK[a] - LABEL_TRUST_RANK[b];
}

/* Parse / format */

/** Parse a label from untrusted text; unknown strings fail closed. */
export function parseTrustLabel(value: string): TrustLabel | undefined {
  for (const label of TRUST_LABELS) {
    if (label === value) {
      return label;
    }
  }
  return undefined;
}

/**
 * Result-returning boundary for label strings arriving from storage, IPC, or
 * configuration. An unknown value becomes an INVALID_INPUT error rather than a
 * guessed rank, so callers must handle it explicitly.
 */
export function parseTrustLabelResult(value: string): Result<TrustLabel> {
  const label = parseTrustLabel(value);
  return label === undefined
    ? err(domainError('INVALID_INPUT', `Unknown trust label: ${value}`, { retryable: false }))
    : ok(label);
}

/** Stable one-line form for logs and approval surfaces. */
export function formatTrustLabel(label: TrustLabel): string {
  return `${label} (rank ${LABEL_TRUST_RANK[label]}, zone ${FLOW_ZONE_FOR_LABEL[label]})`;
}

/* Self-check */

/**
 * Proof that the rank table agrees with the algebra. For every pair the weaker
 * label and the trust comparison must match the ranks; every untrusted label
 * must have a reason and must rank below every trusted label. An empty list
 * means the lattice is consistent. This verifies, it never repairs.
 */
export function latticeConsistencyIssues(): readonly string[] {
  const issues: string[] = [];
  const labels = LABEL_TRUST_ORDER;
  for (const a of labels) {
    for (const b of labels) {
      if (a === b) {
        continue;
      }
      const expectedWeakest = LABEL_TRUST_RANK[a] >= LABEL_TRUST_RANK[b] ? a : b;
      const actualWeakest = weakestLabel(a, b);
      if (actualWeakest !== expectedWeakest) {
        issues.push(
          `weakestLabel(${a}, ${b}) returned "${actualWeakest}" but ranks require "${expectedWeakest}"`,
        );
      }
      const expectedAtLeast = LABEL_TRUST_RANK[a] <= LABEL_TRUST_RANK[b];
      const actualAtLeast = isAtLeastAsTrusted(a, b);
      if (actualAtLeast !== expectedAtLeast) {
        issues.push(
          `isAtLeastAsTrusted(${a}, ${b}) returned ${String(actualAtLeast)} but ranks require ${String(expectedAtLeast)}`,
        );
      }
    }
  }
  for (const label of UNTRUSTED_LABELS) {
    if (untrustedReasons(label).length === 0) {
      issues.push(`"${label}" is marked untrusted but untrustedReasons() is empty`);
    }
  }
  for (const untrusted of UNTRUSTED_LABELS) {
    for (const trusted of labels) {
      if (isUntrusted(trusted)) {
        continue;
      }
      if (LABEL_TRUST_RANK[untrusted] <= LABEL_TRUST_RANK[trusted]) {
        issues.push(
          `untrusted label "${untrusted}" does not rank below trusted label "${trusted}"`,
        );
      }
    }
  }
  return issues;
}
