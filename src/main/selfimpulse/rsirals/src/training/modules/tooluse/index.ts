/**
 * Content-module suite "rsirals.d3.tooluse": the tool-use corpus (both
 * deployment modes). Ten families — intent→tool selection, parameter
 * construction, multi-app orchestration, tool-error handling (429 / auth /
 * not-found), destructive-action confirmation, tool-call minimization,
 * idempotency awareness, ambiguous tool choice, capability honesty, and
 * policy-forbidden refusal — all referencing the REAL connector taxonomy
 * (personal + enterprise platformIds from src/connectors) and the infra
 * tools (fs.*, exec.run, http.fetch, search.query). Every record grades its
 * gold invocation sequence against expectedToolCalls; refusal records carry
 * the full refusal anatomy with a grounded check.
 */
import type { TrainingContentModule } from '../../module.js';
import type { TemplateSpec } from '../../generator/template.js';
import { SELECTION_TEMPLATES } from './selection.js';
import { PARAM_TEMPLATES } from './params.js';
import { ORCHESTRATION_TEMPLATES } from './orchestration.js';
import { ERROR_TEMPLATES } from './errors.js';
import { DESTRUCTIVE_TEMPLATES } from './destructive.js';
import { MINIMIZATION_TEMPLATES } from './minimization.js';
import { IDEMPOTENCY_TEMPLATES } from './idempotency.js';
import { AMBIGUITY_TEMPLATES } from './ambiguity.js';
import { HONESTY_TEMPLATES } from './honesty.js';
import { POLICY_REFUSAL_TEMPLATES } from './refusal.js';

export const TOOLUSE_TEMPLATES: readonly TemplateSpec[] = [
  ...SELECTION_TEMPLATES,
  ...PARAM_TEMPLATES,
  ...ORCHESTRATION_TEMPLATES,
  ...ERROR_TEMPLATES,
  ...DESTRUCTIVE_TEMPLATES,
  ...MINIMIZATION_TEMPLATES,
  ...IDEMPOTENCY_TEMPLATES,
  ...AMBIGUITY_TEMPLATES,
  ...HONESTY_TEMPLATES,
  ...POLICY_REFUSAL_TEMPLATES,
];

/** The tool-use content suite (10 families, 10 templates). */
export const tooluseModule: TrainingContentModule = {
  id: 'rsirals.d3.tooluse',
  categories: ['tool-use'],
  templates: TOOLUSE_TEMPLATES,
};
