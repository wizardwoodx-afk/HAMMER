/** Local Wire Shape — adapter key "rt-local-shape". */
export interface RtLocalShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtLocalShapeAdapter_SPEC: RtLocalShapeAdapterSpec = {
  key: 'rt-local-shape',
  name: 'Local Wire Shape',
  description: "The local planner request contract.",
  detectHints: ["local-planner", "strategies"],
  fields: [
    { name: 'text', kind: 'string', required: true, hint: "Prompt" },
    { name: 'context', kind: 'string', required: false, hint: "Context lines" },
  ],
  guards: [],
  notes: ["never leaves the machine"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtLocalShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtLocalShapeDetect(text: string): RtLocalShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtLocalShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtLocalShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtLocalShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtLocalShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtLocalShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtLocalShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtLocalShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtLocalShapeAdapter_SPEC.fields) {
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
export function rtLocalShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtLocalShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtLocalShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtLocalShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtLocalShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtLocalShapeMeta = { key: 'rt-local-shape', family: 'runtime-wire-shapes', module: 'Local Wire Shape (Runtime)', version: 6 };
