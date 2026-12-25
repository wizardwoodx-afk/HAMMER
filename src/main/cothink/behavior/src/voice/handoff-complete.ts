import type { BehaviorChannelValue, StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Handoff Complete: Everything the next person needs, ordered for arrival. */
export const handoffCompleteRecipe: VoiceRecipe = {
  id: 'handoff-complete',
  name: "Handoff Complete",
  description: "Everything the next person needs, ordered for arrival.",
  messageType: 'handoff',
  openers: ["Everything you need —", "Handoff below —", "Passing the baton —"],
  bodies: ["Start here: ", "Landmines: ", "Open decisions: ", "Contacts: "],
  closers: ["Ask anything, any time.", "This doc is yours now."],
  toneLean: { precision: 0.1 },
};

/** Channel this recipe drafts for. */
export const handoffCompleteChannel: BehaviorChannelValue = 'docs' as BehaviorChannelValue;

/** Apply the recipe's tone lean to the user's own vector. */
export function handoffCompleteApplyLean(voice: StyleVector): StyleVector {
  const lean = handoffCompleteRecipe.toneLean;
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
export function handoffCompleteVariantsFor(voice: StyleVector): { opener: string; body: string; closer: string } {
  const terse = voice.brevity >= 0.5;
  return {
    opener: handoffCompleteRecipe.openers[terse ? 0 : Math.min(1, handoffCompleteRecipe.openers.length - 1)]!,
    body: handoffCompleteRecipe.bodies[0]!,
    closer: handoffCompleteRecipe.closers[terse ? 0 : Math.min(1, handoffCompleteRecipe.closers.length - 1)]!,
  };
}

/** Draft in the user's voice: opener, fact lines, closer. */
export function handoffCompleteDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = handoffCompleteVariantsFor(handoffCompleteApplyLean(voice));
  const lines: string[] = [parts.opener];
  const factLimit = voice.brevity >= 0.6 ? 2 : 5;
  for (const fact of request.facts.slice(0, factLimit)) {
    lines.push(voice.precision >= 0.6 ? fact.replace(/\s+$/, '') : fact.trim());
  }
  lines.push(parts.closer);
  return lines.join('\n');
}

/** Minimal fallback draft that always works, even with a cold profile. */
export function handoffCompleteFallbackDraft(facts: readonly string[]): string {
  return [handoffCompleteRecipe.openers[0]!, ...facts.slice(0, 3), handoffCompleteRecipe.closers[0]!].join('\n');
}

/** Subject line builder where the channel supports one. */
export function handoffCompleteSubject(request: VoiceDraftRequest): string {
  const head = request.facts[0] ?? handoffCompleteRecipe.messageType;
  return head.length > 60 ? head.slice(0, 57) + '...' : head;
}

/** Self-check: does the assembled draft stay inside the lean bounds? */
export function handoffCompleteSelfCheck(voice: StyleVector): { ok: boolean; leaned: StyleVector; drift: number } {
  const leaned = handoffCompleteApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const drift = Math.max(...axes.map((a) => Math.abs(leaned[a] - voice[a])));
  return { ok: drift <= 0.35, leaned, drift };
}

/** Alternate assembly: body-first order for readers who scan. */
export function handoffCompleteAltDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = handoffCompleteVariantsFor(handoffCompleteApplyLean(voice));
  const head = request.facts.slice(0, 1).join('');
  const rest = request.facts.slice(1, voice.brevity >= 0.6 ? 3 : 5);
  return [head, rest.join('\n'), parts.closer].filter((p) => p.length > 0).join('\n');
}

/** Tone sheet: the voice parameters this recipe will use. */
export function handoffCompleteToneSheet(voice: StyleVector): Readonly<Record<string, number>> {
  const leaned = handoffCompleteApplyLean(voice);
  return { formality: leaned.formality, warmth: leaned.warmth, brevity: leaned.brevity, intensity: leaned.intensity, playfulness: leaned.playfulness, precision: leaned.precision };
}

/** All variants in one table, for review surfaces. */
export function handoffCompleteVariantTable(): Readonly<Record<string, readonly string[]>> {
  return { openers: handoffCompleteRecipe.openers, bodies: handoffCompleteRecipe.bodies, closers: handoffCompleteRecipe.closers };
}

/** Fit check: does this recipe serve the requested channel and type? */
export function handoffCompleteFitCheck(request: VoiceDraftRequest): { fits: boolean; reason: string } {
  if (request.messageType !== handoffCompleteRecipe.messageType) return { fits: false, reason: `type '${request.messageType}' != '${handoffCompleteRecipe.messageType}'` };
  if (request.channel !== handoffCompleteChannel) return { fits: false, reason: `channel '${request.channel}' != '${handoffCompleteChannel}'` };
  return { fits: true, reason: 'type and channel match' };
}

/** Fact lines formatted per voice: precision keeps units, brevity caps count. */
export function handoffCompleteFactLines(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const limit = voice.brevity >= 0.7 ? 2 : voice.brevity >= 0.4 ? 4 : 6;
  return request.facts.slice(0, limit).map((fact) => {
    const trimmed = fact.trim();
    return voice.precision >= 0.6 && !/[.:!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
  });
}

/** Structural outline before assembly, for review surfaces. */
export function handoffCompleteOutline(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const parts = handoffCompleteVariantsFor(handoffCompleteApplyLean(voice));
  return [
    `opener: ${parts.opener}`,
    `facts: ${handoffCompleteFactLines(request, voice).length} line(s)`,
    `closer: ${parts.closer}`,
  ];
}

/** Trim a draft to a word budget on the brevity axis. */
export function handoffCompleteTrim(draft: string, maxWords: number): string {
  const words = draft.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return draft;
  return words.slice(0, maxWords).join(' ') + '...';
}

/** Subject-line variants, deduplicated, for review surfaces. */
export function handoffCompleteSubjectVariants(request: VoiceDraftRequest): readonly string[] {
  const base = handoffCompleteSubject(request);
  const tagged = `[${handoffCompleteRecipe.messageType}] ${base}`;
  const short = base.length > 40 ? `${base.slice(0, 40)}...` : base;
  return [tagged, base, short].filter((s, i, arr) => arr.indexOf(s) === i);
}

/** Deterministic preview draft from the recipe's own example request. */
export function handoffCompletePreviewDraft(voice: StyleVector): string {
  return handoffCompleteDraft(handoffCompleteExample.request, voice);
}

/** Prose note of the lean this recipe applies to the given voice. */
export function handoffCompleteLeanNote(voice: StyleVector): string {
  const leaned = handoffCompleteApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const moved = axes.map((a) => ({ axis: a, delta: leaned[a] - voice[a] })).filter((m) => Math.abs(m.delta) > 0.001);
  if (moved.length === 0) return `${handoffCompleteRecipe.name}: no lean applied.`;
  return `${handoffCompleteRecipe.name}: leans ${moved.map((m) => `${m.axis} ${m.delta > 0 ? '+' : ''}${m.delta.toFixed(2)}`).join(', ')}.`;
}

/** Assembly checklist: what this recipe must satisfy for every draft. */
export function handoffCompleteChecklist(): readonly string[] {
  return [
    `type: ${handoffCompleteRecipe.messageType}`,
    `channel: ${handoffCompleteChannel}`,
    `openers available: ${handoffCompleteRecipe.openers.length}`,
    `bodies available: ${handoffCompleteRecipe.bodies.length}`,
    `closers available: ${handoffCompleteRecipe.closers.length}`,
  ];
}

/** A reply seed: opener plus the first fact, for streaming surfaces. */
export function handoffCompleteReplySeed(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = handoffCompleteVariantsFor(handoffCompleteApplyLean(voice));
  const first = request.facts.length > 0 ? request.facts[0] : '';
  return [parts.opener, first].filter((p) => p.length > 0).join(' ');
}

/** Full beat plan for a request: opener, body beats, closer. */
export function handoffCompleteBeatPlan(request: VoiceDraftRequest, voice: StyleVector): { opener: string; beats: readonly string[]; closer: string; beatCount: number } {
  const parts = handoffCompleteVariantsFor(handoffCompleteApplyLean(voice));
  const beats = request.facts.length > 0 ? request.facts : [parts.body];
  return { opener: parts.opener, beats, closer: parts.closer, beatCount: beats.length };
}

/** Compare two voices on this recipe: which renders the leaner draft. */
export function handoffCompleteCompareVoices(leanVoice: StyleVector, richVoice: StyleVector): { leanerWords: number; richerWords: number; verdict: string } {
  const leanText = handoffCompleteDraft(handoffCompleteExample.request, leanVoice);
  const richText = handoffCompleteDraft(handoffCompleteExample.request, richVoice);
  const leanerWords = leanText.split(/\s+/).filter((w) => w.length > 0).length;
  const richerWords = richText.split(/\s+/).filter((w) => w.length > 0).length;
  const verdict = leanerWords === richerWords
    ? 'both voices render the same length here'
    : `the leaner voice saves ${Math.abs(richerWords - leanerWords)} words on this recipe`;
  return { leanerWords, richerWords, verdict };
}

/** Word budget derived from the voice axes: brevity caps, precision floors. */
export function handoffCompleteWordBudget(voice: StyleVector): { maxWords: number; maxLines: number } {
  const base = voice.brevity >= 0.7 ? 40 : voice.brevity >= 0.4 ? 90 : 160;
  const precisionFloor = Math.round(voice.precision * 20);
  return { maxWords: Math.max(precisionFloor, base), maxLines: voice.brevity >= 0.6 ? 4 : 8 };
}

/** Draft quality read: word count, sentence count, and a budget verdict. */
export function handoffCompleteDraftQuality(request: VoiceDraftRequest, voice: StyleVector): { words: number; sentences: number; withinBudget: boolean; verdict: string } {
  const draft = handoffCompleteDraft(request, voice);
  const words = draft.split(/\s+/).filter((w) => w.length > 0).length;
  const sentences = draft.split(/[.!?]+/).map((p) => p.trim()).filter((p) => p.length > 0).length;
  const budget = handoffCompleteWordBudget(voice);
  const withinBudget = words <= budget.maxWords;
  const verdict = withinBudget ? `inside the ${budget.maxWords}-word budget` : `${words - budget.maxWords} words over budget; trim or split the draft`;
  return { words, sentences, withinBudget, verdict };
}

/** Worked example with a neutral voice. */
export const handoffCompleteExample = {
  request: { messageType: 'handoff', channel: 'docs', facts: ['the deadline moved to Friday', 'the draft is attached'] } as VoiceDraftRequest,
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
};
