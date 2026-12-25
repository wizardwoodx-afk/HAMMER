/**
 * Heartbeat Health Collector (Telemetry)
 *
 * Tick intervals and consumer failures.
 *
 */

/** Heartbeat Health Collector — adapter key "tel-heartbeat-health". */
export interface TelHeartbeatHealthAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelHeartbeatHealthAdapter_SPEC: TelHeartbeatHealthAdapterSpec = {
  key: 'tel-heartbeat-health',
  name: 'Heartbeat Health Collector',
  description: "Tick intervals and consumer failures.",
  detectHints: ["heartbeat", "tick"],
  fields: [
    { name: 'ticks', kind: 'number', required: true, hint: "Ticks" },
    { name: 'failures', kind: 'number', required: false, hint: "Consumer fails" },
  ],
  guards: [],
  notes: ["cadence drift is diagnostic"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelHeartbeatHealthAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telHeartbeatHealthDetect(text: string): TelHeartbeatHealthAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelHeartbeatHealthAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelHeartbeatHealthAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelHeartbeatHealthAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelHeartbeatHealthAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelHeartbeatHealthAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telHeartbeatHealthExtract(table: Readonly<Record<string, string | number | boolean>>): TelHeartbeatHealthAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelHeartbeatHealthAdapter_SPEC.fields) {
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
export function telHeartbeatHealthGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelHeartbeatHealthAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telHeartbeatHealthInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telHeartbeatHealthExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelHeartbeatHealthAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telHeartbeatHealthMeta = { key: 'tel-heartbeat-health', family: 'telemetry-collectors-x', module: 'Heartbeat Health Collector (Telemetry)', version: 6 };
