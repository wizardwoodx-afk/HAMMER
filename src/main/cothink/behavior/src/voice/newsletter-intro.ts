import type { BehaviorChannelValue, StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Newsletter Intro: An issue opener that states the one idea and the promise. */
export const newsletterIntroRecipe: VoiceRecipe = {
  id: 'newsletter-intro',
  name: "Newsletter Intro",
  description: "An issue opener that states the one idea and the promise.",
  messageType: 'announcement',
  openers: ["Issue opener —", "This week, one idea —", "Welcome to the issue —"],
  bodies: ["The idea: ", "Why now: ", "What you will leave with: "],
  closers: ["Read time: four minutes.", "Archive link below."],
  toneLean: { playfulness: 0.15 },
};

/** Channel this recipe drafts for. */
export const newsletterIntroChannel: BehaviorChannelValue = 'email' as BehaviorChannelValue;

/** Apply the recipe's tone lean to the user's own vector. */
export function newsletterIntroApplyLean(voice: StyleVector): StyleVector {
  const lean = newsletterIntroRecipe.toneLean;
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
export function newsletterIntroVariantsFor(voice: StyleVector): { opener: string; body: string; closer: string } {
  const terse = voice.brevity >= 0.5;
  return {
    opener: newsletterIntroRecipe.openers[terse ? 0 : Math.min(1, newsletterIntroRecipe.openers.length - 1)]!,
    body: newsletterIntroRecipe.bodies[0]!,
    closer: newsletterIntroRecipe.closers[terse ? 0 : Math.min(1, newsletterIntroRecipe.closers.length - 1)]!,
  };
}

/** Draft in the user's voice: opener, fact lines, closer. */
export function newsletterIntroDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = newsletterIntroVariantsFor(newsletterIntroApplyLean(voice));
  const lines: string[] = [parts.opener];
  const factLimit = voice.brevity >= 0.6 ? 2 : 5;
  for (const fact of request.facts.slice(0, factLimit)) {
    lines.push(voice.precision >= 0.6 ? fact.replace(/\s+$/, '') : fact.trim());
  }
  lines.push(parts.closer);
  return lines.join('\n');
}

/** Minimal fallback draft that always works, even with a cold profile. */
export function newsletterIntroFallbackDraft(facts: readonly string[]): string {
  return [newsletterIntroRecipe.openers[0]!, ...facts.slice(0, 3), newsletterIntroRecipe.closers[0]!].join('\n');
}

/** Subject line builder where the channel supports one. */
export function newsletterIntroSubject(request: VoiceDraftRequest): string {
  const head = request.facts[0] ?? newsletterIntroRecipe.messageType;
  return head.length > 60 ? head.slice(0, 57) + '...' : head;
}

/** Self-check: does the assembled draft stay inside the lean bounds? */
export function newsletterIntroSelfCheck(voice: StyleVector): { ok: boolean; leaned: StyleVector; drift: number } {
  const leaned = newsletterIntroApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const drift = Math.max(...axes.map((a) => Math.abs(leaned[a] - voice[a])));
  return { ok: drift <= 0.35, leaned, drift };
}

/** Alternate assembly: body-first order for readers who scan. */
export function newsletterIntroAltDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = newsletterIntroVariantsFor(newsletterIntroApplyLean(voice));
  const head = request.facts.slice(0, 1).join('');
  const rest = request.facts.slice(1, voice.brevity >= 0.6 ? 3 : 5);
  return [head, rest.join('\n'), parts.closer].filter((p) => p.length > 0).join('\n');
}

/** Tone sheet: the voice parameters this recipe will use. */
export function newsletterIntroToneSheet(voice: StyleVector): Readonly<Record<string, number>> {
  const leaned = newsletterIntroApplyLean(voice);
  return { formality: leaned.formality, warmth: leaned.warmth, brevity: leaned.brevity, intensity: leaned.intensity, playfulness: leaned.playfulness, precision: leaned.precision };
}

/** All variants in one table, for review surfaces. */
export function newsletterIntroVariantTable(): Readonly<Record<string, readonly string[]>> {
  return { openers: newsletterIntroRecipe.openers, bodies: newsletterIntroRecipe.bodies, closers: newsletterIntroRecipe.closers };
}

/** Fit check: does this recipe serve the requested channel and type? */
export function newsletterIntroFitCheck(request: VoiceDraftRequest): { fits: boolean; reason: string } {
  if (request.messageType !== newsletterIntroRecipe.messageType) return { fits: false, reason: `type '${request.messageType}' != '${newsletterIntroRecipe.messageType}'` };
  if (request.channel !== newsletterIntroChannel) return { fits: false, reason: `channel '${request.channel}' != '${newsletterIntroChannel}'` };
  return { fits: true, reason: 'type and channel match' };
}

/** Fact lines formatted per voice: precision keeps units, brevity caps count. */
export function newsletterIntroFactLines(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const limit = voice.brevity >= 0.7 ? 2 : voice.brevity >= 0.4 ? 4 : 6;
  return request.facts.slice(0, limit).map((fact) => {
    const trimmed = fact.trim();
    return voice.precision >= 0.6 && !/[.:!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
  });
}

/** Structural outline before assembly, for review surfaces. */
export function newsletterIntroOutline(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const parts = newsletterIntroVariantsFor(newsletterIntroApplyLean(voice));
  return [
    `opener: ${parts.opener}`,
    `facts: ${newsletterIntroFactLines(request, voice).length} line(s)`,
    `closer: ${parts.closer}`,
  ];
}

/** Trim a draft to a word budget on the brevity axis. */
export function newsletterIntroTrim(draft: string, maxWords: number): string {
  const words = draft.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return draft;
  return words.slice(0, maxWords).join(' ') + '...';
}

/** Subject-line variants, deduplicated, for review surfaces. */
export function newsletterIntroSubjectVariants(request: VoiceDraftRequest): readonly string[] {
  const base = newsletterIntroSubject(request);
  const tagged = `[${newsletterIntroRecipe.messageType}] ${base}`;
  const short = base.length > 40 ? `${base.slice(0, 40)}...` : base;
  return [tagged, base, short].filter((s, i, arr) => arr.indexOf(s) === i);
}

/** Deterministic preview draft from the recipe's own example request. */
export function newsletterIntroPreviewDraft(voice: StyleVector): string {
  return newsletterIntroDraft(newsletterIntroExample.request, voice);
}

/** Prose note of the lean this recipe applies to the given voice. */
export function newsletterIntroLeanNote(voice: StyleVector): string {
  const leaned = newsletterIntroApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const moved = axes.map((a) => ({ axis: a, delta: leaned[a] - voice[a] })).filter((m) => Math.abs(m.delta) > 0.001);
  if (moved.length === 0) return `${newsletterIntroRecipe.name}: no lean applied.`;
  return `${newsletterIntroRecipe.name}: leans ${moved.map((m) => `${m.axis} ${m.delta > 0 ? '+' : ''}${m.delta.toFixed(2)}`).join(', ')}.`;
}

/** Assembly checklist: what this recipe must satisfy for every draft. */
export function newsletterIntroChecklist(): readonly string[] {
  return [
    `type: ${newsletterIntroRecipe.messageType}`,
    `channel: ${newsletterIntroChannel}`,
    `openers available: ${newsletterIntroRecipe.openers.length}`,
    `bodies available: ${newsletterIntroRecipe.bodies.length}`,
    `closers available: ${newsletterIntroRecipe.closers.length}`,
  ];
}

/** A reply seed: opener plus the first fact, for streaming surfaces. */
export function newsletterIntroReplySeed(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = newsletterIntroVariantsFor(newsletterIntroApplyLean(voice));
  const first = request.facts.length > 0 ? request.facts[0] : '';
  return [parts.opener, first].filter((p) => p.length > 0).join(' ');
}

/** Full beat plan for a request: opener, body beats, closer. */
export function newsletterIntroBeatPlan(request: VoiceDraftRequest, voice: StyleVector): { opener: string; beats: readonly string[]; closer: string; beatCount: number } {
  const parts = newsletterIntroVariantsFor(newsletterIntroApplyLean(voice));
  const beats = request.facts.length > 0 ? request.facts : [parts.body];
  return { opener: parts.opener, beats, closer: parts.closer, beatCount: beats.length };
}

/** Compare two voices on this recipe: which renders the leaner draft. */
export function newsletterIntroCompareVoices(leanVoice: StyleVector, richVoice: StyleVector): { leanerWords: number; richerWords: number; verdict: string } {
  const leanText = newsletterIntroDraft(newsletterIntroExample.request, leanVoice);
  const richText = newsletterIntroDraft(newsletterIntroExample.request, richVoice);
  const leanerWords = leanText.split(/\s+/).filter((w) => w.length > 0).length;
  const richerWords = richText.split(/\s+/).filter((w) => w.length > 0).length;
  const verdict = leanerWords === richerWords
    ? 'both voices render the same length here'
    : `the leaner voice saves ${Math.abs(richerWords - leanerWords)} words on this recipe`;
  return { leanerWords, richerWords, verdict };
}

/** Word budget derived from the voice axes: brevity caps, precision floors. */
export function newsletterIntroWordBudget(voice: StyleVector): { maxWords: number; maxLines: number } {
  const base = voice.brevity >= 0.7 ? 40 : voice.brevity >= 0.4 ? 90 : 160;
  const precisionFloor = Math.round(voice.precision * 20);
  return { maxWords: Math.max(precisionFloor, base), maxLines: voice.brevity >= 0.6 ? 4 : 8 };
}

/** Draft quality read: word count, sentence count, and a budget verdict. */
export function newsletterIntroDraftQuality(request: VoiceDraftRequest, voice: StyleVector): { words: number; sentences: number; withinBudget: boolean; verdict: string } {
  const draft = newsletterIntroDraft(request, voice);
  const words = draft.split(/\s+/).filter((w) => w.length > 0).length;
  const sentences = draft.split(/[.!?]+/).map((p) => p.trim()).filter((p) => p.length > 0).length;
  const budget = newsletterIntroWordBudget(voice);
  const withinBudget = words <= budget.maxWords;
  const verdict = withinBudget ? `inside the ${budget.maxWords}-word budget` : `${words - budget.maxWords} words over budget; trim or split the draft`;
  return { words, sentences, withinBudget, verdict };
}

/** Worked example with a neutral voice. */
export const newsletterIntroExample = {
  request: { messageType: 'announcement', channel: 'email', facts: ['the deadline moved to Friday', 'the draft is attached'] } as VoiceDraftRequest,
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
};
