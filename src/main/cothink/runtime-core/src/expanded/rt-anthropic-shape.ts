/** Anthropic Wire Shape — adapter key "rt-anthropic-shape". */
export interface RtAnthropicShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtAnthropicShapeAdapter_SPEC: RtAnthropicShapeAdapterSpec = {
  key: 'rt-anthropic-shape',
  name: 'Anthropic Wire Shape',
  description: "The Anthropic messages wire contract.",
  detectHints: ["v1/messages", "x-api-key", "anthropic-version"],
  fields: [
    { name: 'model', kind: 'string', required: true, hint: "Model" },
    { name: 'max-tokens', kind: 'number', required: true, hint: "Max tokens" },
  ],
  guards: [],
  notes: ["system travels out-of-band"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtAnthropicShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtAnthropicShapeDetect(text: string): RtAnthropicShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtAnthropicShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtAnthropicShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtAnthropicShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtAnthropicShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtAnthropicShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtAnthropicShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtAnthropicShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtAnthropicShapeAdapter_SPEC.fields) {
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
export function rtAnthropicShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtAnthropicShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtAnthropicShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtAnthropicShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtAnthropicShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtAnthropicShapeMeta = { key: 'rt-anthropic-shape', family: 'runtime-wire-shapes', module: 'Anthropic Wire Shape (Runtime)', version: 6 };
