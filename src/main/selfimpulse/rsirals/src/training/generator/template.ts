/**
 * TemplateSpec — the declarative contract a content module's template must
 * fulfil: a parameter space (enum / range / weighted samplers), variant
 * bounds, category + mode metadata, difficulty band and a deterministic
 * `render` function that turns a sampled variant into a record draft.
 * The framework (VariantExpander + GeneratorRegistry) owns seeding, dedupe
 * and validation; templates are pure content functions.
 */
import type {
  DatasetCategory,
  DatasetMode,
  DatasetRecordDraft,
  Difficulty,
  DistributiveOmit,
  ParamValue,
} from '../schema.js';
import { TrainingModuleError } from '../errors.js';
import { SeededRng } from './rng.js';

/* ------------------------------------------------------------------ */
/* Parameter spaces                                                    */
/* ------------------------------------------------------------------ */

/** Choose from a fixed list of values (uniformly). */
export interface EnumParamSpec {
  readonly kind: 'enum';
  readonly name: string;
  readonly values: readonly ParamValue[];
}

/** Choose a number from an (inclusive) range, integer or float. */
export interface RangeParamSpec {
  readonly kind: 'range';
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly integer: boolean;
}

/** Choose from weighted options (non-uniform sampling). */
export interface WeightedParamSpec {
  readonly kind: 'weighted';
  readonly name: string;
  readonly options: ReadonlyArray<{ readonly value: ParamValue; readonly weight: number }>;
}

export type TemplateParamSpec = EnumParamSpec | RangeParamSpec | WeightedParamSpec;

/** Sampled parameter assignment for one variant. */
export type ParamAssignment = Readonly<Record<string, ParamValue>>;

/** Draw one parameter value with an external sampler (rng injectable). */
export function sampleParam(spec: TemplateParamSpec, rng: SeededRng): ParamValue {
  switch (spec.kind) {
    case 'enum':
      return rng.pick(spec.values);
    case 'range': {
      const value = rng.range(spec.min, spec.max + (spec.integer ? 1 : 0));
      return spec.integer ? Math.floor(Math.min(value, spec.max)) : value;
    }
    case 'weighted':
      return rng.weighted(
        spec.options.map((o) => o.value),
        spec.options.map((o) => o.weight),
      );
  }
}

/** Sample a full assignment for every declared parameter. */
export function sampleAssignment(params: readonly TemplateParamSpec[], rng: SeededRng): ParamAssignment {
  const assignment: Record<string, ParamValue> = {};
  for (const spec of params) assignment[spec.name] = sampleParam(spec, rng);
  return assignment;
}

/** Count of distinct values a parameter can take (range → bucket estimate). */
export function paramSpaceSize(spec: TemplateParamSpec): number {
  switch (spec.kind) {
    case 'enum':
      return spec.values.length;
    case 'range':
      return spec.integer ? Math.max(1, Math.floor(spec.max) - Math.ceil(spec.min) + 1) : Number.POSITIVE_INFINITY;
    case 'weighted':
      return spec.options.length;
  }
}

/** Human-readable parameter description for manifests. */
export function describeParam(spec: TemplateParamSpec): string {
  switch (spec.kind) {
    case 'enum':
      return `${spec.name}: enum(${spec.values.map((v) => JSON.stringify(v)).join(' | ')})`;
    case 'range':
      return `${spec.name}: range(${spec.min}..${spec.max}${spec.integer ? ', int' : ''})`;
    case 'weighted':
      return `${spec.name}: weighted(${spec.options.map((o) => `${JSON.stringify(o.value)}×${o.weight}`).join(', ')})`;
  }
}

/* ------------------------------------------------------------------ */
/* Variant context + template contract                                 */
/* ------------------------------------------------------------------ */

/** Everything a template's render function receives. */
export interface VariantContext {
  /** RNG forked from the template's variant stream for THIS variant. */
  readonly rng: SeededRng;
  /** Sampled parameter assignment. */
  readonly params: ParamAssignment;
  /** Seed of the variant stream (template-scoped, run-derived). */
  readonly variantSeed: number;
  /** Deterministic uuid-shaped variant id. */
  readonly variantId: string;
  /** Index of this variant within the template's expansion order. */
  readonly index: number;
}

/** What a template's render function returns (provenance is stamped by the expander). */
export type TemplateRenderOutput = DistributiveOmit<DatasetRecordDraft, 'sourceTemplate'>;

/**
 * A deterministic record-generation template. `id` must be
 * `<category>.<name>` so category routing is visible in provenance.
 */
export interface TemplateSpec {
  readonly id: string;
  readonly category: DatasetCategory;
  readonly description: string;
  readonly modes: readonly DatasetMode[];
  /** Difficulty band the rendered records fall into. */
  readonly difficulty: { readonly min: Difficulty; readonly max: Difficulty };
  readonly params: readonly TemplateParamSpec[];
  /** Variant bounds enforced by the expander (unique renders). */
  readonly variants: { readonly min: number; readonly max: number };
  /** Pure: render one record draft from the sampled variant. */
  render(ctx: VariantContext): TemplateRenderOutput;
}

/** Template metadata without the render closure (manifest-safe). */
export interface TemplateDescriptor {
  readonly id: string;
  readonly moduleId: string;
  readonly category: DatasetCategory;
  readonly description: string;
  readonly modes: readonly DatasetMode[];
  readonly difficulty: { readonly min: Difficulty; readonly max: Difficulty };
  readonly params: readonly string[];
  readonly variants: { readonly min: number; readonly max: number };
}

/** Structural contract check for a template (throws TrainingModuleError). */
export function validateTemplateSpec(template: TemplateSpec): void {
  const prefix = `${template.category}.`;
  if (!template.id.startsWith(prefix)) {
    throw new TrainingModuleError(`template id '${template.id}' must start with '${prefix}'`);
  }
  if (template.variants.min < 0 || template.variants.max < template.variants.min) {
    throw new TrainingModuleError(`template '${template.id}' has invalid variant bounds`);
  }
  if (template.difficulty.min > template.difficulty.max) {
    throw new TrainingModuleError(`template '${template.id}' has inverted difficulty band`);
  }
  if (template.modes.length === 0) {
    throw new TrainingModuleError(`template '${template.id}' declares no modes`);
  }
  const names = new Set<string>();
  for (const p of template.params) {
    if (names.has(p.name)) throw new TrainingModuleError(`duplicate param '${p.name}' in template '${template.id}'`);
    names.add(p.name);
    if (p.kind === 'enum' && p.values.length === 0) {
      throw new TrainingModuleError(`enum param '${p.name}' in '${template.id}' has no values`);
    }
    if (p.kind === 'weighted' && p.options.length === 0) {
      throw new TrainingModuleError(`weighted param '${p.name}' in '${template.id}' has no options`);
    }
    if (p.kind === 'range' && p.max < p.min) {
      throw new TrainingModuleError(`range param '${p.name}' in '${template.id}' has inverted bounds`);
    }
  }
}


