/** OpenAI Wire Shape — adapter key "rt-openai-shape". */
export interface RtOpenaiShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtOpenaiShapeAdapter_SPEC: RtOpenaiShapeAdapterSpec = {
  key: 'rt-openai-shape',
  name: 'OpenAI Wire Shape',
  description: "The OpenAI chat-completions wire contract.",
  detectHints: ["chat/completions", "messages", "max_tokens"],
  fields: [
    { name: 'model', kind: 'string', required: true, hint: "Model" },
    { name: 'stream', kind: 'flag', required: false, hint: "Streaming" },
  ],
  guards: [],
  notes: ["non-streaming only in engine"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtOpenaiShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtOpenaiShapeDetect(text: string): RtOpenaiShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtOpenaiShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtOpenaiShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtOpenaiShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtOpenaiShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtOpenaiShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtOpenaiShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtOpenaiShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtOpenaiShapeAdapter_SPEC.fields) {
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
export function rtOpenaiShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtOpenaiShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtOpenaiShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtOpenaiShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtOpenaiShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtOpenaiShapeMeta = { key: 'rt-openai-shape', family: 'runtime-wire-shapes', module: 'OpenAI Wire Shape (Runtime)', version: 6 };
