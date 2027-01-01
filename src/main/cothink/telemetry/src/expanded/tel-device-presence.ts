/**
 * Device Presence Collector (Telemetry)
 *
 * Machine check-ins and staleness.
 *
 */

/** Device Presence Collector — adapter key "tel-device-presence". */
export interface TelDevicePresenceAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelDevicePresenceAdapter_SPEC: TelDevicePresenceAdapterSpec = {
  key: 'tel-device-presence',
  name: 'Device Presence Collector',
  description: "Machine check-ins and staleness.",
  detectHints: ["device", "check-in"],
  fields: [
    { name: 'machines', kind: 'number', required: true, hint: "Known" },
    { name: 'stale', kind: 'number', required: false, hint: "Stale" },
  ],
  guards: [],
  notes: ["feeds health grades"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelDevicePresenceAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telDevicePresenceDetect(text: string): TelDevicePresenceAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelDevicePresenceAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelDevicePresenceAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelDevicePresenceAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelDevicePresenceAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelDevicePresenceAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telDevicePresenceExtract(table: Readonly<Record<string, string | number | boolean>>): TelDevicePresenceAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelDevicePresenceAdapter_SPEC.fields) {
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
export function telDevicePresenceGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelDevicePresenceAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telDevicePresenceInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telDevicePresenceExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelDevicePresenceAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telDevicePresenceMeta = { key: 'tel-device-presence', family: 'telemetry-collectors-x', module: 'Device Presence Collector (Telemetry)', version: 6 };
