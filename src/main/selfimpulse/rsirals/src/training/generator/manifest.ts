/**
 * Generation manifest: per-template provenance (template id, seed, params,
 * record counts, content hashes) plus run totals. Fully deterministic — no
 * wall-clock fields — so regenerating with the same seed reproduces a
 * byte-identical manifest. Consumed by the export manifest and the resume
 * path (verify a previous run's content hashes before extending it).
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256 } from '../../core/utils/crypto.js';
import { stableStringify } from '../json.js';
import type { DatasetCategory } from '../schema.js';
import type { TemplateDescriptor } from './template.js';

export interface TemplateGenerationEntry {
  readonly templateId: string;
  readonly moduleId: string;
  readonly category: DatasetCategory;
  /** Run-derived template variant stream seed. */
  readonly variantSeed: number;
  /** Parameter descriptors (kind + name + domain) for auditability. */
  readonly params: readonly string[];
  /** Render attempts before dedupe. */
  readonly variantsAttempted: number;
  /** Renders dropped as content duplicates. */
  readonly duplicates: number;
  /** Records contributed to the dataset by this template. */
  readonly records: number;
  /** sha256 over the sorted record ids this template produced. */
  readonly contentHash: string;
}

export interface GenerationManifest {
  /** The run seed (string form, as provided to the pipeline). */
  readonly seed: string;
  readonly templates: readonly TemplateGenerationEntry[];
  readonly totals: {
    readonly templates: number;
    readonly records: number;
    readonly duplicates: number;
  };
  /** sha256 over the canonical manifest body (integrity anchor). */
  readonly manifestHash: string;
}

/** Build one template's entry (record ids in generation order). */
export function buildTemplateEntry(
  descriptor: TemplateDescriptor,
  variantSeed: number,
  params: readonly string[],
  variantsAttempted: number,
  duplicates: number,
  recordIds: readonly string[],
): TemplateGenerationEntry {
  const ids = [...recordIds].sort();
  return {
    templateId: descriptor.id,
    moduleId: descriptor.moduleId,
    category: descriptor.category,
    variantSeed,
    params: [...params],
    variantsAttempted,
    duplicates,
    records: recordIds.length,
    contentHash: sha256(canonicalize(ids)),
  };
}

/** Assemble the run manifest; `manifestHash` anchors the content. */
export function buildGenerationManifest(
  seed: string,
  templates: readonly TemplateGenerationEntry[],
): GenerationManifest {
  const totals = {
    templates: templates.length,
    records: templates.reduce((a, t) => a + t.records, 0),
    duplicates: templates.reduce((a, t) => a + t.duplicates, 0),
  };
  const body = canonicalize({ seed, templates, totals });
  return { seed, templates, totals, manifestHash: sha256(body) };
}

/** Serialize deterministically (sorted keys, pretty). */
export function serializeGenerationManifest(manifest: GenerationManifest): string {
  return stableStringify(manifest);
}
