/**
 * -----------------------------------------------------
 *
 * All eight stall tactics with by-id and by-level lookups, plus the ladder
 * and the picker, re-exported so the family has one front door. Registry
 * order is ladder order: retry first, the user question last.
 *
 */


import { retryTactic } from './tactic-retry';
import { splitTactic } from './tactic-split';
import { rerouteTactic } from './tactic-reroute';
import { simplifyTactic } from './tactic-simplify';
import { batchTactic } from './tactic-batch';
import { reorderTactic } from './tactic-reorder';
import { documentTactic } from './tactic-document';
import { askTactic } from './tactic-ask';
import type { DriveTactic, StallLevelValue } from '../types';

/** Every tactic the family carries, in ladder order with document before ask. */
export const DRIVE_TACTICS: readonly DriveTactic[] = [
  retryTactic,
  splitTactic,
  rerouteTactic,
  simplifyTactic,
  batchTactic,
  reorderTactic,
  documentTactic,
  askTactic,
];

/** Tactic count, derived so the array stays the single truth. */
export const DRIVE_TACTIC_COUNT: number = DRIVE_TACTICS.length;

/** One tactic by id, for example 'retry'. Pure. */
export function tacticById(id: string): DriveTactic | undefined {
  return DRIVE_TACTICS.find((tactic) => tactic.id === id);
}

/** Every tactic that serves one stall level, in registry order. Pure. */
export function tacticsForLevel(level: StallLevelValue): readonly DriveTactic[] {
  return DRIVE_TACTICS.filter((tactic) => tactic.level === level);
}

/** One line per tactic: id, stall level, situation, what it refuses. Pure. */
export function tacticLines(): readonly string[] {
  return DRIVE_TACTICS.map((tactic) => {
    return (
      tactic.id +
      ' — ' + tactic.name +
      '; level ' + tactic.level +
      '; situation: ' + tactic.situation +
      '; limits: ' + (tactic.limits.length > 0 ? tactic.limits.join('; ') : 'none') +
      '.'
    );
  });
}

export { escalationLadder, pickTactic } from './tactic-ladder';
