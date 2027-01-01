/** KV Journal Shape — adapter key "rt-kv-journal". */
export interface RtKvJournalAdapterSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly detectHints: readonly string[];
  readonly fields: readonly { readonly name: string; readonly kind: 'string' | 'number' | 'flag'; readonly required: boolean; readonly hint: string }[];
  readonly guards: readonly string[];
  readonly notes: readonly string[];
}

export const RtKvJournalAdapter_SPEC: RtKvJournalAdapterSpec = {
  key: 'rt-kv-journal',
  name: 'KV Journal Shape',
  description: "The key/value journal line contract.",
  detectHints: ["journal", "namespace", "seq"],
  fields: [
    { name: 'op', kind: 'string', required: true, hint: "put|del" },
    { name: 'key', kind: 'string', required: true, hint: "Key" },
  ],
  guards: [],
  notes: ["append-only, replay-safe"],
};

/** Detection over raw text: hint hits + fence sanity. */
export interface RtKvJournalAdapterDetection {
  readonly detected: boolean;
  readonly hintHits: readonly string[];
  readonly score: number;
}

export function rtKvJournalDetect(text: string): RtKvJournalAdapterDetection {
  const lower = text.toLowerCase();
  const hintHits = RtKvJournalAdapter_SPEC.detectHints.filter((hint) => lower.includes(hint.toLowerCase()));
  const score = RtKvJournalAdapter_SPEC.detectHints.length > 0 ? hintHits.length / RtKvJournalAdapter_SPEC.detectHints.length : 0;
  const fenceBalanced = (text.split('```').length - 1) % 2 === 0;
  const detected = hintHits.length >= Math.max(1, Math.ceil(RtKvJournalAdapter_SPEC.detectHints.length / 3)) && fenceBalanced;
  return { detected, hintHits, score: Math.round(score * 1000) / 1000 };
}

/** Typed extraction of the adapter's fields from a line table. */
export interface RtKvJournalAdapterExtraction {
  readonly values: Readonly<Record<string, string | number | boolean>>;
  readonly missing: readonly string[];
  readonly valid: boolean;
}

export function rtKvJournalExtract(table: Readonly<Record<string, string | number | boolean>>): RtKvJournalAdapterExtraction {
  const values: Record<string, string | number | boolean> = {};
  const missing: string[] = [];
  for (const field of RtKvJournalAdapter_SPEC.fields) {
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
export function rtKvJournalGuards(text: string): readonly { readonly guard: string; readonly hit: boolean }[] {
  const lower = text.toLowerCase();
  return RtKvJournalAdapter_SPEC.guards.map((guard) => ({ guard, hit: lower.includes(guard.toLowerCase()) }));
}

/** Adapter invariants: every required field parseable in a happy path. */
export function rtKvJournalInvariants(sample: Readonly<Record<string, string | number | boolean>>): readonly string[] {
  const issues: string[] = [];
  const extraction = rtKvJournalExtract(sample);
  if (!extraction.valid) issues.push(`happy-path sample missing: ${extraction.missing.join(', ')}`);
  if (RtKvJournalAdapter_SPEC.detectHints.length === 0) issues.push('no detection hints configured');
  return issues;
}

export const rtKvJournalMeta = { key: 'rt-kv-journal', family: 'runtime-wire-shapes', module: 'KV Journal Shape (Runtime)', version: 6 };
