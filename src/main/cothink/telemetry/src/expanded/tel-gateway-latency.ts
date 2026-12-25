/**
 * Gateway Latency Collector (Telemetry)
 *
 * Latency histograms per provider.
 *
 */

/** Gateway Latency Collector — adapter key "tel-gateway-latency". */
export interface TelGatewayLatencyAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelGatewayLatencyAdapter_SPEC: TelGatewayLatencyAdapterSpec = {
  key: 'tel-gateway-latency',
  name: 'Gateway Latency Collector',
  description: "Latency histograms per provider.",
  detectHints: ["latency", "provider"],
  fields: [
    { name: 'p50', kind: 'number', required: false, hint: "P50" },
    { name: 'p95', kind: 'number', required: false, hint: "P95" },
  ],
  guards: [],
  notes: ["feeds router ranking"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelGatewayLatencyAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telGatewayLatencyDetect(text: string): TelGatewayLatencyAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelGatewayLatencyAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelGatewayLatencyAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelGatewayLatencyAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelGatewayLatencyAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelGatewayLatencyAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telGatewayLatencyExtract(table: Readonly<Record<string, string | number | boolean>>): TelGatewayLatencyAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelGatewayLatencyAdapter_SPEC.fields) {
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
export function telGatewayLatencyGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelGatewayLatencyAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telGatewayLatencyInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telGatewayLatencyExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelGatewayLatencyAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telGatewayLatencyMeta = { key: 'tel-gateway-latency', family: 'telemetry-collectors-x', module: 'Gateway Latency Collector (Telemetry)', version: 6 };
