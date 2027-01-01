/**
 * Built-in reference content modules for the RSIRALS agent training dataset.
 * `discoverBuiltinModules()` is the default module set used by the pipeline
 * and the `rsirals dataset generate` CLI; external content agents register
 * their own modules through the same TrainingContentModule port.
 */
import { validateTrainingContentModule, type TrainingContentModule } from '../module.js';
import { referenceEnterpriseModule } from './reference-enterprise.js';
import { referencePersonaModule } from './reference-persona.js';
import { referenceToolingModule } from './reference-tooling.js';
import { behaviorModule } from './behavior/index.js';
import { refusalModule } from './refusal/index.js';
import { memoryModule } from './memory/index.js';
import { problemsolvingModule } from './problemsolving/index.js';
import { tooluseModule } from './tooluse/index.js';
import { enterpriseModule } from './enterprise/index.js';
import { etiquetteModule } from './etiquette/index.js';

/** The reference modules (persona, tooling, enterprise), validated at import. */
export const BUILTIN_MODULES: readonly TrainingContentModule[] = [
  referencePersonaModule,
  referenceToolingModule,
  referenceEnterpriseModule,
  behaviorModule,
  refusalModule,
  memoryModule,
  problemsolvingModule,
  tooluseModule,
  enterpriseModule,
  etiquetteModule,
];

/**
 * Discovery entry point: returns the built-in modules after structural
 * validation. Additional modules are registered on the GeneratorRegistry by
 * callers (see pipeline.buildDataset).
 */
export function discoverBuiltinModules(): readonly TrainingContentModule[] {
  for (const module of BUILTIN_MODULES) validateTrainingContentModule(module);
  return BUILTIN_MODULES;
}
