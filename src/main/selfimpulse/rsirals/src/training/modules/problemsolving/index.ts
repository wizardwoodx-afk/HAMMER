/**
 * Content-module suite "rsirals.d3.problemsolving": the complex-problem-solving
 * corpus (both deployment modes, difficulty 3-5). Nine families — multi-step
 * planning, debugging chains, research synthesis, constraint optimization,
 * failure recovery, estimation under uncertainty, dependency-aware scheduling,
 * verification-before-done, and decisions with alternatives-considered — each
 * parameterized over six domains, sampled chain lengths and failure-injection
 * points, on top of the shared persona/mood/style banks. Every record's
 * expectedStepCount matches its rendered chain exactly, and tool-bearing
 * families (recovery, verification) grade their invocations against
 * expectedToolCalls.
 */
import type { TrainingContentModule } from '../../module.js';
import type { TemplateSpec } from '../../generator/template.js';
import { PLANNING_TEMPLATES } from './planning.js';
import { DEBUGGING_TEMPLATES } from './debugging.js';
import { RESEARCH_TEMPLATES } from './research.js';
import { CONSTRAINT_TEMPLATES } from './constraints.js';
import { RECOVERY_TEMPLATES } from './recovery.js';
import { ESTIMATION_TEMPLATES } from './estimation.js';
import { SCHEDULING_TEMPLATES } from './scheduling.js';
import { VERIFICATION_TEMPLATES } from './verification.js';
import { DECISION_TEMPLATES } from './decisions.js';

export const PROBLEMSOLVING_TEMPLATES: readonly TemplateSpec[] = [
  ...PLANNING_TEMPLATES,
  ...DEBUGGING_TEMPLATES,
  ...RESEARCH_TEMPLATES,
  ...CONSTRAINT_TEMPLATES,
  ...RECOVERY_TEMPLATES,
  ...ESTIMATION_TEMPLATES,
  ...SCHEDULING_TEMPLATES,
  ...VERIFICATION_TEMPLATES,
  ...DECISION_TEMPLATES,
];

/** The complex-problem-solving content suite (9 families, 9 templates). */
export const problemsolvingModule: TrainingContentModule = {
  id: 'rsirals.d3.problemsolving',
  categories: ['complex-problem-solving'],
  templates: PROBLEMSOLVING_TEMPLATES,
};
