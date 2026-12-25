/**
 * Pursuit Velocity Collector (Telemetry)
 *
 * Campaign velocity across the portfolio.
 *
 */

/** Pursuit Velocity Collector — adapter key "tel-pursuit-velocity". */
export interface TelPursuitVelocityAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelPursuitVelocityAdapter_SPEC: TelPursuitVelocityAdapterSpec = {
  key: 'tel-pursuit-velocity',
  name: 'Pursuit Velocity Collector',
  description: "Campaign velocity across the portfolio.",
  detectHints: ["pursuit", "velocity"],
  fields: [
    { name: 'campaigns', kind: 'number', required: true, hint: "Active" },
    { name: 'steps-landed', kind: 'number', required: false, hint: "Landed" },
  ],
  guards: [],
  notes: ["portfolio-level signal"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelPursuitVelocityAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telPursuitVelocityDetect(text: string): TelPursuitVelocityAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelPursuitVelocityAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelPursuitVelocityAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelPursuitVelocityAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelPursuitVelocityAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelPursuitVelocityAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telPursuitVelocityExtract(table: Readonly<Record<string, string | number | boolean>>): TelPursuitVelocityAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelPursuitVelocityAdapter_SPEC.fields) {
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
export function telPursuitVelocityGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelPursuitVelocityAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telPursuitVelocityInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telPursuitVelocityExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelPursuitVelocityAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telPursuitVelocityMeta = { key: 'tel-pursuit-velocity', family: 'telemetry-collectors-x', module: 'Pursuit Velocity Collector (Telemetry)', version: 6 };
