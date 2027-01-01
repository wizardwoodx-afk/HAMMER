/**
 * -----------------------------------------------------
 *
 * All eight criterion kinds with a by-id lookup, plus the criterion builder
 * and the string parser, re-exported so the family has one front door.
 *
 */


import { commandSucceedsKind } from './kind-command-succeeds';
import { outputContainsKind } from './kind-output-contains';
import { fileExistsKind } from './kind-file-exists';
import { fileContainsKind } from './kind-file-contains';
import { urlLoadsKind } from './kind-url-loads';
import { textMatchesKind } from './kind-text-matches';
import { countReachesKind } from './kind-count-reaches';
import { customCheckKind } from './kind-custom-check';
import type { DriveCriterionKind } from '../types';

/** Every criterion kind the family carries, in canon order. */
export const DRIVE_CRITERIA_KINDS: readonly DriveCriterionKind[] = [
  commandSucceedsKind,
  outputContainsKind,
  fileExistsKind,
  fileContainsKind,
  urlLoadsKind,
  textMatchesKind,
  countReachesKind,
  customCheckKind,
];

/** Kind count, derived so the array stays the single truth. */
export const DRIVE_CRITERIA_COUNT: number = DRIVE_CRITERIA_KINDS.length;

/** One criterion kind by id, for example 'file-exists'. Pure. */
export function kindById(id: string): DriveCriterionKind | undefined {
  return DRIVE_CRITERIA_KINDS.find((kind) => kind.id === id);
}

/** One line per kind: id, name, params it expects. Pure. */
export function criteriaKindLines(): readonly string[] {
  return DRIVE_CRITERIA_KINDS.map((kind) => {
    const params = kind.paramSpec.map((entry) => (entry.required ? entry.key : '[' + entry.key + ']'));
    return kind.id + ' — ' + kind.name + '; params: ' + (params.length > 0 ? params.join(', ') : 'none') + '.';
  });
}

export { buildCriterion, parseCriterionString } from './criterion-build';
