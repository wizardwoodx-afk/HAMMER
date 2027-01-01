/** Tool Call Shape — adapter key "rt-toolcall-shape". */
export interface RtToolcallShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtToolcallShapeAdapter_SPEC: RtToolcallShapeAdapterSpec = {
  key: 'rt-toolcall-shape',
  name: 'Tool Call Shape',
  description: "The tool invocation contract.",
  detectHints: ["tool", "args", "dry-run"],
  fields: [
    { name: 'name', kind: 'string', required: true, hint: "Tool name" },
    { name: 'args', kind: 'string', required: false, hint: "Args JSON" },
  ],
  guards: [],
  notes: ["gated by the runner"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtToolcallShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtToolcallShapeDetect(text: string): RtToolcallShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtToolcallShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtToolcallShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtToolcallShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtToolcallShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtToolcallShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtToolcallShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtToolcallShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtToolcallShapeAdapter_SPEC.fields) {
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
export function rtToolcallShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtToolcallShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtToolcallShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtToolcallShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtToolcallShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtToolcallShapeMeta = { key: 'rt-toolcall-shape', family: 'runtime-wire-shapes', module: 'Tool Call Shape (Runtime)', version: 6 };
