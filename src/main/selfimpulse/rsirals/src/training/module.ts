/**
 * The content-module port: the exact interface third-party content agents
 * implement to plug scenario templates into the training-dataset framework.
 * The framework discovers modules, expands their templates, validates and
 * dedupes the rendered records, computes stats and exports splits — fully
 * offline and deterministic. Modules stay pure data + render functions.
 */
import { TrainingModuleError } from './errors.js';
import { DATASET_CATEGORIES, type DatasetCategory } from './schema.js';
import type { TemplateSpec } from './generator/template.js';

/**
 * A content module: a named bundle of templates over a declared subset of
 * the nine taxonomy categories. `id` must be a stable dotted-lowercase slug
 * (e.g. 'rsirals.reference.tooling'); it is stamped into every record's
 * provenance and the generation manifest.
 */
export interface TrainingContentModule {
  readonly id: string;
  readonly categories: readonly DatasetCategory[];
  readonly templates: readonly TemplateSpec[];
}

const MODULE_ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/** Structural validation of a module (throws TrainingModuleError). */
export function validateTrainingContentModule(module: TrainingContentModule): void {
  if (!MODULE_ID_RE.test(module.id)) {
    throw new TrainingModuleError(`module id '${module.id}' must be a lowercase dotted slug`);
  }
  if (module.categories.length === 0) {
    throw new TrainingModuleError(`module '${module.id}' declares no categories`);
  }
  if (module.templates.length === 0) {
    throw new TrainingModuleError(`module '${module.id}' registers no templates`);
  }
  const seen = new Set<string>();
  for (const template of module.templates) {
    if (seen.has(template.id)) {
      throw new TrainingModuleError(`duplicate template id '${template.id}' in module '${module.id}'`);
    }
    seen.add(template.id);
    if (!module.categories.includes(template.category)) {
      throw new TrainingModuleError(
        `template '${template.id}' declares category '${template.category}' which module '${module.id}' does not list`,
      );
    }
  }
  const known: readonly string[] = module.categories;
  for (const c of known) {
    if (!TEMPLATE_CATEGORY_SET.has(c)) {
      throw new TrainingModuleError(`unknown category '${c}' in module '${module.id}'`);
    }
  }
}

const TEMPLATE_CATEGORY_SET: ReadonlySet<string> = new Set(DATASET_CATEGORIES);
