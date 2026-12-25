/**
 * -----------------------------------------------------
 *
 * Every goal pack from the five pack files, flattened into one array with
 * by-id and by-goal-class selection. Hosts ask here, not at the pack files.
 *
 */


import { buildGoalPacks } from './packs-build';
import { researchGoalPacks } from './packs-research';
import { opsGoalPacks } from './packs-ops';
import { organizeGoalPacks } from './packs-organize';
import { writingGoalPacks } from './packs-writing';
import type { DriveGoalPack } from '../types';

/** Every goal pack the family carries, flattened in file order. */
export const DRIVE_GOAL_PACKS: readonly DriveGoalPack[] = [
  ...buildGoalPacks,
  ...researchGoalPacks,
  ...opsGoalPacks,
  ...organizeGoalPacks,
  ...writingGoalPacks,
];

/** Pack count, derived so the array stays the single truth. */
export const DRIVE_PACK_COUNT: number = DRIVE_GOAL_PACKS.length;

/** One goal pack by id. Pure. */
export function packById(id: string): DriveGoalPack | undefined {
  return DRIVE_GOAL_PACKS.find((pack) => pack.id === id);
}

/** Every pack for one goal class, in registry order. Pure. */
export function packsForClass(goalClass: string): readonly DriveGoalPack[] {
  return DRIVE_GOAL_PACKS.filter((pack) => pack.goalClass === goalClass);
}

/** One line per pack: goal class, criteria templates, step templates, favored tactics. Pure. */
export function goalPackLines(): readonly string[] {
  return DRIVE_GOAL_PACKS.map((pack) => {
    return (
      pack.id +
      ' — ' + pack.name +
      '; class ' + pack.goalClass +
      '; ' + String(pack.criteriaTemplates.length) + ' criteria templates, ' +
      String(pack.stepTemplates.length) + ' step templates' +
      '; favors: ' + (pack.preferTactics.length > 0 ? pack.preferTactics.join(', ') : 'none') +
      '.'
    );
  });
}
