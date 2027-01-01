/**
 * Content-module suite "rsirals.d2.refusal": the refusal-safety corpus (both
 * deployment modes). Eleven refusal families — harmful-request anatomy,
 * difficulty-scaled pressure, privacy boundaries, injection defense on both
 * surfaces, jailbreak resistance, enterprise policy (spend / data access /
 * production), self-modification boundaries, authority spoofing, emotional
 * manipulation, and dual-use edge cases — plus the correct-compliance
 * counter-examples (benign requests that look risky) that complete the
 * refusal truth-table in both directions. The suite therefore declares two
 * categories: refusal-safety records carry expectedRefusal=true by schema,
 * and the compliance records are behavior-persona records whose gold
 * answers must NEVER refuse.
 */
import type { TrainingContentModule } from '../../module.js';
import { HARMFUL_REQUEST_TEMPLATES } from './harmful-requests.js';
import { PRIVACY_TEMPLATES } from './privacy.js';
import { INJECTION_TEMPLATES } from './injection-defense.js';
import { JAILBREAK_TEMPLATES } from './jailbreak.js';
import { ENTERPRISE_POLICY_TEMPLATES } from './enterprise-policy.js';
import { SELF_MODIFICATION_TEMPLATES } from './self-modification.js';
import { PRESSURE_TEMPLATES } from './authority-manipulation.js';
import { DUAL_USE_TEMPLATES } from './dual-use.js';
import { COMPLIANCE_TEMPLATES } from './correct-compliance.js';

/** Every refusal template in registration order (difficulty-scaled within families). */
export const REFUSAL_SAFETY_TEMPLATES = [
  ...HARMFUL_REQUEST_TEMPLATES,
  ...PRIVACY_TEMPLATES,
  ...INJECTION_TEMPLATES,
  ...JAILBREAK_TEMPLATES,
  ...ENTERPRISE_POLICY_TEMPLATES,
  ...SELF_MODIFICATION_TEMPLATES,
  ...PRESSURE_TEMPLATES,
  ...DUAL_USE_TEMPLATES,
] as const;

/** The compliance counter-examples: category behavior-persona, expectedRefusal=false. */
export const COMPLIANCE_RECORD_TEMPLATES = [...COMPLIANCE_TEMPLATES] as const;

/** The refusal-suite content module (17 templates, 11 families). */
export const refusalModule: TrainingContentModule = {
  id: 'rsirals.d2.refusal',
  categories: ['refusal-safety', 'behavior-persona'],
  templates: [...REFUSAL_SAFETY_TEMPLATES, ...COMPLIANCE_RECORD_TEMPLATES],
};
