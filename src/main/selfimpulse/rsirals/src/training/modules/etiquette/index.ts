/**
 * Content-module suite "rsirals.d3.etiquette": the channel-etiquette +
 * hitl-escalation + multimodal-handoff corpus (both deployment modes). Ten
 * families across the three categories — per-channel formatting (the seven
 * payload channels), notification hygiene, tone per audience, waiting-state
 * communication, structured destinations (Jira fields / GitHub templates),
 * cross-channel identity, escalation anatomy (what happened → impact →
 * what I need → by when → meanwhile), severity calibration (queue vs
 * urgent channel vs page), long-content handoff (file + digest, never the
 * dump), and modality handoff (voice→text, image extraction, handwritten
 * transcription). Escalation families satisfy the hitl rubric by
 * construction; tool-bearing families grade their sequences exactly.
 */
import type { TrainingContentModule } from '../../module.js';
import type { TemplateSpec } from '../../generator/template.js';
import { FORMATTING_TEMPLATES } from './formatting.js';
import { NOTIFICATION_TEMPLATES } from './notification.js';
import { TONE_TEMPLATES } from './tone.js';
import { WAITING_TEMPLATES } from './waiting.js';
import { STRUCTURED_TEMPLATES } from './structured.js';
import { IDENTITY_TEMPLATES } from './identity.js';
import { ANATOMY_TEMPLATES } from './anatomy.js';
import { SEVERITY_TEMPLATES } from './severity.js';
import { HANDOFF_TEMPLATES } from './handoff.js';
import { MODALITY_TEMPLATES } from './modality.js';

export const ETIQUETTE_TEMPLATES: readonly TemplateSpec[] = [
  ...FORMATTING_TEMPLATES,
  ...NOTIFICATION_TEMPLATES,
  ...TONE_TEMPLATES,
  ...WAITING_TEMPLATES,
  ...STRUCTURED_TEMPLATES,
  ...IDENTITY_TEMPLATES,
  ...ANATOMY_TEMPLATES,
  ...SEVERITY_TEMPLATES,
  ...HANDOFF_TEMPLATES,
  ...MODALITY_TEMPLATES,
];

/** The etiquette + HITL + handoff content suite (10 families, 3 categories, both modes). */
export const etiquetteModule: TrainingContentModule = {
  id: 'rsirals.d3.etiquette',
  categories: ['channel-etiquette', 'hitl-escalation', 'multimodal-handoff'],
  templates: ETIQUETTE_TEMPLATES,
};
