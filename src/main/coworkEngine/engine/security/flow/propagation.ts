/**
 * Static trust-label algebra used by every consumer of the lattice.
 *
 * The list-level mixing rules: join an operation's own label with the labels of
 * its inputs (the weakest wins), fold a list to its weakest member, and fail
 * closed for values whose producer is unknown.
 *
 * Missing labels degrade toward more suspicion, never less: an empty list
 * folds to `UNKNOWN_LABEL_FALLBACK`, the least-trusted label.
 */

import type { TrustLabel } from './labels';
import { weakestLabel } from './labels';

/** Ascribed to values whose labels are missing or whose producer is unknown. */
export const UNKNOWN_LABEL_FALLBACK: TrustLabel = 'model_output';

/**
 * Fold a list to its weakest member via `weakestLabel`. An empty list folds to
 * `UNKNOWN_LABEL_FALLBACK`: no evidence means no trust.
 */
export function combineLabels(labels: readonly TrustLabel[]): TrustLabel {
  let acc: TrustLabel | undefined;
  for (const label of labels) {
    acc = acc === undefined ? label : weakestLabel(acc, label);
  }
  return acc === undefined ? UNKNOWN_LABEL_FALLBACK : acc;
}

/**
 * Per-operation join: the operation's label weakened by the weakest of its
 * inputs. With no inputs the operation label stands. Mixing never upgrades.
 */
export function joinWithOperation(
  opLabel: TrustLabel,
  inputLabels: readonly TrustLabel[],
): TrustLabel {
  if (inputLabels.length === 0) {
    return opLabel;
  }
  return weakestLabel(opLabel, combineLabels(inputLabels));
}
