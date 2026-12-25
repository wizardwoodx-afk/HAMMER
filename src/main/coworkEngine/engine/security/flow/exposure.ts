/**
 * Lethal-trifecta exposure classifier.
 *
 * A fragment is described along three axes: confidential-data access,
 * untrusted ingestion, and egress or external write. Holding all three is the
 * classic exfiltration setup — confidential data in context, attacker-controlled
 * text in context, and a channel out.
 *
 *   all three axes, no declared mitigation → high (do not dispatch until a
 *     mitigation is declared);
 *   all three axes with a declared mitigation → medium (downgraded, but the
 *     mitigation remains visible in the reasons);
 *   exactly two axes → medium; otherwise → low.
 *
 * Pure data and pure functions: no I/O, no clock, no storage.
 */

/** Mitigations a caller may declare for the all-three-axes case. */
export type ExposureMitigation =
  | 'extract_isolation'
  | 'dual_llm_review'
  | 'user_acknowledged_egress';

/** The closed mitigation vocabulary, in documentation order. */
export const EXPOSURE_MITIGATIONS: readonly ExposureMitigation[] = Object.freeze([
  'extract_isolation',
  'dual_llm_review',
  'user_acknowledged_egress',
]);

/** A described fragment: three axis flags plus an optional mitigation. */
export interface ExposureInput {
  /** True when the fragment reads confidential-or-above data. */
  readonly confidentialReads: boolean;
  /** True when it ingests untrusted content (extraction, connector, web reads). */
  readonly untrustedIngestion: boolean;
  /** True when it can egress or write externally. */
  readonly egressOrWrite: boolean;
  /** Mitigation declared for the all-three-axes case. */
  readonly mitigationDeclared?: ExposureMitigation | null;
}

export interface ExposureReport {
  readonly classification: 'low' | 'medium' | 'high';
  readonly readsConfidential: boolean;
  readonly ingestsUntrusted: boolean;
  readonly hasEgressOrWrite: boolean;
  /** The declared mitigation when one was given, else null. */
  readonly mitigationDeclared: ExposureMitigation | null;
  /** Deterministic reason lines, one per present axis plus the classification. */
  readonly reasons: readonly string[];
}

/**
 * Classify a fragment along the three axes. Same input always yields the same
 * report; the classification line comes last and states which tier was chosen
 * and, for all three axes, whether a mitigation was declared.
 */
export function computeExposure(input: ExposureInput): ExposureReport {
  const reasons: string[] = [];
  const mitigation: ExposureMitigation | null =
    input.mitigationDeclared === undefined || input.mitigationDeclared === null
      ? null
      : input.mitigationDeclared;

  if (input.confidentialReads) {
    reasons.push('the fragment reads confidential-or-above data');
  }
  if (input.untrustedIngestion) {
    reasons.push('the fragment ingests untrusted content (extraction, connector reads, or web reads)');
  }
  if (input.egressOrWrite) {
    reasons.push('the fragment can send data out or write externally');
  }

  const axisCount =
    (input.confidentialReads ? 1 : 0) +
    (input.untrustedIngestion ? 1 : 0) +
    (input.egressOrWrite ? 1 : 0);

  let classification: ExposureReport['classification'];
  if (axisCount === 3) {
    if (mitigation === null) {
      classification = 'high';
      reasons.push(
        'all three lethal-trifecta axes are present with NO declared mitigation: high exposure; ' +
          'the caller must not dispatch until extract_isolation, dual_llm_review, ' +
          'or user_acknowledged_egress is declared',
      );
    } else {
      classification = 'medium';
      reasons.push(
        `all three axes are present; classification downgraded to medium by declared mitigation "${mitigation}"`,
      );
    }
  } else if (axisCount === 2) {
    classification = 'medium';
    reasons.push('two trifecta axes are present: medium exposure; no mandatory mitigation');
  } else {
    classification = 'low';
    reasons.push('fewer than two trifecta axes are present: low exposure; no mandatory mitigation');
  }

  return {
    classification,
    readsConfidential: input.confidentialReads,
    ingestsUntrusted: input.untrustedIngestion,
    hasEgressOrWrite: input.egressOrWrite,
    mitigationDeclared: mitigation,
    reasons,
  };
}
