/**
 * Tool Success Collector (Telemetry)
 *
 * Tool run success rates.
 *
 */

/** Tool Success Collector — adapter key "tel-tool-success". */
export interface TelToolSuccessAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelToolSuccessAdapter_SPEC: TelToolSuccessAdapterSpec = {
  key: 'tel-tool-success',
  name: 'Tool Success Collector',
  description: "Tool run success rates.",
  detectHints: ["tool", "ok", "failed"],
  fields: [
    { name: 'runs', kind: 'number', required: true, hint: "Runs" },
    { name: 'rate', kind: 'number', required: false, hint: "Success rate" },
  ],
  guards: [],
  notes: ["per-tool buckets"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelToolSuccessAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telToolSuccessDetect(text: string): TelToolSuccessAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelToolSuccessAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelToolSuccessAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelToolSuccessAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelToolSuccessAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelToolSuccessAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telToolSuccessExtract(table: Readonly<Record<string, string | number | boolean>>): TelToolSuccessAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelToolSuccessAdapter_SPEC.fields) {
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
export function telToolSuccessGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelToolSuccessAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telToolSuccessInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telToolSuccessExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelToolSuccessAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telToolSuccessMeta = { key: 'tel-tool-success', family: 'telemetry-collectors-x', module: 'Tool Success Collector (Telemetry)', version: 6 };
