/** Bus Event Shape — adapter key "rt-event-shape". */
export interface RtEventShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtEventShapeAdapter_SPEC: RtEventShapeAdapterSpec = {
  key: 'rt-event-shape',
  name: 'Bus Event Shape',
  description: "The event bus publish contract.",
  detectHints: ["publish", "topic", "source"],
  fields: [
    { name: 'topic', kind: 'string', required: true, hint: "Topic" },
    { name: 'source', kind: 'string', required: true, hint: "Source system" },
  ],
  guards: [],
  notes: ["recorder taps all events"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtEventShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtEventShapeDetect(text: string): RtEventShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtEventShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtEventShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtEventShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtEventShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtEventShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtEventShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtEventShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtEventShapeAdapter_SPEC.fields) {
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
export function rtEventShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtEventShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtEventShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtEventShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtEventShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtEventShapeMeta = { key: 'rt-event-shape', family: 'runtime-wire-shapes', module: 'Bus Event Shape (Runtime)', version: 6 };
