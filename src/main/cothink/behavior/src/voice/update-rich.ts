import type { BehaviorChannelValue, StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Update Rich: The full-picture status for stakeholders who read. */
export const updateRichRecipe: VoiceRecipe = {
  id: 'update-rich',
  name: "Update Rich",
  description: "The full-picture status for stakeholders who read.",
  messageType: 'update',
  openers: ["Where things stand —", "Full picture below.", "Weekly status:"],
  bodies: ["Context for each line in order.", "Numbers are measured, not felt.", "Risks section last, ranked."],
  closers: ["Happy to walk through live.", "Feedback welcome on structure."],
  toneLean: { precision: 0.1 },
};

/** Channel this recipe drafts for. */
export const updateRichChannel: BehaviorChannelValue = 'email' as BehaviorChannelValue;

/** Apply the recipe's tone lean to the user's own vector. */
export function updateRichApplyLean(voice: StyleVector): StyleVector {
  const lean = updateRichRecipe.toneLean;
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
export function updateRichVariantsFor(voice: StyleVector): { opener: string; body: string; closer: string } {
  const terse = voice.brevity >= 0.5;
  return {
    opener: updateRichRecipe.openers[terse ? 0 : Math.min(1, updateRichRecipe.openers.length - 1)]!,
    body: updateRichRecipe.bodies[0]!,
    closer: updateRichRecipe.closers[terse ? 0 : Math.min(1, updateRichRecipe.closers.length - 1)]!,
  };
}

/** Draft in the user's voice: opener, fact lines, closer. */
export function updateRichDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = updateRichVariantsFor(updateRichApplyLean(voice));
  const lines: string[] = [parts.opener];
  const factLimit = voice.brevity >= 0.6 ? 2 : 5;
  for (const fact of request.facts.slice(0, factLimit)) {
    lines.push(voice.precision >= 0.6 ? fact.replace(/\s+$/, '') : fact.trim());
  }
  lines.push(parts.closer);
  return lines.join('\n');
}

/** Minimal fallback draft that always works, even with a cold profile. */
export function updateRichFallbackDraft(facts: readonly string[]): string {
  return [updateRichRecipe.openers[0]!, ...facts.slice(0, 3), updateRichRecipe.closers[0]!].join('\n');
}

/** Subject line builder where the channel supports one. */
export function updateRichSubject(request: VoiceDraftRequest): string {
  const head = request.facts[0] ?? updateRichRecipe.messageType;
  return head.length > 60 ? head.slice(0, 57) + '...' : head;
}

/** Self-check: does the assembled draft stay inside the lean bounds? */
export function updateRichSelfCheck(voice: StyleVector): { ok: boolean; leaned: StyleVector; drift: number } {
  const leaned = updateRichApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const drift = Math.max(...axes.map((a) => Math.abs(leaned[a] - voice[a])));
  return { ok: drift <= 0.35, leaned, drift };
}

/** Alternate assembly: body-first order for readers who scan. */
export function updateRichAltDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = updateRichVariantsFor(updateRichApplyLean(voice));
  const head = request.facts.slice(0, 1).join('');
  const rest = request.facts.slice(1, voice.brevity >= 0.6 ? 3 : 5);
  return [head, rest.join('\n'), parts.closer].filter((p) => p.length > 0).join('\n');
}

/** Tone sheet: the voice parameters this recipe will use. */
export function updateRichToneSheet(voice: StyleVector): Readonly<Record<string, number>> {
  const leaned = updateRichApplyLean(voice);
  return { formality: leaned.formality, warmth: leaned.warmth, brevity: leaned.brevity, intensity: leaned.intensity, playfulness: leaned.playfulness, precision: leaned.precision };
}

/** All variants in one table, for review surfaces. */
export function updateRichVariantTable(): Readonly<Record<string, readonly string[]>> {
  return { openers: updateRichRecipe.openers, bodies: updateRichRecipe.bodies, closers: updateRichRecipe.closers };
}

/** Fit check: does this recipe serve the requested channel and type? */
export function updateRichFitCheck(request: VoiceDraftRequest): { fits: boolean; reason: string } {
  if (request.messageType !== updateRichRecipe.messageType) return { fits: false, reason: `type '${request.messageType}' != '${updateRichRecipe.messageType}'` };
  if (request.channel !== updateRichChannel) return { fits: false, reason: `channel '${request.channel}' != '${updateRichChannel}'` };
  return { fits: true, reason: 'type and channel match' };
}

/** Fact lines formatted per voice: precision keeps units, brevity caps count. */
export function updateRichFactLines(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const limit = voice.brevity >= 0.7 ? 2 : voice.brevity >= 0.4 ? 4 : 6;
  return request.facts.slice(0, limit).map((fact) => {
    const trimmed = fact.trim();
    return voice.precision >= 0.6 && !/[.:!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
  });
}

/** Structural outline before assembly, for review surfaces. */
export function updateRichOutline(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const parts = updateRichVariantsFor(updateRichApplyLean(voice));
  return [
    `opener: ${parts.opener}`,
    `facts: ${updateRichFactLines(request, voice).length} line(s)`,
    `closer: ${parts.closer}`,
  ];
}

/** Trim a draft to a word budget on the brevity axis. */
export function updateRichTrim(draft: string, maxWords: number): string {
  const words = draft.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return draft;
  return words.slice(0, maxWords).join(' ') + '...';
}

/** Subject-line variants, deduplicated, for review surfaces. */
export function updateRichSubjectVariants(request: VoiceDraftRequest): readonly string[] {
  const base = updateRichSubject(request);
  const tagged = `[${updateRichRecipe.messageType}] ${base}`;
  const short = base.length > 40 ? `${base.slice(0, 40)}...` : base;
  return [tagged, base, short].filter((s, i, arr) => arr.indexOf(s) === i);
}

/** Deterministic preview draft from the recipe's own example request. */
export function updateRichPreviewDraft(voice: StyleVector): string {
  return updateRichDraft(updateRichExample.request, voice);
}

/** Prose note of the lean this recipe applies to the given voice. */
export function updateRichLeanNote(voice: StyleVector): string {
  const leaned = updateRichApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const moved = axes.map((a) => ({ axis: a, delta: leaned[a] - voice[a] })).filter((m) => Math.abs(m.delta) > 0.001);
  if (moved.length === 0) return `${updateRichRecipe.name}: no lean applied.`;
  return `${updateRichRecipe.name}: leans ${moved.map((m) => `${m.axis} ${m.delta > 0 ? '+' : ''}${m.delta.toFixed(2)}`).join(', ')}.`;
}

/** Assembly checklist: what this recipe must satisfy for every draft. */
export function updateRichChecklist(): readonly string[] {
  return [
    `type: ${updateRichRecipe.messageType}`,
    `channel: ${updateRichChannel}`,
    `openers available: ${updateRichRecipe.openers.length}`,
    `bodies available: ${updateRichRecipe.bodies.length}`,
    `closers available: ${updateRichRecipe.closers.length}`,
  ];
}

/** A reply seed: opener plus the first fact, for streaming surfaces. */
export function updateRichReplySeed(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = updateRichVariantsFor(updateRichApplyLean(voice));
  const first = request.facts.length > 0 ? request.facts[0] : '';
  return [parts.opener, first].filter((p) => p.length > 0).join(' ');
}

/** Full beat plan for a request: opener, body beats, closer. */
export function updateRichBeatPlan(request: VoiceDraftRequest, voice: StyleVector): { opener: string; beats: readonly string[]; closer: string; beatCount: number } {
  const parts = updateRichVariantsFor(updateRichApplyLean(voice));
  const beats = request.facts.length > 0 ? request.facts : [parts.body];
  return { opener: parts.opener, beats, closer: parts.closer, beatCount: beats.length };
}

/** Compare two voices on this recipe: which renders the leaner draft. */
export function updateRichCompareVoices(leanVoice: StyleVector, richVoice: StyleVector): { leanerWords: number; richerWords: number; verdict: string } {
  const leanText = updateRichDraft(updateRichExample.request, leanVoice);
  const richText = updateRichDraft(updateRichExample.request, richVoice);
  const leanerWords = leanText.split(/\s+/).filter((w) => w.length > 0).length;
  const richerWords = richText.split(/\s+/).filter((w) => w.length > 0).length;
  const verdict = leanerWords === richerWords
    ? 'both voices render the same length here'
    : `the leaner voice saves ${Math.abs(richerWords - leanerWords)} words on this recipe`;
  return { leanerWords, richerWords, verdict };
}

/** Word budget derived from the voice axes: brevity caps, precision floors. */
export function updateRichWordBudget(voice: StyleVector): { maxWords: number; maxLines: number } {
  const base = voice.brevity >= 0.7 ? 40 : voice.brevity >= 0.4 ? 90 : 160;
  const precisionFloor = Math.round(voice.precision * 20);
  return { maxWords: Math.max(precisionFloor, base), maxLines: voice.brevity >= 0.6 ? 4 : 8 };
}

/** Draft quality read: word count, sentence count, and a budget verdict. */
export function updateRichDraftQuality(request: VoiceDraftRequest, voice: StyleVector): { words: number; sentences: number; withinBudget: boolean; verdict: string } {
  const draft = updateRichDraft(request, voice);
  const words = draft.split(/\s+/).filter((w) => w.length > 0).length;
  const sentences = draft.split(/[.!?]+/).map((p) => p.trim()).filter((p) => p.length > 0).length;
  const budget = updateRichWordBudget(voice);
  const withinBudget = words <= budget.maxWords;
  const verdict = withinBudget ? `inside the ${budget.maxWords}-word budget` : `${words - budget.maxWords} words over budget; trim or split the draft`;
  return { words, sentences, withinBudget, verdict };
}

/** Worked example with a neutral voice. */
export const updateRichExample = {
  request: { messageType: 'update', channel: 'email', facts: ['the deadline moved to Friday', 'the draft is attached'] } as VoiceDraftRequest,
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
};
