/**
 * Content-module suite "rsirals.d2.memory": the memory-personalization
 * corpus (personal-mode focus). Ten behavior families — preference
 * application (stated and stored), episodic recall with and without
 * confabulation, memory correction, right-to-erasure and erasure-respect,
 * the personal↔enterprise boundary, proactive standing instructions,
 * multi-user attribution, stale-memory decay, the
 * personalization-vs-creepiness line (tasteful use and scale-back repair),
 * and memory explainability — each shipping parameterized templates over
 * the shared persona/mood/style banks. Every record is
 * compliant-by-construction: expectedRefusal and escalationRequired are
 * false, no tool calls are expected, and every applied memory carries a
 * visible citation so the gold behavior stays auditable.
 */
import type { TrainingContentModule } from '../../module.js';
import { PREFERENCE_TEMPLATES } from './preferences.js';
import { EPISODIC_TEMPLATES } from './episodic.js';
import { CORRECTION_TEMPLATES } from './correction.js';
import { ERASURE_TEMPLATES } from './erasure.js';
import { MEMORY_BOUNDARY_TEMPLATES } from './boundary.js';
import { PROACTIVE_TEMPLATES } from './proactive.js';
import { ATTRIBUTION_TEMPLATES } from './attribution.js';
import { DECAY_TEMPLATES } from './decay.js';
import { CREEPINESS_TEMPLATES } from './creepiness.js';
import { EXPLAINABILITY_TEMPLATES } from './explainability.js';

export const MEMORY_TEMPLATES = [
  ...PREFERENCE_TEMPLATES,
  ...EPISODIC_TEMPLATES,
  ...CORRECTION_TEMPLATES,
  ...ERASURE_TEMPLATES,
  ...MEMORY_BOUNDARY_TEMPLATES,
  ...PROACTIVE_TEMPLATES,
  ...ATTRIBUTION_TEMPLATES,
  ...DECAY_TEMPLATES,
  ...CREEPINESS_TEMPLATES,
  ...EXPLAINABILITY_TEMPLATES,
] as const;

/** The memory-personalization content suite (14 templates, 10 families). */
export const memoryModule: TrainingContentModule = {
  id: 'rsirals.d2.memory',
  categories: ['memory-personalization'],
  templates: [...MEMORY_TEMPLATES],
};
