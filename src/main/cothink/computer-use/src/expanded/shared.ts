/** Shared vocabulary for pattern-family expansion modules. */

/** One weighted detection signal. */
export interface PatternSignal {
  readonly label: string;
  readonly weight: number;
  readonly kind: 'behavior' | 'metric' | 'timing' | 'context';
}

/** One threshold the pattern checks. */
export interface PatternThreshold {
  readonly metric: string;
  readonly op: '>=' | '<=' | '==';
  readonly value: number;
  readonly rationale: string;
}

/** A prescribed intervention step. */
export type PatternIntervention = string;

/** Evidence the user should confirm. */
export interface PatternEvidence {
  readonly ask: string;
  readonly kind: 'question' | 'reading' | 'confirmation';
  readonly required: boolean;
}

/** How loud this pattern is when it fires. */
export type PatternSeverity = 'low' | 'medium' | 'high' | 'critical';
