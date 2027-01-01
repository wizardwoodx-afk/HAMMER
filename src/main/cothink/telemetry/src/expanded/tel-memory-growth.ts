/**
 * Memory Growth Collector (Telemetry)
 *
 * Memory size and recall counts.
 *
 */

/** Memory Growth Collector — adapter key "tel-memory-growth". */
export interface TelMemoryGrowthAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelMemoryGrowthAdapter_SPEC: TelMemoryGrowthAdapterSpec = {
  key: 'tel-memory-growth',
  name: 'Memory Growth Collector',
  description: "Memory size and recall counts.",
  detectHints: ["memory", "recalls"],
  fields: [
    { name: 'total', kind: 'number', required: true, hint: "Size" },
    { name: 'recalls', kind: 'number', required: false, hint: "Recall count" },
  ],
  guards: [],
  notes: ["growth without recall is hoarding"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelMemoryGrowthAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telMemoryGrowthDetect(text: string): TelMemoryGrowthAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelMemoryGrowthAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelMemoryGrowthAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelMemoryGrowthAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelMemoryGrowthAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelMemoryGrowthAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telMemoryGrowthExtract(table: Readonly<Record<string, string | number | boolean>>): TelMemoryGrowthAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelMemoryGrowthAdapter_SPEC.fields) {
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
export function telMemoryGrowthGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelMemoryGrowthAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telMemoryGrowthInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telMemoryGrowthExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelMemoryGrowthAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telMemoryGrowthMeta = { key: 'tel-memory-growth', family: 'telemetry-collectors-x', module: 'Memory Growth Collector (Telemetry)', version: 6 };
