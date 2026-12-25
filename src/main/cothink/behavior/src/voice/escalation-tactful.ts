import type { BehaviorChannelValue, StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Escalation Tactful: Raise the heat without burning the room: facts, clock, ask. */
export const escalationTactfulRecipe: VoiceRecipe = {
  id: 'escalation-tactful',
  name: "Escalation Tactful",
  description: "Raise the heat without burning the room: facts, clock, ask.",
  messageType: 'escalation',
  openers: ["Raising this a level —", "Flagging a blocker —", "Needs attention above me —"],
  bodies: ["Facts first: ", "Clock: ", "The ask: "],
  closers: ["Not a blame note — a clock note.", "Will stand down the moment it unblocks."],
  toneLean: { intensity: 0.15 },
};

/** Channel this recipe drafts for. */
export const escalationTactfulChannel: BehaviorChannelValue = 'email' as BehaviorChannelValue;

/** Apply the recipe's tone lean to the user's own vector. */
export function escalationTactfulApplyLean(voice: StyleVector): StyleVector {
  const lean = escalationTactfulRecipe.toneLean;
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
export function escalationTactfulVariantsFor(voice: StyleVector): { opener: string; body: string; closer: string } {
  const terse = voice.brevity >= 0.5;
  return {
    opener: escalationTactfulRecipe.openers[terse ? 0 : Math.min(1, escalationTactfulRecipe.openers.length - 1)]!,
    body: escalationTactfulRecipe.bodies[0]!,
    closer: escalationTactfulRecipe.closers[terse ? 0 : Math.min(1, escalationTactfulRecipe.closers.length - 1)]!,
  };
}

/** Draft in the user's voice: opener, fact lines, closer. */
export function escalationTactfulDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = escalationTactfulVariantsFor(escalationTactfulApplyLean(voice));
  const lines: string[] = [parts.opener];
  const factLimit = voice.brevity >= 0.6 ? 2 : 5;
  for (const fact of request.facts.slice(0, factLimit)) {
    lines.push(voice.precision >= 0.6 ? fact.replace(/\s+$/, '') : fact.trim());
  }
  lines.push(parts.closer);
  return lines.join('\n');
}

/** Minimal fallback draft that always works, even with a cold profile. */
export function escalationTactfulFallbackDraft(facts: readonly string[]): string {
  return [escalationTactfulRecipe.openers[0]!, ...facts.slice(0, 3), escalationTactfulRecipe.closers[0]!].join('\n');
}

/** Subject line builder where the channel supports one. */
export function escalationTactfulSubject(request: VoiceDraftRequest): string {
  const head = request.facts[0] ?? escalationTactfulRecipe.messageType;
  return head.length > 60 ? head.slice(0, 57) + '...' : head;
}

/** Self-check: does the assembled draft stay inside the lean bounds? */
export function escalationTactfulSelfCheck(voice: StyleVector): { ok: boolean; leaned: StyleVector; drift: number } {
  const leaned = escalationTactfulApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const drift = Math.max(...axes.map((a) => Math.abs(leaned[a] - voice[a])));
  return { ok: drift <= 0.35, leaned, drift };
}

/** Alternate assembly: body-first order for readers who scan. */
export function escalationTactfulAltDraft(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = escalationTactfulVariantsFor(escalationTactfulApplyLean(voice));
  const head = request.facts.slice(0, 1).join('');
  const rest = request.facts.slice(1, voice.brevity >= 0.6 ? 3 : 5);
  return [head, rest.join('\n'), parts.closer].filter((p) => p.length > 0).join('\n');
}

/** Tone sheet: the voice parameters this recipe will use. */
export function escalationTactfulToneSheet(voice: StyleVector): Readonly<Record<string, number>> {
  const leaned = escalationTactfulApplyLean(voice);
  return { formality: leaned.formality, warmth: leaned.warmth, brevity: leaned.brevity, intensity: leaned.intensity, playfulness: leaned.playfulness, precision: leaned.precision };
}

/** All variants in one table, for review surfaces. */
export function escalationTactfulVariantTable(): Readonly<Record<string, readonly string[]>> {
  return { openers: escalationTactfulRecipe.openers, bodies: escalationTactfulRecipe.bodies, closers: escalationTactfulRecipe.closers };
}

/** Fit check: does this recipe serve the requested channel and type? */
export function escalationTactfulFitCheck(request: VoiceDraftRequest): { fits: boolean; reason: string } {
  if (request.messageType !== escalationTactfulRecipe.messageType) return { fits: false, reason: `type '${request.messageType}' != '${escalationTactfulRecipe.messageType}'` };
  if (request.channel !== escalationTactfulChannel) return { fits: false, reason: `channel '${request.channel}' != '${escalationTactfulChannel}'` };
  return { fits: true, reason: 'type and channel match' };
}

/** Fact lines formatted per voice: precision keeps units, brevity caps count. */
export function escalationTactfulFactLines(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const limit = voice.brevity >= 0.7 ? 2 : voice.brevity >= 0.4 ? 4 : 6;
  return request.facts.slice(0, limit).map((fact) => {
    const trimmed = fact.trim();
    return voice.precision >= 0.6 && !/[.:!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
  });
}

/** Structural outline before assembly, for review surfaces. */
export function escalationTactfulOutline(request: VoiceDraftRequest, voice: StyleVector): readonly string[] {
  const parts = escalationTactfulVariantsFor(escalationTactfulApplyLean(voice));
  return [
    `opener: ${parts.opener}`,
    `facts: ${escalationTactfulFactLines(request, voice).length} line(s)`,
    `closer: ${parts.closer}`,
  ];
}

/** Trim a draft to a word budget on the brevity axis. */
export function escalationTactfulTrim(draft: string, maxWords: number): string {
  const words = draft.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return draft;
  return words.slice(0, maxWords).join(' ') + '...';
}

/** Subject-line variants, deduplicated, for review surfaces. */
export function escalationTactfulSubjectVariants(request: VoiceDraftRequest): readonly string[] {
  const base = escalationTactfulSubject(request);
  const tagged = `[${escalationTactfulRecipe.messageType}] ${base}`;
  const short = base.length > 40 ? `${base.slice(0, 40)}...` : base;
  return [tagged, base, short].filter((s, i, arr) => arr.indexOf(s) === i);
}

/** Deterministic preview draft from the recipe's own example request. */
export function escalationTactfulPreviewDraft(voice: StyleVector): string {
  return escalationTactfulDraft(escalationTactfulExample.request, voice);
}

/** Prose note of the lean this recipe applies to the given voice. */
export function escalationTactfulLeanNote(voice: StyleVector): string {
  const leaned = escalationTactfulApplyLean(voice);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const moved = axes.map((a) => ({ axis: a, delta: leaned[a] - voice[a] })).filter((m) => Math.abs(m.delta) > 0.001);
  if (moved.length === 0) return `${escalationTactfulRecipe.name}: no lean applied.`;
  return `${escalationTactfulRecipe.name}: leans ${moved.map((m) => `${m.axis} ${m.delta > 0 ? '+' : ''}${m.delta.toFixed(2)}`).join(', ')}.`;
}

/** Assembly checklist: what this recipe must satisfy for every draft. */
export function escalationTactfulChecklist(): readonly string[] {
  return [
    `type: ${escalationTactfulRecipe.messageType}`,
    `channel: ${escalationTactfulChannel}`,
    `openers available: ${escalationTactfulRecipe.openers.length}`,
    `bodies available: ${escalationTactfulRecipe.bodies.length}`,
    `closers available: ${escalationTactfulRecipe.closers.length}`,
  ];
}

/** A reply seed: opener plus the first fact, for streaming surfaces. */
export function escalationTactfulReplySeed(request: VoiceDraftRequest, voice: StyleVector): string {
  const parts = escalationTactfulVariantsFor(escalationTactfulApplyLean(voice));
  const first = request.facts.length > 0 ? request.facts[0] : '';
  return [parts.opener, first].filter((p) => p.length > 0).join(' ');
}

/** Full beat plan for a request: opener, body beats, closer. */
export function escalationTactfulBeatPlan(request: VoiceDraftRequest, voice: StyleVector): { opener: string; beats: readonly string[]; closer: string; beatCount: number } {
  const parts = escalationTactfulVariantsFor(escalationTactfulApplyLean(voice));
  const beats = request.facts.length > 0 ? request.facts : [parts.body];
  return { opener: parts.opener, beats, closer: parts.closer, beatCount: beats.length };
}

/** Compare two voices on this recipe: which renders the leaner draft. */
export function escalationTactfulCompareVoices(leanVoice: StyleVector, richVoice: StyleVector): { leanerWords: number; richerWords: number; verdict: string } {
  const leanText = escalationTactfulDraft(escalationTactfulExample.request, leanVoice);
  const richText = escalationTactfulDraft(escalationTactfulExample.request, richVoice);
  const leanerWords = leanText.split(/\s+/).filter((w) => w.length > 0).length;
  const richerWords = richText.split(/\s+/).filter((w) => w.length > 0).length;
  const verdict = leanerWords === richerWords
    ? 'both voices render the same length here'
    : `the leaner voice saves ${Math.abs(richerWords - leanerWords)} words on this recipe`;
  return { leanerWords, richerWords, verdict };
}

/** Word budget derived from the voice axes: brevity caps, precision floors. */
export function escalationTactfulWordBudget(voice: StyleVector): { maxWords: number; maxLines: number } {
  const base = voice.brevity >= 0.7 ? 40 : voice.brevity >= 0.4 ? 90 : 160;
  const precisionFloor = Math.round(voice.precision * 20);
  return { maxWords: Math.max(precisionFloor, base), maxLines: voice.brevity >= 0.6 ? 4 : 8 };
}

/** Draft quality read: word count, sentence count, and a budget verdict. */
export function escalationTactfulDraftQuality(request: VoiceDraftRequest, voice: StyleVector): { words: number; sentences: number; withinBudget: boolean; verdict: string } {
  const draft = escalationTactfulDraft(request, voice);
  const words = draft.split(/\s+/).filter((w) => w.length > 0).length;
  const sentences = draft.split(/[.!?]+/).map((p) => p.trim()).filter((p) => p.length > 0).length;
  const budget = escalationTactfulWordBudget(voice);
  const withinBudget = words <= budget.maxWords;
  const verdict = withinBudget ? `inside the ${budget.maxWords}-word budget` : `${words - budget.maxWords} words over budget; trim or split the draft`;
  return { words, sentences, withinBudget, verdict };
}

/** Worked example with a neutral voice. */
export const escalationTactfulExample = {
  request: { messageType: 'escalation', channel: 'email', facts: ['the deadline moved to Friday', 'the draft is attached'] } as VoiceDraftRequest,
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
};
