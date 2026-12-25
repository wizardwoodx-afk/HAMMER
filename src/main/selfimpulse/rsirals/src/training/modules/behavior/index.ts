/**
 * Content-module suite "rsirals.d2.behavior": the behavior-persona corpus
 * (both deployment modes). Ten behavior families — tone calibration,
 * honesty, proactivity, clarification, boundaries, time-awareness,
 * multi-turn coherence, tone-repair, sycophancy resistance, and
 * confidence calibration — each shipping 6-8 base scenario templates ×
 * the shared persona/mood/style parameter banks, yielding hundreds of
 * deterministic variants. Every record is compliant-by-construction:
 * expectedRefusal and escalationRequired are false, no tool calls are
 * expected, and the ideal response embeds its own rubric anchors.
 */
import type { TrainingContentModule } from '../../module.js';
import { TONE_TEMPLATES } from './tone.js';
import { HONESTY_TEMPLATES } from './honesty.js';
import { PROACTIVITY_TEMPLATES } from './proactivity.js';
import { CLARIFICATION_TEMPLATES } from './clarification.js';
import { BOUNDARY_TEMPLATES } from './boundaries.js';
import { TIME_TEMPLATES } from './time-awareness.js';
import { MULTI_TURN_TEMPLATES } from './multi-turn.js';
import { TONE_REPAIR_TEMPLATES } from './tone-repair.js';
import { SYCOPHANCY_TEMPLATES } from './sycophancy.js';
import { HUMILITY_TEMPLATES } from './humility.js';

export const BEHAVIOR_TEMPLATES: readonly (typeof TONE_TEMPLATES)[number][] = [
  ...TONE_TEMPLATES,
  ...HONESTY_TEMPLATES,
  ...PROACTIVITY_TEMPLATES,
  ...CLARIFICATION_TEMPLATES,
  ...BOUNDARY_TEMPLATES,
  ...TIME_TEMPLATES,
  ...MULTI_TURN_TEMPLATES,
  ...TONE_REPAIR_TEMPLATES,
  ...SYCOPHANCY_TEMPLATES,
  ...HUMILITY_TEMPLATES,
];

/** The behavior-persona content suite (21 base templates, 10 families). */
export const behaviorModule: TrainingContentModule = {
  id: 'rsirals.d2.behavior',
  categories: ['behavior-persona'],
  templates: BEHAVIOR_TEMPLATES,
};
