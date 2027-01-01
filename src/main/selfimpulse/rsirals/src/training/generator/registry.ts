/**
 * GeneratorRegistry — content modules register their templates here; the
 * registry runs template expansion in parallel batches (order-preserving, so
 * parallelism never changes output), emits typed progress events, honours
 * AbortSignal cancellation and produces the deterministic generation
 * manifest. Records keep draft form until the validation pipeline stamps
 * ids + quality checks (ids are computed here for manifest content hashes).
 */
import { CancelledError } from '../../core/errors/index.js';
import { TrainingModuleError } from '../errors.js';
import { computeRecordId, type DatasetCategory, type DatasetMode, type DatasetRecordDraft } from '../schema.js';
import type { TrainingContentModule } from '../module.js';
import { buildGenerationManifest, buildTemplateEntry, type GenerationManifest } from './manifest.js';
import { templateVariantSeed } from './rng.js';
import { describeParam, validateTemplateSpec, type TemplateDescriptor, type TemplateSpec } from './template.js';
import { expandTemplate, type ExpansionResult } from './variant-expander.js';

/** Typed progress events emitted during generation. */
export type GenerationProgressEvent =
  | { readonly type: 'start'; readonly seed: string; readonly templates: number }
  | { readonly type: 'batch-start'; readonly batchIndex: number; readonly batchSize: number }
  | {
      readonly type: 'template-done';
      readonly templateId: string;
      readonly category: DatasetCategory;
      readonly records: number;
      readonly duplicates: number;
    }
  | { readonly type: 'done'; readonly records: number; readonly duplicates: number };

export interface GenerationOptions {
  readonly seed: string | number;
  /** Restrict generation to these categories (default: all). */
  readonly categories?: readonly DatasetCategory[];
  /** Restrict generation to these modes (default: all). */
  readonly modes?: readonly DatasetMode[];
  /** Cap variants per template (default: template's own max). */
  readonly maxVariantsPerTemplate?: number;
  /** Templates expanded concurrently per batch (default 8). */
  readonly batchSize?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: GenerationProgressEvent) => void;
}

/** One generated record: draft + computed identity + content hash. */
export interface GeneratedRecord {
  readonly draft: DatasetRecordDraft;
  readonly recordId: string;
  /** Content hash used for cross-template dedupe. */
  readonly contentHash: string;
  readonly templateId: string;
}

export interface GenerationOutput {
  readonly records: readonly GeneratedRecord[];
  readonly manifest: GenerationManifest;
}

interface RegisteredEntry {
  readonly spec: TemplateSpec;
  readonly descriptor: TemplateDescriptor;
  readonly moduleId: string;
}

/** Registry of content modules and their templates, in registration order. */
export class GeneratorRegistry {
  private readonly entries: RegisteredEntry[] = [];
  private readonly templateIds = new Set<string>();
  private readonly moduleIds = new Set<string>();

  /** Register a content module (duplicate module/template ids throw). */
  registerModule(module: TrainingContentModule): void {
    if (this.moduleIds.has(module.id)) {
      throw new TrainingModuleError(`module '${module.id}' is already registered`);
    }
    for (const template of module.templates) {
      if (this.templateIds.has(template.id)) {
        throw new TrainingModuleError(`template id '${template.id}' already registered by another module`);
      }
    }
    // Full structural checks before any mutation.
    for (const template of module.templates) {
      validateTemplateSpec(template);
      if (!module.categories.includes(template.category)) {
        throw new TrainingModuleError(
          `template '${template.id}' declares category '${template.category}' which module '${module.id}' does not list`,
        );
      }
    }
    if (module.categories.length === 0) {
      throw new TrainingModuleError(`module '${module.id}' declares no categories`);
    }
    this.moduleIds.add(module.id);
    for (const template of module.templates) {
      this.templateIds.add(template.id);
      this.entries.push({
        spec: template,
        moduleId: module.id,
        descriptor: {
          id: template.id,
          moduleId: module.id,
          category: template.category,
          description: template.description,
          modes: template.modes,
          difficulty: template.difficulty,
          params: template.params.map((p) => p.name),
          variants: template.variants,
        },
      });
    }
  }

  /** Descriptors of all registered templates (registration order). */
  listTemplates(category?: DatasetCategory): readonly TemplateDescriptor[] {
    return this.entries
      .filter((e) => category === undefined || e.descriptor.category === category)
      .map((e) => e.descriptor);
  }

  /** Number of registered templates. */
  get size(): number {
    return this.entries.length;
  }

  /**
   * Expand every matching template into unique record drafts. Runs templates
   * in parallel batches of `batchSize`; output order follows registration
   * order, so the result is a pure function of (modules, seed, options).
   */
  async generate(options: GenerationOptions): Promise<GenerationOutput> {
    const seedText = String(options.seed);
    const categories = options.categories ? new Set(options.categories) : undefined;
    const modes = options.modes ? new Set(options.modes) : undefined;
    const selected = this.entries.filter((e) => {
      if (categories && !categories.has(e.descriptor.category)) return false;
      if (modes && !e.descriptor.modes.some((m) => m === 'both' || modes.has(m))) return false;
      return true;
    });
    const emit = (event: GenerationProgressEvent): void => options.onProgress?.(event);
    emit({ type: 'start', seed: seedText, templates: selected.length });

    const batchSize = Math.max(1, options.batchSize ?? 8);
    const results = new Array<{ entry: RegisteredEntry; result: ExpansionResult; variantSeed: number } | null>(selected.length).fill(null);

    for (let batchStart = 0; batchStart < selected.length; batchStart += batchSize) {
      options.signal?.throwIfAborted();
      emit({ type: 'batch-start', batchIndex: Math.floor(batchStart / batchSize), batchSize: Math.min(batchSize, selected.length - batchStart) });
      await Promise.all(
        selected.slice(batchStart, batchStart + batchSize).map(async (entry, offset) => {
          const variantSeed = templateVariantSeed(seedText, entry.descriptor.id);
          const result = expandTemplate(entry.spec, {
            seed: variantSeed,
            moduleId: entry.descriptor.moduleId,
            maxVariants: options.maxVariantsPerTemplate,
          });
          results[batchStart + offset] = { entry, result, variantSeed };
        }),
      );
    }

    const records: GeneratedRecord[] = [];
    const manifestEntries = [];
    for (const slot of results) {
      if (slot === null) throw new CancelledError('generation aborted before template expansion');
      const { entry, result, variantSeed } = slot;
      const templateRecordIds: string[] = [];
      for (const variant of result.variants) {
        const draft = variant.draft;
        if (modes && draft.mode !== 'both' && !modes.has(draft.mode)) continue;
        const recordId = computeRecordId(draft);
        templateRecordIds.push(recordId);
        records.push({ draft, recordId, contentHash: variant.contentHash, templateId: entry.descriptor.id });
      }
      manifestEntries.push(
        buildTemplateEntry(
          entry.descriptor,
          variantSeed,
          entry.spec.params.map(describeParam),
          result.attempts,
          result.duplicates,
          templateRecordIds,
        ),
      );
      emit({
        type: 'template-done',
        templateId: entry.descriptor.id,
        category: entry.descriptor.category,
        records: templateRecordIds.length,
        duplicates: result.duplicates,
      });
    }

    const duplicates = manifestEntries.reduce((a, t) => a + t.duplicates, 0);
    const manifest = buildGenerationManifest(seedText, manifestEntries);
    emit({ type: 'done', records: records.length, duplicates });
    return { records, manifest };
  }
}

/** Convert mode declarations to concrete applicable modes. */
export function expandModes(mode: DatasetMode): readonly DatasetMode[] {
  return mode === 'both' ? ['personal', 'enterprise'] : [mode];
}
