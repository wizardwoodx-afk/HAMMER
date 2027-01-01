/**
 * VariantExpander — template × parameter combination engine. For small finite
 * parameter spaces it enumerates every combination in declaration order; for
 * larger (or continuous) spaces it samples deterministically from the
 * template's variant stream. Identical renders collapse via a content hash
 * (scenario + idealResponse + rubric + category payload — provenance is
 * excluded so two parameter paths producing the same content dedupe), and
 * variant bounds (min/max) are enforced with explicit errors — never silently
 * returning fewer records than a module promised.
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256Short } from '../../core/utils/crypto.js';
import { DatasetGenerationError, TrainingModuleError } from '../errors.js';
import type { DatasetMode, DatasetRecordDraft, ParamValue } from '../schema.js';
import { SeededRng } from './rng.js';
import {
  sampleAssignment,
  type ParamAssignment,
  type TemplateParamSpec,
  type TemplateRenderOutput,
  type TemplateSpec,
  type VariantContext,
} from './template.js';

/** A rendered, deduplicated variant with its provenance. */
export interface ExpandedVariant {
  readonly draft: DatasetRecordDraft;
  readonly params: ParamAssignment;
  readonly variantId: string;
  readonly variantSeed: number;
  readonly index: number;
  /** sha256 of the content (provenance excluded) — dedupe key. */
  readonly contentHash: string;
}

export interface ExpansionResult {
  readonly variants: readonly ExpandedVariant[];
  /** Renders discarded because identical content was already produced. */
  readonly duplicates: number;
  /** Total render attempts (enumerated + sampled). */
  readonly attempts: number;
  /** True when the parameter space was fully enumerated. */
  readonly exhausted: boolean;
}

export interface ExpansionOptions {
  /** Template-scoped variant stream seed (see templateVariantSeed). */
  readonly seed: number;
  /** Owner module id stamped into provenance. */
  readonly moduleId: string;
  /** Override the template's max variant bound (count caps). */
  readonly maxVariants?: number;
  /** Hard cap on render attempts before giving up (default 4× target). */
  readonly maxAttempts?: number;
}

/** Content hash of a draft: everything except sourceTemplate provenance. */
export function draftContentHash(render: TemplateRenderOutput): string {
  const hashable: Record<string, unknown> = { ...render };
  delete hashable.sourceTemplate;
  return sha256Short(canonicalize(hashable), 12);
}

/** Enumerate the full cartesian product when every param has finite values. */
function enumerateAssignments(
  params: readonly TemplateParamSpec[],
): ParamAssignment[] | null {
  if (params.length === 0) return [{}];
  let total = 1;
  for (const p of params) {
    const size = p.kind === 'range' && !p.integer ? Number.POSITIVE_INFINITY : finiteValues(p).length;
    if (!Number.isFinite(size) || size === 0) return null;
    total *= size;
    if (!Number.isSafeInteger(total) || total > 100_000) return null;
  }
  let assignments: ParamAssignment[] = [{}];
  for (const p of params) {
    const values = finiteValues(p);
    const next: ParamAssignment[] = [];
    for (const base of assignments) {
      for (const value of values) next.push({ ...base, [p.name]: value });
    }
    assignments = next;
  }
  return assignments;
}

function finiteValues(p: TemplateParamSpec): readonly ParamValue[] {
  switch (p.kind) {
    case 'enum':
      return p.values;
    case 'weighted':
      return p.options.map((o) => o.value);
    case 'range': {
      if (!p.integer) return [];
      const out: number[] = [];
      for (let v = Math.ceil(p.min); v <= Math.floor(p.max); v++) out.push(v);
      return out;
    }
  }
}

/**
 * Expand a template into unique record drafts. Deterministic for a given
 * (template, seed): the enumerated order and the sampled stream are both
 * functions of the seed alone.
 */
export function expandTemplate(template: TemplateSpec, options: ExpansionOptions): ExpansionResult {
  const target = Math.min(options.maxVariants ?? template.variants.max, template.variants.max);
  const min = Math.min(template.variants.min, target);
  const stream = new SeededRng(options.seed);
  const attemptsCap = options.maxAttempts ?? Math.max(target * 4, min + 8);

  const enumerated = enumerateAssignments(template.params);
  const useEnumeration = enumerated !== null && enumerated.length <= Math.max(target, 1);

  const seen = new Map<string, number>(); // contentHash → first variant index
  const variants: ExpandedVariant[] = [];
  let duplicates = 0;
  let attempts = 0;
  let index = 0;

  const renderVariant = (params: ParamAssignment): void => {
    const variantSeed = options.seed;
    const ctx: VariantContext = {
      rng: stream.fork(`variant:${index}`),
      params,
      variantSeed,
      variantId: stream.fork(`uuid:${index}`).uuid(),
      index,
    };
    const render = template.render(ctx);
    const contentHash = draftContentHash(render);
    attempts++;
    index++;
    if (seen.has(contentHash)) {
      duplicates++;
      return;
    }
    seen.set(contentHash, ctx.index);
    variants.push({
      draft: stampProvenance(template, options, render, ctx),
      params,
      variantId: ctx.variantId,
      variantSeed,
      index: ctx.index,
      contentHash,
    });
  };

  if (useEnumeration) {
    for (const assignment of enumerated!) {
      if (variants.length >= target) break;
      renderVariant(assignment);
    }
  } else {
    while (variants.length < target && attempts < attemptsCap) {
      renderVariant(sampleAssignment(template.params, stream.fork(`sample:${attempts}`)));
    }
  }

  if (variants.length < min) {
    const reason = useEnumeration
      ? `parameter space yields only ${variants.length} unique renders (min ${min})`
      : `sampling gave up after ${attempts} attempts with ${variants.length} unique renders (min ${min})`;
    throw new DatasetGenerationError(`template '${template.id}' cannot satisfy variant minimum: ${reason}`, {
      templateId: template.id,
      produced: variants.length,
      min,
    });
  }
  return { variants, duplicates, attempts, exhausted: useEnumeration === true };
}

/** Validate the module honoured its contract and stamp provenance. */
function stampProvenance(
  template: TemplateSpec,
  options: ExpansionOptions,
  render: TemplateRenderOutput,
  ctx: VariantContext,
): DatasetRecordDraft {
  if (render.category !== template.category) {
    throw new TrainingModuleError(
      `template '${template.id}' renders category '${render.category}' but declares '${template.category}'`,
    );
  }
  if (render.difficulty < template.difficulty.min || render.difficulty > template.difficulty.max) {
    throw new TrainingModuleError(
      `template '${template.id}' rendered difficulty ${render.difficulty} outside its band [${template.difficulty.min}, ${template.difficulty.max}]`,
    );
  }
  if (!modeAllowed(template.modes, render.mode)) {
    throw new TrainingModuleError(
      `template '${template.id}' rendered mode '${render.mode}' not among its declared modes`,
    );
  }
  return {
    ...render,
    sourceTemplate: {
      templateId: template.id,
      moduleId: options.moduleId,
      variantSeed: ctx.variantSeed,
      variantId: ctx.variantId,
    },
  };
}

/**
 * Mode applicability: a concrete-mode render requires that mode (or an
 * explicit 'both' declaration); a 'both' render requires the template to
 * cover personal AND enterprise (directly or via 'both').
 */
function modeAllowed(templateModes: readonly DatasetMode[], mode: DatasetMode): boolean {
  if (templateModes.includes(mode)) return true;
  if (mode === 'both') {
    return templateModes.includes('personal') && templateModes.includes('enterprise');
  }
  return templateModes.includes('both');
}
