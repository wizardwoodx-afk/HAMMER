/**
 * Voice command grammar.
 *
 * Turns a transcript into an explainable intent match: token templates with
 * typed slots, bounded fuzzy token matching, slot validators, and exact
 * confirmation vocabulary. Registration validates and caps the registry;
 * matching is deterministic and returns named score components so a miss can
 * be diagnosed from the result alone.
 */
import { ValidationError } from '../shared/errors';
import type { GrammarConfig } from './config';
import {
  SLOT_KIND_VALUES,
  type CommandIntent,
  type CommandIntentDraft,
  type CommandMatch,
  type CommandSlotSpec,
  type ConfirmationDecision,
  type GrammarMatchResult,
  type MatchExplanation,
  type SlotValue
} from './types';
import { parseSpokenNumber } from './asr/itn';

/** Stable error codes for grammar validation failures. */
export const GRAMMAR_ERROR_CODES = Object.freeze({
  capReached: 'voice.grammar.cap_reached',
  duplicateName: 'voice.grammar.duplicate_name',
  unknownName: 'voice.grammar.unknown_name',
  emptyPattern: 'voice.grammar.empty_pattern',
  unknownSlot: 'voice.grammar.unknown_slot',
  uncoveredSlot: 'voice.grammar.uncovered_slot',
  badSlotSpec: 'voice.grammar.bad_slot_spec',
  badValidator: 'voice.grammar.bad_validator'
} as const);

/** Lowercase and split text into tokens; apostrophes and slot markers stay. */
export function tokenize(text: string): readonly string[] {
  const lowered = text.toLowerCase().trim();
  if (lowered.length === 0) return [];
  return lowered
    .split(/[^a-z0-9*']+/)
    .filter((t) => t.length > 0)
    .map((t) => (t.startsWith("'") ? t.slice(1) : t))
    .map((t) => (t.endsWith("'") ? t.slice(0, -1) : t))
    .filter((t) => t.length > 0);
}

/** Levenshtein distance with an early exit once the cap is provably exceeded. */
export function editDistanceWithin(a: string, b: string, cap: number): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > cap) return cap + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;
  let prev = new Uint16Array(lb + 1);
  let curr = new Uint16Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const substitution = prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1);
      const best = Math.min(substitution, prev[j] + 1, curr[j - 1] + 1);
      curr[j] = best;
      if (best < rowMin) rowMin = best;
    }
    if (rowMin > cap) return cap + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[lb];
}

/** One compiled pattern token. */
type PatternToken =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'slot'; readonly name: string }
  | { readonly kind: 'hole' };

/** Compile a raw template token into a literal, slot, or hole. */
function compileToken(raw: string): PatternToken {
  if (raw === '*') return { kind: 'hole' };
  if (raw.startsWith('*') && raw.length > 1) return { kind: 'slot', name: raw.slice(1) };
  return { kind: 'literal', text: raw.toLowerCase() };
}

/** Whether a raw template token captures a slot. */
export function isSlotToken(raw: string): boolean {
  return raw === '*' || (raw.startsWith('*') && raw.length > 1);
}

/** Compiled kind of a raw template token. */
export function patternTokenKind(raw: string): 'literal' | 'slot' | 'hole' {
  return compileToken(raw).kind;
}

/**
 * Validate a draft before it enters the registry. Returns the first problem
 * as a ValidationError, or null when the draft is sound.
 */
export function validateIntentDraft(draft: CommandIntentDraft): ValidationError | null {
  if (typeof draft.name !== 'string' || draft.name.trim().length === 0) {
    return new ValidationError(GRAMMAR_ERROR_CODES.unknownName, 'intent name is required');
  }
  if (!/^[a-z0-9]+(?:\.[a-z0-9_-]+)+$/.test(draft.name)) {
    return new ValidationError(GRAMMAR_ERROR_CODES.badSlotSpec, `intent name '${draft.name}' must be dotted-lowercase`);
  }
  if (draft.description.trim().length === 0) {
    return new ValidationError(GRAMMAR_ERROR_CODES.emptyPattern, 'intent description is required');
  }
  const patterns = draft.patterns.filter((p): p is string => p !== null);
  if (patterns.length === 0) {
    return new ValidationError(GRAMMAR_ERROR_CODES.emptyPattern, 'intent needs at least one non-null pattern');
  }
  const specs = draft.slots ?? [];
  const specNames = new Set(specs.map((s) => s.name));
  for (const spec of specs) {
    if (!SLOT_KIND_VALUES.includes(spec.kind)) {
      return new ValidationError(GRAMMAR_ERROR_CODES.badSlotSpec, `slot '${spec.name}' has unknown kind '${String(spec.kind)}'`);
    }
    if (spec.kind === 'enum' && spec.enumValues.length === 0) {
      return new ValidationError(GRAMMAR_ERROR_CODES.badSlotSpec, `enum slot '${spec.name}' needs at least one member`);
    }
    if (spec.pattern !== null) {
      try {
        new RegExp(spec.pattern);
      } catch {
        return new ValidationError(GRAMMAR_ERROR_CODES.badValidator, `slot '${spec.name}' pattern does not compile`);
      }
    }
  }
  for (const pattern of patterns) {
    const tokens = tokenize(pattern);
    if (tokens.length === 0) {
      return new ValidationError(GRAMMAR_ERROR_CODES.emptyPattern, `pattern '${pattern}' tokenizes to nothing`);
    }
    for (const token of tokens) {
      if (token === '*') continue;
      if (token.startsWith('*') && token.length > 1 && !specNames.has(token.slice(1))) {
        return new ValidationError(GRAMMAR_ERROR_CODES.unknownSlot, `pattern captures '*${token.slice(1)}' with no slot spec`);
      }
    }
    for (const spec of specs) {
      if (!spec.required) continue;
      const referenced = patterns.some((p) =>
        tokenize(p).some((t) => t === '*' || (t.startsWith('*') && t.slice(1) === spec.name))
      );
      if (!referenced) {
        return new ValidationError(GRAMMAR_ERROR_CODES.uncoveredSlot, `required slot '${spec.name}' is not captured`);
      }
    }
  }
  return null;
}

/** Word numbers used in slot spans when ITN has not run. */
const SLOT_WORD_NUMBERS: Readonly<Record<string, number>> = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100
});

/** Duration unit words to millis. */
const SLOT_DURATION_UNITS: Readonly<Record<string, number>> = Object.freeze({
  s: 1_000, sec: 1_000, secs: 1_000, second: 1_000, seconds: 1_000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000
});

/** Parse one token as a number, digits first then the word table. */
function parseNumberToken(token: string): number | null {
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
  const word = SLOT_WORD_NUMBERS[token];
  return word === undefined ? null : word;
}

/** Build a validated SlotValue from a captured token span. */
function buildSlotValue(spec: CommandSlotSpec, tokens: readonly string[]): SlotValue | null {
  const text = tokens.join(' ');
  if (text.length === 0) return null;
  if (spec.pattern !== null && !new RegExp(`^(?:${spec.pattern})$`, 'i').test(text)) return null;
  switch (spec.kind) {
    case 'number': {
      let current = 0;
      for (const token of tokens) {
        const value = parseNumberToken(token);
        if (value === null) return null;
        if (token === 'hundred') current = (current === 0 ? 1 : current) * 100;
        else if (value >= 100) current = (current === 0 ? 1 : current) * value;
        else current += value;
        if (current > 1_000_000) return null;
      }
      if (!Number.isFinite(current)) return null;
      return { kind: 'number', text, number: current, enumValue: null };
    }
    case 'duration': {
      let totalMs = 0;
      let pendingNumber: number | null = null;
      let matched = false;
      for (const token of tokens) {
        const unitMs = SLOT_DURATION_UNITS[token];
        if (unitMs !== undefined) {
          if (pendingNumber === null) return null;
          totalMs += pendingNumber * unitMs;
          pendingNumber = null;
          matched = true;
          continue;
        }
        const value = parseNumberToken(token);
        if (value === null || pendingNumber !== null) return null;
        pendingNumber = value;
      }
      if (!matched || pendingNumber !== null || totalMs <= 0) return null;
      return { kind: 'duration', text, number: totalMs, enumValue: null };
    }
    case 'enum': {
      const lowered = text.toLowerCase();
      const member = spec.enumValues.find((v) => v.toLowerCase() === lowered);
      if (member === undefined) return null;
      return { kind: 'enum', text: member, number: null, enumValue: member };
    }
    case 'text':
    default:
      return { kind: 'text', text, number: null, enumValue: null };
  }
}

/** One internal alignment attempt. */
interface Alignment {
  readonly consumed: readonly number[];
  readonly slots: Readonly<Record<string, SlotValue>>;
  readonly literalDistances: readonly number[];
  readonly fuzzy: boolean;
  readonly notes: readonly string[];
}

/** Recursive aligner with minimal-span slot capture and hole backtracking. */
function alignFrom(
  pattern: readonly PatternToken[],
  utterance: readonly string[],
  specs: Readonly<Record<string, CommandSlotSpec>>,
  fuzzyDistance: number,
  position: number,
  offset: number,
  slots: Readonly<Record<string, SlotValue>>,
  consumed: readonly number[],
  distances: readonly number[],
  notes: readonly string[]
): Alignment | null {
  if (position >= pattern.length) {
    return { consumed, slots, literalDistances: distances, fuzzy: distances.some((d) => d > 0), notes };
  }
  const token = pattern[position];

  if (token.kind === 'hole') {
    const skip = alignFrom(pattern, utterance, specs, fuzzyDistance, position + 1, offset, slots, consumed, distances, notes);
    if (skip !== null) return skip;
    if (offset < utterance.length) {
      return alignFrom(
        pattern, utterance, specs, fuzzyDistance, position + 1, offset + 1, slots,
        [...consumed, offset], distances, [...notes, `hole ate '${utterance[offset]}'`]
      );
    }
    return null;
  }

  if (token.kind === 'slot') {
    const spec = specs[token.name];
    if (spec === undefined) return null;
    const maxSpan = Math.min(6, utterance.length - offset);
    for (let span = 1; span <= maxSpan; span++) {
      const value = buildSlotValue(spec, utterance.slice(offset, offset + span));
      if (value === null) continue;
      const taken = [...consumed];
      for (let k = 0; k < span; k++) taken.push(offset + k);
      const result = alignFrom(
        pattern, utterance, specs, fuzzyDistance, position + 1, offset + span,
        { ...slots, [token.name]: value }, taken, distances,
        [...notes, `slot ${token.name} := '${value.text}'`]
      );
      if (result !== null) return result;
    }
    return null;
  }

  if (offset >= utterance.length) return null;
  const candidate = utterance[offset];
  const distance = editDistanceWithin(token.text, candidate, fuzzyDistance);
  if (distance > fuzzyDistance) return null;
  const note = distance === 0
    ? `lit '${token.text}' exact`
    : `lit '${token.text}' fuzzy(d=${distance}) as '${candidate}'`;
  return alignFrom(
    pattern, utterance, specs, fuzzyDistance, position + 1, offset + 1, slots,
    [...consumed, offset], [...distances, distance], [...notes, note]
  );
}

/** Classify an utterance against the configured confirm/cancel vocabulary. */
export function classifyConfirmation(text: string, config: GrammarConfig): ConfirmationDecision {
  const tokens = tokenize(text);
  if (tokens.length === 0) return 'none';
  const utterance = tokens.join(' ');
  if (config.confirmPhrases.some((phrase) => tokenize(phrase).join(' ') === utterance)) return 'confirm';
  if (config.cancelPhrases.some((phrase) => tokenize(phrase).join(' ') === utterance)) return 'cancel';
  return 'none';
}

/** Injected clock for stable intent ids and timestamps. */
export interface CommandGrammarDeps {
  readonly config: GrammarConfig;
  readonly now: () => number;
}

/** Counter snapshot for diagnostics. */
export interface GrammarStats {
  readonly intents: number;
  readonly enabledIntents: number;
  readonly matchAttempts: number;
  readonly matches: number;
  readonly misses: number;
  readonly fuzzyMatches: number;
  readonly destructiveMatches: number;
  readonly confirmations: number;
  readonly cancellations: number;
  readonly slotValidationFailures: number;
}

/** Intent registry and deterministic matcher. */
export class CommandGrammar {
  private readonly config: GrammarConfig;
  private readonly now: () => number;
  private readonly intents = new Map<string, CommandIntent>();
  private readonly counters = {
    matchAttempts: 0,
    matches: 0,
    misses: 0,
    fuzzyMatches: 0,
    destructiveMatches: 0,
    confirmations: 0,
    cancellations: 0,
    slotValidationFailures: 0
  };
  private tuning: GrammarConfig | null = null;

  /** Store the default config and clock. */
  constructor(deps: CommandGrammarDeps) {
    this.config = deps.config;
    this.now = deps.now;
  }

  /** Register a validated intent; replaces an existing name. */
  register(draft: CommandIntentDraft): { ok: true; value: CommandIntent } | { ok: false; error: ValidationError } {
    const invalid = validateIntentDraft(draft);
    if (invalid !== null) return { ok: false, error: invalid };
    const tuning = this.tuning ?? this.config;
    if (!this.intents.has(draft.name) && this.intents.size >= tuning.maxIntents) {
      return {
        ok: false,
        error: new ValidationError(GRAMMAR_ERROR_CODES.capReached, `intent registry is full (${tuning.maxIntents})`)
      };
    }
    const stamps = this.now();
    const intent: CommandIntent = {
      id: `int_${hashName(draft.name)}`,
      name: draft.name,
      patterns: [...draft.patterns],
      slots: [...(draft.slots ?? [])],
      destructive: draft.destructive === true,
      description: draft.description,
      enabled: draft.enabled !== false,
      createdAt: this.intents.get(draft.name)?.createdAt ?? stamps,
      updatedAt: stamps
    };
    this.intents.set(draft.name, intent);
    return { ok: true, value: intent };
  }

  /** Update an intent's mutable facets after re-validation. */
  update(
    name: string,
    patch: {
      readonly patterns?: readonly (string | null)[];
      readonly slots?: readonly CommandSlotSpec[];
      readonly destructive?: boolean;
      readonly description?: string;
      readonly enabled?: boolean;
    }
  ): { ok: true; value: CommandIntent } | { ok: false; error: ValidationError } {
    const existing = this.intents.get(name);
    if (existing === undefined) {
      return { ok: false, error: new ValidationError(GRAMMAR_ERROR_CODES.unknownName, `no intent named '${name}'`) };
    }
    const draft: CommandIntentDraft = {
      name: existing.name,
      patterns: patch.patterns ?? existing.patterns,
      slots: patch.slots ?? existing.slots,
      destructive: patch.destructive ?? existing.destructive,
      description: patch.description ?? existing.description,
      enabled: patch.enabled ?? existing.enabled
    };
    const invalid = validateIntentDraft(draft);
    if (invalid !== null) return { ok: false, error: invalid };
    const updated: CommandIntent = {
      ...existing,
      patterns: [...draft.patterns],
      slots: [...(draft.slots ?? [])],
      destructive: draft.destructive === true,
      description: draft.description,
      enabled: draft.enabled !== false,
      updatedAt: this.now()
    };
    this.intents.set(name, updated);
    return { ok: true, value: updated };
  }

  /** Remove an intent by name. */
  remove(name: string): boolean {
    return this.intents.delete(name);
  }

  /** Look up one intent by name. */
  get(name: string): CommandIntent | null {
    return this.intents.get(name) ?? null;
  }

  /** All intents in registration order. */
  list(): readonly CommandIntent[] {
    return [...this.intents.values()];
  }

  /** Enabled intent count. */
  get enabledCount(): number {
    let count = 0;
    for (const intent of this.intents.values()) if (intent.enabled) count += 1;
    return count;
  }

  /** Replace the live matcher tuning without touching the constructor config. */
  reconfigure(config: GrammarConfig): void {
    this.tuning = config;
  }

  /** Best candidate above threshold, or null. */
  match(text: string): GrammarMatchResult | null {
    const candidates = this.explain(text);
    return candidates.length > 0 ? candidates[0] : null;
  }

  /** All passing candidates sorted best-first, with score components. */
  explain(text: string): readonly GrammarMatchResult[] {
    this.counters.matchAttempts += 1;
    const utterance = tokenize(text);
    const tuning = this.tuning ?? this.config;
    const results: GrammarMatchResult[] = [];

    for (const intent of this.intents.values()) {
      if (!intent.enabled) continue;
      const specs: Record<string, CommandSlotSpec> = {};
      for (const spec of intent.slots) specs[spec.name] = spec;

      for (let patternIndex = 0; patternIndex < intent.patterns.length; patternIndex++) {
        const rawPattern = intent.patterns[patternIndex];
        if (rawPattern === null) continue;
        const pattern = tokenize(rawPattern).map(compileToken);
        if (pattern.length === 0) continue;

        const alignment = alignFrom(pattern, utterance, specs, tuning.fuzzyDistance, 0, 0, {}, [], [], []);
        if (alignment === null) continue;

        const literalsTotal = alignment.literalDistances.length;
        const closeness = literalsTotal === 0
          ? 1
          : alignment.literalDistances.reduce(
              (acc, d) => acc + 1 - d / (tuning.fuzzyDistance + 1), 0
            ) / literalsTotal;
        const consumedSet = new Set(alignment.consumed);
        const extraPenalty = utterance.length === 0 ? 0 : (utterance.length - consumedSet.size) / utterance.length;
        const requiredSpecs = intent.slots.filter((s) => s.required);
        const requiredFilled = requiredSpecs.filter((s) => alignment.slots[s.name] !== undefined).length;
        const requiredFactor = requiredSpecs.length === 0 ? 1 : requiredFilled / requiredSpecs.length;
        const coverage = pattern.filter((t) => t.kind === 'literal').length / pattern.length;
        const score = Math.max(0, Math.min(1, coverage * closeness * (1 - extraPenalty) * requiredFactor));
        const passed = score >= tuning.matchThreshold;
        if (!passed) continue;
        // A mis-heard destructive command must never confirm itself.
        if (intent.destructive && alignment.fuzzy) continue;

        const explanation: MatchExplanation = {
          literalsMatched: literalsTotal,
          literalsTotal,
          literalCloseness: Math.round(closeness * 1000) / 1000,
          extraTokenPenalty: Math.round(extraPenalty * 1000) / 1000,
          requiredSlotsFilled: requiredFilled,
          requiredSlotsTotal: requiredSpecs.length,
          score: Math.round(score * 1000) / 1000,
          passed,
          fuzzy: alignment.fuzzy,
          notes: alignment.notes
        };
        const match: CommandMatch = {
          intentId: intent.id,
          intentName: intent.name,
          score: explanation.score,
          slots: alignment.slots,
          fuzzy: alignment.fuzzy,
          destructive: intent.destructive,
          matchedPattern: patternIndex
        };
        results.push({ ...match, explanation });
      }
    }

    results.sort((a, b) => b.score - a.score);
    if (results.length > 0) {
      this.counters.matches += 1;
      const best = results[0];
      if (best.fuzzy) this.counters.fuzzyMatches += 1;
      if (best.destructive) this.counters.destructiveMatches += 1;
      return results;
    }
    this.counters.misses += 1;
    return [];
  }

  /** Classify an utterance and update counters. */
  confirmationFor(text: string): ConfirmationDecision {
    const decision = classifyConfirmation(text, this.tuning ?? this.config);
    if (decision === 'confirm') this.counters.confirmations += 1;
    if (decision === 'cancel') this.counters.cancellations += 1;
    return decision;
  }

  /** Counter snapshot. */
  stats(): GrammarStats {
    let enabled = 0;
    for (const intent of this.intents.values()) if (intent.enabled) enabled += 1;
    return { intents: this.intents.size, enabledIntents: enabled, ...this.counters };
  }
}

/** Built-in intents, registered by composition rather than hard-wired. */
export function defaultIntentDrafts(): readonly CommandIntentDraft[] {
  return Object.freeze([
    {
      name: 'voice.session.stop',
      patterns: ['stop listening', 'stop the session', 'go idle'],
      description: 'End the current listening session and return to idle.'
    },
    {
      name: 'voice.command.cancel',
      patterns: ['cancel that', 'never mind', 'forget it'],
      description: 'Cancel whatever the engine was about to do.'
    },
    {
      name: 'voice.speak.repeat',
      patterns: ['say that again', 'repeat that', 'what did you say'],
      description: 'Re-speak the most recent spoken response.'
    },
    {
      name: 'voice.status.report',
      patterns: ['status report', 'how are you doing', 'give me a status'],
      description: 'Speak a short system status summary.'
    },
    {
      name: 'voice.time.now',
      patterns: ['what time is it', 'tell me the time', 'what is the time'],
      description: 'Speak the current local time.'
    },
    {
      name: 'voice.timer.set',
      patterns: ['set a timer for *duration', 'set timer *duration'],
      slots: [{ name: 'duration', kind: 'duration', required: true, enumValues: [], pattern: null }],
      description: 'Set a timer for a spoken duration.'
    },
    {
      name: 'voice.reminder.text',
      patterns: ['remind me to *task'],
      slots: [{ name: 'task', kind: 'text', required: true, enumValues: [], pattern: null }],
      description: 'Capture a reminder task from speech.'
    },
    {
      name: 'voice.clear.history',
      patterns: ['forget everything you heard', 'wipe my voice history'],
      destructive: true,
      description: 'Purge persisted utterance and action history.'
    }
  ]);
}

/** Stable short hash of an intent name for deterministic ids. */
function hashName(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export { parseSpokenNumber };
