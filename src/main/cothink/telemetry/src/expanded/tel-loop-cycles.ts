/**
 * Loop Cycles Collector (Telemetry)
 *
 * Collects agent-loop cycle stats.
 *
 */

/** Loop Cycles Collector — adapter key "tel-loop-cycles". */
export interface TelLoopCyclesAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const TelLoopCyclesAdapter_SPEC: TelLoopCyclesAdapterSpec = {
  key: 'tel-loop-cycles',
  name: 'Loop Cycles Collector',
  description: "Collects agent-loop cycle stats.",
  detectHints: ["cycle", "steps", "spoons"],
  fields: [
    { name: 'cycles', kind: 'number', required: false, hint: "Count" },
    { name: 'spoons', kind: 'number', required: false, hint: "Spent" },
  ],
  guards: [],
  notes: ["ring-buffered"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface TelLoopCyclesAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function telLoopCyclesDetect(text: string): TelLoopCyclesAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = TelLoopCyclesAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = TelLoopCyclesAdapter_SPEC.detectHints.length > 0 ? hintHits.length / TelLoopCyclesAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(TelLoopCyclesAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface TelLoopCyclesAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function telLoopCyclesExtract(table: Readonly<Record<string, string | number | boolean>>): TelLoopCyclesAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of TelLoopCyclesAdapter_SPEC.fields) {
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
export function telLoopCyclesGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return TelLoopCyclesAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function telLoopCyclesInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = telLoopCyclesExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (TelLoopCyclesAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const telLoopCyclesMeta = { key: 'tel-loop-cycles', family: 'telemetry-collectors-x', module: 'Loop Cycles Collector (Telemetry)', version: 6 };
