/**
 * Capture Volume Collector (Telemetry)
 *
 * Capture events per surface per day.
 *
 */

/** Capture Volume Collector — adapter key "tel-capture-volume". */
export interface TelCaptureVolumeAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelCaptureVolumeAdapter_SPEC: TelCaptureVolumeAdapterSpec = {
  key: 'tel-capture-volume',
  name: 'Capture Volume Collector',
  description: "Capture events per surface per day.",
  detectHints: ["capture", "surface"],
  fields: [
    { name: 'events', kind: 'number', required: true, hint: "Events" },
    { name: 'days', kind: 'number', required: false, hint: "Day count" },
  ],
  guards: [],
  notes: ["day-key bucketed"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelCaptureVolumeAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telCaptureVolumeDetect(text: string): TelCaptureVolumeAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelCaptureVolumeAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelCaptureVolumeAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelCaptureVolumeAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelCaptureVolumeAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelCaptureVolumeAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telCaptureVolumeExtract(table: Readonly<Record<string, string | number | boolean>>): TelCaptureVolumeAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelCaptureVolumeAdapter_SPEC.fields) {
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
export function telCaptureVolumeGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelCaptureVolumeAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telCaptureVolumeInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telCaptureVolumeExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelCaptureVolumeAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telCaptureVolumeMeta = { key: 'tel-capture-volume', family: 'telemetry-collectors-x', module: 'Capture Volume Collector (Telemetry)', version: 6 };
