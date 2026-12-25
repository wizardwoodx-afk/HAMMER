/**
 * User Corrections Collector (Telemetry)
 *
 * Correction counts by subsystem.
 *
 */

/** User Corrections Collector — adapter key "tel-user-corrections". */
export interface TelUserCorrectionsAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelUserCorrectionsAdapter_SPEC: TelUserCorrectionsAdapterSpec = {
  key: 'tel-user-corrections',
  name: 'User Corrections Collector',
  description: "Correction counts by subsystem.",
  detectHints: ["correction", "user"],
  fields: [
    { name: 'count', kind: 'number', required: true, hint: "Corrections" },
    { name: 'topic', kind: 'string', required: false, hint: "Topic" },
  ],
  guards: [],
  notes: ["feeds evolve evaluators"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelUserCorrectionsAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telUserCorrectionsDetect(text: string): TelUserCorrectionsAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelUserCorrectionsAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelUserCorrectionsAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelUserCorrectionsAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelUserCorrectionsAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelUserCorrectionsAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telUserCorrectionsExtract(table: Readonly<Record<string, string | number | boolean>>): TelUserCorrectionsAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelUserCorrectionsAdapter_SPEC.fields) {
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
export function telUserCorrectionsGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelUserCorrectionsAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telUserCorrectionsInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telUserCorrectionsExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelUserCorrectionsAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telUserCorrectionsMeta = { key: 'tel-user-corrections', family: 'telemetry-collectors-x', module: 'User Corrections Collector (Telemetry)', version: 6 };
