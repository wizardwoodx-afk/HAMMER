/**
 * Assay Outcomes Collector (Telemetry)
 *
 * Experiment keep/rollback rates.
 *
 */

/** Assay Outcomes Collector — adapter key "tel-assay-outcomes". */
export interface TelAssayOutcomesAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelAssayOutcomesAdapter_SPEC: TelAssayOutcomesAdapterSpec = {
  key: 'tel-assay-outcomes',
  name: 'Assay Outcomes Collector',
  description: "Experiment keep/rollback rates.",
  detectHints: ["assay", "decisions"],
  fields: [
    { name: 'kept', kind: 'number', required: false, hint: "Kept" },
    { name: 'rolled', kind: 'number', required: false, hint: "Rolled back" },
  ],
  guards: [],
  notes: ["reversal rate feeds trust levels"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelAssayOutcomesAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telAssayOutcomesDetect(text: string): TelAssayOutcomesAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelAssayOutcomesAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelAssayOutcomesAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelAssayOutcomesAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelAssayOutcomesAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelAssayOutcomesAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telAssayOutcomesExtract(table: Readonly<Record<string, string | number | boolean>>): TelAssayOutcomesAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelAssayOutcomesAdapter_SPEC.fields) {
    const raw = table[field.name];
    if (raw === undefined || raw === null || raw === '') {
      if (field.required) missing.push(field.name);
      continue;
    }
    if (field.kind === 'number') {
      const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (Number.isFinite(parsed)) values[field.name] = parsed;
      else if (field.required) missing.push(field.name);
    } else if (field.kind === 'flag') {
      values[field.name] = raw === true || raw === 'true' || raw === 1;
    } else {
      values[field.name] = String(raw).trim();
    }
  }
  return { values, missing, valid: missing.length === 0 };
}

/** Guard check: run every guard rule against the text. */
export function telAssayOutcomesGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelAssayOutcomesAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telAssayOutcomesInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telAssayOutcomesExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelAssayOutcomesAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telAssayOutcomesMeta = { key: 'tel-assay-outcomes', family: 'telemetry-collectors-x', module: 'Assay Outcomes Collector (Telemetry)', version: 6 };
