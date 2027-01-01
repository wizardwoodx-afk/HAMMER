/** Heartbeat Shape — adapter key "rt-heartbeat-shape". */
export interface RtHeartbeatShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtHeartbeatShapeAdapter_SPEC: RtHeartbeatShapeAdapterSpec = {
  key: 'rt-heartbeat-shape',
  name: 'Heartbeat Shape',
  description: "The tick report contract.",
  detectHints: ["heartbeat", "tick", "consumer"],
  fields: [
    { name: 'tick', kind: 'number', required: true, hint: "Tick number" },
    { name: 'quiet', kind: 'flag', required: false, hint: "Quiet hours" },
  ],
  guards: [],
  notes: ["jittered cadence"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtHeartbeatShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtHeartbeatShapeDetect(text: string): RtHeartbeatShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtHeartbeatShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtHeartbeatShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtHeartbeatShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtHeartbeatShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtHeartbeatShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtHeartbeatShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtHeartbeatShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtHeartbeatShapeAdapter_SPEC.fields) {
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
export function rtHeartbeatShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtHeartbeatShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtHeartbeatShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtHeartbeatShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtHeartbeatShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtHeartbeatShapeMeta = { key: 'rt-heartbeat-shape', family: 'runtime-wire-shapes', module: 'Heartbeat Shape (Runtime)', version: 6 };
