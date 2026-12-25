/** Snapshot Shape — adapter key "rt-snapshot-shape". */
export interface RtSnapshotShapeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtSnapshotShapeAdapter_SPEC: RtSnapshotShapeAdapterSpec = {
  key: 'rt-snapshot-shape',
  name: 'Snapshot Shape',
  description: "The engine snapshot envelope contract.",
  detectHints: ["cothink-engine-snapshot", "checksum"],
  fields: [
    { name: 'version', kind: 'string', required: true, hint: "Engine version" },
    { name: 'checksum', kind: 'string', required: true, hint: "FNV-1a" },
  ],
  guards: [],
  notes: ["checksum verified on restore"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtSnapshotShapeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtSnapshotShapeDetect(text: string): RtSnapshotShapeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtSnapshotShapeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtSnapshotShapeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtSnapshotShapeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtSnapshotShapeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtSnapshotShapeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtSnapshotShapeExtract(table: Readonly<Record<string, string | number | boolean>>): RtSnapshotShapeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtSnapshotShapeAdapter_SPEC.fields) {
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
export function rtSnapshotShapeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtSnapshotShapeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtSnapshotShapeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtSnapshotShapeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtSnapshotShapeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtSnapshotShapeMeta = { key: 'rt-snapshot-shape', family: 'runtime-wire-shapes', module: 'Snapshot Shape (Runtime)', version: 6 };
