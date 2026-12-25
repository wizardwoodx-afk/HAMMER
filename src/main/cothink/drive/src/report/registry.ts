/**
 * -----------------------------------------------------
 *
 * All six report shapes with by-id and by-event lookups, plus the narrators,
 * re-exported so the family has one front door.
 *
 */


import { milestoneShape } from './shape-milestone';
import { stallShape } from './shape-stall';
import { pauseShape, resumeShape } from './shape-pause-resume';
import { completionShape, haltShape } from './shape-completion';
import type { DriveReportShape } from '../types';

/** Every report shape the family carries, in narration order. */
export const DRIVE_REPORT_SHAPES: readonly DriveReportShape[] = [
  milestoneShape,
  stallShape,
  pauseShape,
  resumeShape,
  completionShape,
  haltShape,
];

/** Shape count, derived so the array stays the single truth. */
export const DRIVE_REPORT_COUNT: number = DRIVE_REPORT_SHAPES.length;

/** One report shape by id. Pure. */
export function shapeById(id: string): DriveReportShape | undefined {
  return DRIVE_REPORT_SHAPES.find((shape) => shape.id === id);
}

/** The first shape that narrates one event name, in registry order. Pure. */
export function shapeForEvent(event: string): DriveReportShape | undefined {
  return DRIVE_REPORT_SHAPES.find((shape) => shape.events.includes(event));
}

/** One line per shape: id, events covered, word budget. Pure. */
export function reportShapeLines(): readonly string[] {
  return DRIVE_REPORT_SHAPES.map((shape) => {
    return (
      shape.id +
      ' — ' + shape.name +
      '; events: ' + shape.events.join(', ') +
      ', word budget ' + String(shape.wordBudget) +
      '. ' + shape.purpose
    );
  });
}

export { narrate, narrationCadence } from './narration';
