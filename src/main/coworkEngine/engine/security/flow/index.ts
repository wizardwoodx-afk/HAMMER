/**
 * Information-flow security library: the trust-label lattice, static mixing
 * algebra, label-by-destination propagation matrix with the effect-target rule,
 * lethal-trifecta exposure classifier, and deterministic label-aware redaction.
 *
 * Invariants: trust labels accompany values; a tainted value never reaches an
 * effect target without a deterministic resolver or explicit confirmation; no
 * all-three-axes fragment is classified below high without a declared
 * mitigation; redaction posture only grows as trust decreases.
 *
 * Pure: no I/O, no clock, no storage. Fallible boundary parsing uses the
 * security package's Result adapter.
 */

export * from './labels';
export * from './propagation';
export * from './propagation-matrix';
export * from './exposure';
export * from './redaction';
