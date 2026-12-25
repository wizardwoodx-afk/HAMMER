import type { BehaviorChannelValue, StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Negotiation Firm: Position, floor, and walk-away — stated once, cleanly. */
export const negotiationFirmRecipe: VoiceRecipe = {
  id: 'negotiation-firm',
  name: "Negotiation Firm",
  description: "Position, floor, and walk-away — stated once, cleanly.",
  messageType: 'negotiation',
  openers: ["Here's our position —", "To close this out —", "Terms we need —"],
  bodies: ["Floor is firm on: ", "Flexible on: ", "Walk-away if: "],
  closers: ["Say yes and we start Monday.", "Counter welcome within these rails."],
  toneLean: { precision: 0.15 },
};

/** Channel this recipe drafts for. */
export const negotiationFirmChannel: BehaviorChannelValue = 'email' as BehaviorChannelValue;

/** Apply the recipe's tone lean to the user's own vector. */
export function negotiationFirmApplyLean(voice: StyleVector): StyleVector {
  const lean = negotiationFirmRecipe.toneLean;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return {
    formality: clamp(voice.formality + (lean.formality ?? 0)),
    warmth: clamp(voice.warmth + (lean.warmth ?? 0)),
    brevity: clamp(voice.brevity + (lean.brevity ?? 0)),
    intensity: clamp(voice.intensity + (lean.intensity ?? 0)),
    playfulness: clamp(voice.playfulness + (lean.playfulness ?? 0)),
    precision: clamp(voice.precision + (lean.precision ?? 0)),
  };
}

/** Pick opener/body/closer variant by terse-voice bias. */
export function negotiationFirmVariantsFor(voice: StyleVector): { opener: string; body: string; closer: string } {
  const terse = voice.brevity >= 0.5;
  return {
    opener: negotiationFirmRecipe.openers[terse ? 0 : Math.min(1, negotiationFirmRecipe.openers.length - 1)]!,
    body: negotiationFirmRecipe.bodies[0]!,
    closer: negotiationFirmRecipe.closers[terse ? 0 : Math.min(1, negotiationFirmRecipe.closers.length - 1)]!,
  };
}

/** Draft in the user's voice: opener, fact lines, closer. */
export function negotiationFirmDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = negotiationFirmVariantsFor(negotiationFirmApplyLean(voice));
  const lines: string[] = [parts.opener];
  const factLimit = voice.brevity >= 0.6 ? 2 : 5;
  for (const fact of request.facts.slice(0, factLimit)) {
    lines.push(voice.precision >= 0.6 ? fact.replace(/\s+$/, '') : fact.trim());
  }
  lines.push(parts.closer);
  return lines.join('\n');
}

/** Minimal fallback draft that always works, even with a cold profile. */
export function negotiationFirmFallbackDraft(facts: readonly string[]): string {
  return [negotiationFirmRecipe.openers[0]!, ...facts.slice(0, 3), negotiationFirmRecipe.closers[0]!].join('\n');
}

/** Subject line builder where the channel supports one. */
export function negotiationFirmSubject(request: VoiceDraftRequest): string {
  const head = request.facts[0] ?? negotiationFirmRecipe.messageType;
  return head.length > 60 ? head.slice(0, 57) + '...' : head;
}

/** Self-check: does the assembled draft stay inside the lean bounds? */
export function negotiationFirmSelfCheck(voice: StyleVector): { ok: boolean; leaned: StyleVector; drift: number } {
  const leaned = negotiationFirmApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const drift = Math.max(...axes.map((a) => Math.abs(leaned[a] - voice[a])));
  return { ok: drift <= 0.35, leaned, drift };
}

/** Alternate assembly: body-first order for readers who scan. */
export function negotiationFirmAltDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = negotiationFirmVariantsFor(negotiationFirmApplyLean(voice));
  const head = request.facts.slice(0, 1).join('');
  const rest = request.facts.slice(1, voice.brevity >= 0.6 ? 3 : 5);
  return [head, rest.join('\n'), parts.closer].filter((p) => p.length > 0).join('\n');
}

/** Tone sheet: the voice parameters this recipe will use. */
export function negotiationFirmToneSheet(voice: StyleVector): Readonly<Record<string, number>> {
  const leaned = negotiationFirmApplyLean(voice);
  return { formality: leaned.formality, warmth: leaned.warmth, brevity: leaned.brevity, intensity: leaned.intensity, playfulness: leaned.playfulness, precision: leaned.precision };
}

/** All variants in one table, for review surfaces. */
export function negotiationFirmVariantTable(): Readonly<Record<string, readonly string[]>> {
  return { openers: negotiationFirmRecipe.openers, bodies: negotiationFirmRecipe.bodies, closers: negotiationFirmRecipe.closers };
}

/** Fit check: does this recipe serve the requested channel and type? */
export function negotiationFirmFitCheck(request: VoiceDraftRequest): { fits: boolean; reason: string } {
  if (request.messageType !== negotiationFirmRecipe.messageType) return { fits: false, reason: `type '${request.messageType}' != '${negotiationFirmRecipe.messageType}'` };
  if (request.channel !== negotiationFirmChannel) return { fits: false, reason: `channel '${request.channel}' != '${negotiationFirmChannel}'` };
  return { fits: true, reason: 'type and channel match' };
}

/** Fact lines formatted per voice: precision keeps units, brevity caps count. */
export function negotiationFirmFactLines(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const limit = voice.brevity >= 0.7 ? 2 : voice.brevity >= 0.4 ? 4 : 6;
  return request.facts.slice(0, limit).map((fact) => {
    const trimmed = fact.trim();
    return voice.precision >= 0.6 && !/[.:!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
  });
}

/** Structural outline before assembly, for review surfaces. */
export function negotiationFirmOutline(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const parts = negotiationFirmVariantsFor(negotiationFirmApplyLean(voice));
  return [
    `opener: ${parts.opener}`,
    `facts: ${negotiationFirmFactLines(request, voice).length} line(s)`,
    `closer: ${parts.closer}`,
  ];
}

/** Trim a draft to a word budget on the brevity axis. */
export function negotiationFirmTrim(draft: string, maxWords: number): string {
  const words = draft.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return draft;
  return words.slice(0, maxWords).join(' ') + '...';
}

/** Subject-line variants, deduplicated, for review surfaces. */
export function negotiationFirmSubjectVariants(request: VoiceDraftRequest): readonly string[] {
  const base = negotiationFirmSubject(request);
  const tagged = `[${negotiationFirmRecipe.messageType}] ${base}`;
  const short = base.length > 40 ? `${base.slice(0, 40)}...` : base;
  return [tagged, base, short].filter((s, i, arr) => arr.indexOf(s) === i);
}

/** Deterministic preview draft from the recipe's own example request. */
export function negotiationFirmPreviewDraft(voice: StyleVector): string {
  return negotiationFirmDraft(negotiationFirmExample.request, voice);
}

/** Prose note of the lean this recipe applies to the given voice. */
export function negotiationFirmLeanNote(voice: StyleVector): string {
  const leaned = negotiationFirmApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const moved = axes.map((a) => ({ axis: a, delta: leaned[a] - voice[a] })).filter((m) => Math.abs(m.delta) > 0.001);
  if (moved.length === 0) return `${negotiationFirmRecipe.name}: no lean applied.`;
  return `${negotiationFirmRecipe.name}: leans ${moved.map((m) => `${m.axis} ${m.delta > 0 ? '+' : ''}${m.delta.toFixed(2)}`).join(', ')}.`;
}

/** Assembly checklist: what this recipe must satisfy for every draft. */
export function negotiationFirmChecklist(): readonly string[] {
  return [
    `type: ${negotiationFirmRecipe.messageType}`,
    `channel: ${negotiationFirmChannel}`,
    `openers available: ${negotiationFirmRecipe.openers.length}`,
    `bodies available: ${negotiationFirmRecipe.bodies.length}`,
    `closers available: ${negotiationFirmRecipe.closers.length}`,
  ];
}

/** A reply seed: opener plus the first fact, for streaming surfaces. */
export function negotiationFirmReplySeed(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = negotiationFirmVariantsFor(negotiationFirmApplyLean(voice));
  const first = request.facts.length > 0 ? request.facts[0] : '';
  return [parts.opener, first].filter((p) => p.length > 0).join(' ');
}

/** Full beat plan for a request: opener, body beats, closer. */
export function negotiationFirmBeatPlan(request: VoiceDraftRequest, voice: StyleVector): { opener: string; beats: readonly string[]; closer: string; beatCount: number } {
  const parts = negotiationFirmVariantsFor(negotiationFirmApplyLean(voice));
  const beats = request.facts.length > 0 ? request.facts : [parts.body];
  return { opener: parts.opener, beats, closer: parts.closer, beatCount: beats.length };
}

/** Compare two voices on this recipe: which renders the leaner draft. */
export function negotiationFirmCompareVoices(leanVoice: StyleVector, richVoice: StyleVector): { leanerWords: number; richerWords: number; verdict: string } {
  const leanText = negotiationFirmDraft(negotiationFirmExample.request, leanVoice);
  const richText = negotiationFirmDraft(negotiationFirmExample.request, richVoice);
  const leanerWords = leanText.split(/\s+/).filter((w) => w.length > 0).length;
  const richerWords = richText.split(/\s+/).filter((w) => w.length > 0).length;
  const verdict = leanerWords === richerWords
    ? 'both voices render the same length here'
    : `the leaner voice saves ${Math.abs(richerWords - leanerWords)} words on this recipe`;
  return { leanerWords, richerWords, verdict };
}

/** Word budget derived from the voice axes: brevity caps, precision floors. */
export function negotiationFirmWordBudget(voice: StyleVector): { maxWords: number; maxLines: number } {
  const base = voice.brevity >= 0.7 ? 40 : voice.brevity >= 0.4 ? 90 : 160;
  const precisionFloor = Math.round(voice.precision * 20);
  return { maxWords: Math.max(precisionFloor, base), maxLines: voice.brevity >= 0.6 ? 4 : 8 };
}

/** Draft quality read: word count, sentence count, and a budget verdict. */
export function negotiationFirmDraftQuality(request: VoiceDraftRequest, voice: StyleVector): { words: number; sentences: number; withinBudget: boolean; verdict: string } {
  const draft = negotiationFirmDraft(request, voice);
  const words = draft.split(/\s+/).filter((w) => w.length > 0).length;
  const sentences = draft.split(/[.!?]+/).map((p) => p.trim()).filter((p) => p.length > 0).length;
  const budget = negotiationFirmWordBudget(voice);
  const withinBudget = words <= budget.maxWords;
  const verdict = withinBudget ? `inside the ${budget.maxWords}-word budget` : `${words - budget.maxWords} words over budget; trim or split the draft`;
  return { words, sentences, withinBudget, verdict };
}

/** Worked example with a neutral voice. */
export const negotiationFirmExample = {
  request: { messageType: 'negotiation', channel: 'email', facts: ['the deadline moved to Friday', 'the draft is attached'] } as VoiceDraftRequest,
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
};
