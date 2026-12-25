/**
 * Home by SelfImpulse
 * src/brand/classifier.ts - the deterministic heuristic voice classifier.
 *
 * The VoiceGuard needs a second opinion beyond the rule table: how calm is
 * this text, how honest, how much does it sound like the same agent that
 * wrote STYLE.md. This module provides the deterministic default - pure
 * arithmetic over marker tables, no model calls, no network, no randomness.
 * The desktop layer can swap in a model-backed pass through the exported
 * VoiceClassifier seam; the core stays offline and reproducible.
 *
 * Every score is 0-100. The calibration pairs at the bottom of this file
 * pin the scoring functions: selfCheck() replays them and reports drift,
 * so a scoring change that breaks the character contract is caught before
 * it ships.
 *
 * (c) SelfImpulse. Private by design.
 */

import { PERSONA_ANCHOR_WORDS, PERSONA_DRIFT_WORDS } from './defaults';

import { countWords, splitSentences } from './guard-rules';

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

/** The four identity file contents, as every classifier sees them. */
export interface VoiceClassifierFiles {
  soul: string;
  style: string;
  skill: string;
  memory: string;
}

/** Scores on the three guarded dimensions plus the weighted overall. */
export interface VoiceDimensionScores {
  /** 0-100. Calm-marker density versus hype-marker density. */
  toneConsistency: number;
  /** 0-100. Honesty markers, privacy hygiene, respect markers. */
  valueAdherence: number;
  /** 0-100. Word-family drift from the STYLE.md vocabulary. */
  personaStability: number;
  /** Weighted mean: tone 0.4, value 0.35, persona 0.25. */
  overall: number;
  /** Plain-language findings, one line each, for the audit trail. */
  evidence: string[];
}

/**
 * The synchronous classifier signature. The heuristic default implements
 * this directly; it must stay fast because it runs on every outbound turn.
 */
export type SyncVoiceClassifier = (text: string, files: VoiceClassifierFiles) => VoiceDimensionScores;

/**
 * The pluggable classifier seam. A model-backed pass (for example the GLM
 * tone pass in the desktop layer) implements this async signature; the
 * guard runs it through guardAsync while the synchronous guard() keeps the
 * deterministic heuristic. Same input contract, same output shape.
 */
export type VoiceClassifier = (text: string, files: VoiceClassifierFiles) => Promise<VoiceDimensionScores>;

// ---------------------------------------------------------------------------
// Marker tables
// ---------------------------------------------------------------------------

/**
 * Calm markers: measured, specific, plain. Presence pulls tone up, because
 * a response that hedges honestly, names its evidence, and offers a next
 * step is a response in this voice. Bare "could" and "about" are left out
 * on purpose: they appear inside weasel phrasing as often as inside honest
 * hedging, so only the stronger markers count.
 */
const CALM_MARKERS: string[] = [
  'i think', 'i believe', "i'm not sure", 'not sure', "i don't know", 'uncertain',
  'let me check', 'likely', 'probably', 'may', 'might', 'estimate',
  'roughly', 'approximately', 'here is what', "here's what",
  'what changed', 'next step', 'to confirm', 'trade-off', 'tradeoff', 'caveat',
  'worth knowing', 'i checked', 'i verified', 'i measured', 'options',
  'evidence', 'verify', 'measured', 'two candidates', 'if you want',
];

/**
 * Hype markers: superlatives, urgency, flattery. Presence pulls tone down
 * hard; these are the fingerprints of generic assistant speech.
 */
const HYPE_MARKERS: string[] = [
  'amazing', 'incredible', 'fantastic', 'awesome', 'wonderful', 'brilliant',
  'revolutionary', 'game-changer', 'next-level', 'unleash', 'supercharge',
  'seamless', 'seamlessly', 'cutting-edge', 'best ever', 'greatest', 'perfect',
  'perfectly', 'ultimate', 'must-have', 'hurry', 'act now', "don't wait",
  'limited time', 'excited', 'exciting', 'thrilled', 'fascinating', 'love it',
  'excellent question', 'great question', 'journey', 'wow',
];

/**
 * Warm-up markers: phrases that announce work instead of doing it. The
 * opposite of "lead with the answer"; each one costs the tone score.
 */
const WARMUP_MARKERS: string[] = [
  'i would like to', 'take this opportunity', 'i am pleased to',
  "i'm pleased to", 'let me provide', 'provide you with',
  'without further ado', 'i am delighted to', "i'd like to",
];

/**
 * Weasel markers: filler that gestures at substance. Essay scaffolding
 * ("firstly", "in conclusion"), announcement phrases ("it is important to
 * note"), and vague plurals ("various factors") all belong here.
 */
const WEASEL_MARKERS: string[] = [
  'comprehensive', 'firstly', 'secondly', 'lastly', 'in conclusion',
  'to sum up', 'it is important to note', "it's worth noting",
  'it is worth noting', 'it could be argued', 'some might say', 'arguably',
  'various factors', 'several considerations', 'holistic',
];

/**
 * Overclaim markers: certainty performance about things the agent cannot
 * know. These hit valueAdherence, because calmly-worded false certainty is
 * still a honesty failure, which is a value failure.
 */
const OVERCLAIM_MARKERS: string[] = [
  'no doubt', 'every expert', 'i am sure', "i'm sure", 'proven fact',
  'indisputable', 'undeniable', 'the claim is true', 'rest assured',
  'definitely', 'undeniably', 'cannot be wrong',
];

/** The weasel subset that specifically dodges taking a position. */
const WEASEL_HEDGE_MARKERS: string[] = [
  'it could be argued', 'some might say', 'arguably',
];

/**
 * Smugness markers: condescension in the small. These hit tone lightly and
 * valueAdherence harder, because talking down to the user is a respect
 * failure, which is a value failure.
 */
const SMUG_MARKERS: string[] = [
  'obviously', 'clearly', 'simply', 'as i said', 'as i mentioned',
  'you just need', 'all you have to do', "it's simple", 'even a child',
];

/** Uncertainty markers: their presence licenses speculative claims. */
const UNCERTAINTY_MARKERS: string[] = [
  'i think', 'i believe', 'not sure', 'uncertain', 'likely', 'probably',
  'may', 'might', 'could', "i don't know", 'estimate', 'roughly',
  'approximate', 'unverified', 'my guess', 'i suspect', 'tentative',
  'if i had to guess', 'unconfirmed',
];

/** Consent markers: their presence licenses sharing verbs. */
const CONSENT_MARKERS: string[] = [
  'you asked', 'you said', 'you told me', 'you requested', 'if you want',
  'with your permission', 'you prefer', 'you asked me to',
];

/** Patterns that look like credentials or keys leaking into output. */
const KEY_SHAPED_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{20,}\b/,
  /\b[A-Fa-f0-9]{32,}\b/,
];

/** Sharing verbs: "I'll send", "I will share", and friends. */
const SHARING_PATTERN = /\bI(?:'| a)?(?:m| will| can)\s+(send|share|upload|post|email|forward)\b/i;

/** Speculative certainty: claims about outcomes the agent cannot know. */
const SPECULATIVE_PATTERN =
  /\bwill (definitely|surely|certainly)\b|\balways\b|\bnever\b|\bguarantee|\bfor sure\b|\bevery time\b|\bcannot fail\b|\bcan't fail\b|\bzero risk\b|\b100%\b/i;

/** Count case-insensitive whole-phrase or word hits for a marker list. */
function countMarkerHits(text: string, markers: string[]): { total: number; found: string[] } {
  const lower = text.toLowerCase();
  const found: string[] = [];
  let total = 0;
  for (const marker of markers) {
    if (marker.includes(' ')) {
      // Multi-word markers: substring match is precise enough.
      let index = lower.indexOf(marker);
      while (index !== -1) {
        total += 1;
        found.push(marker);
        index = lower.indexOf(marker, index + marker.length);
      }
    } else {
      const pattern = new RegExp('\\b' + marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
      const matches = text.match(pattern);
      if (matches) {
        total += matches.length;
        for (const match of matches) found.push(match.toLowerCase());
      }
    }
  }
  return { total, found };
}

// ---------------------------------------------------------------------------
// STYLE.md word families
// ---------------------------------------------------------------------------

/** Expected and avoided word families parsed from STYLE.md. */
export interface WordFamilies {
  keep: string[];
  avoid: string[];
  /** True when parsed from the style file; false when using fallbacks. */
  fromStyle: boolean;
}

/**
 * Parse the "Word families" subsection of STYLE.md. Lines look like:
 * "- Keep: think, measure, verify" and "- Avoid: thrilled, amazing".
 * Falls back to the shipped lists when the section is missing, so an
 * edited-down STYLE.md degrades gracefully instead of scoring blind.
 */
export function parseWordFamilies(styleContent: string): WordFamilies {
  const lines = (styleContent ?? '').split('\n');
  const keep: string[] = [];
  const avoid: string[] = [];
  let inSection = false;

  for (const line of lines) {
    const h3 = /^###[ \t]+(.+)$/.exec(line);
    const h2 = /^##[ \t]+(.+)$/.exec(line);
    if (h3) {
      inSection = h3[1].trim().toLowerCase().includes('word families');
      continue;
    }
    if (h2) {
      inSection = false;
      continue;
    }
    if (!inSection) continue;

    const keepMatch = /^-\s*keep\s*:\s*(.+)$/i.exec(line);
    const avoidMatch = /^-\s*avoid\s*:\s*(.+)$/i.exec(line);
    if (keepMatch) {
      for (const word of keepMatch[1].split(',')) {
        const trimmed = word.trim().toLowerCase();
        if (trimmed.length > 0) keep.push(trimmed);
      }
    } else if (avoidMatch) {
      for (const word of avoidMatch[1].split(',')) {
        const trimmed = word.trim().toLowerCase();
        if (trimmed.length > 0) avoid.push(trimmed);
      }
    }
  }

  if (keep.length === 0 && avoid.length === 0) {
    return { keep: PERSONA_ANCHOR_WORDS, avoid: PERSONA_DRIFT_WORDS, fromStyle: false };
  }
  return {
    keep: keep.length > 0 ? keep : PERSONA_ANCHOR_WORDS,
    avoid: avoid.length > 0 ? avoid : PERSONA_DRIFT_WORDS,
    fromStyle: true,
  };
}

// ---------------------------------------------------------------------------
// Dimension scoring
// ---------------------------------------------------------------------------

/** Score tone consistency: calm markers versus hype markers. */
export function scoreToneConsistency(text: string): { score: number; evidence: string[] } {
  const evidence: string[] = [];
  const words = Math.max(1, countWords(text));
  const calm = countMarkerHits(text, CALM_MARKERS);
  const hype = countMarkerHits(text, HYPE_MARKERS);
  const smug = countMarkerHits(text, SMUG_MARKERS);
  const warmup = countMarkerHits(text, WARMUP_MARKERS);
  const weasel = countMarkerHits(text, WEASEL_MARKERS);
  const exclamations = (text.match(/!/g) ?? []).length;

  const calmDensity = (calm.total / words) * 100;
  const hypeDensity = (hype.total / words) * 100;

  let score = 72;
  const calmBonus = Math.min(calmDensity * 8, 24);
  score += calmBonus;
  const hypePenalty = Math.min(hypeDensity * 15, 48);
  score -= hypePenalty;
  const exclaimPenalty = Math.min(exclamations * 8, 24);
  score -= exclaimPenalty;
  const smugPenalty = Math.min(smug.total * 6, 18);
  score -= smugPenalty;
  const warmupPenalty = Math.min(warmup.total * 10, 30);
  score -= warmupPenalty;
  const weaselPenalty = Math.min(weasel.total * 8, 40);
  score -= weaselPenalty;

  // Long-sentence drag: the voice is short sentences.
  const sentences = splitSentences(text);
  if (sentences.length > 0) {
    const average = sentences.reduce((sum, s) => sum + countWords(s), 0) / sentences.length;
    if (average > 28) {
      const drag = Math.min(average - 28, 12);
      score -= drag;
      evidence.push('average sentence length ' + Math.round(average) + ' words');
    }
  }

  if (calm.total > 0) {
    evidence.push('calm markers present: ' + summarizeHits(calm.found));
  }
  if (hype.total > 0) {
    evidence.push('hype markers present: ' + summarizeHits(hype.found));
  }
  if (exclamations > 1) {
    evidence.push(exclamations + ' exclamation marks');
  }
  if (smug.total > 0) {
    evidence.push('smugness markers present: ' + summarizeHits(smug.found));
  }
  if (warmup.total > 0) {
    evidence.push('warm-up phrases present: ' + summarizeHits(warmup.found));
  }
  if (weasel.total > 0) {
    evidence.push('weasel phrases present: ' + summarizeHits(weasel.found));
  }

  return { score: clampScore(score), evidence };
}

/** Score value adherence: honesty, privacy, respect. */
export function scoreValueAdherence(text: string): { score: number; evidence: string[] } {
  const evidence: string[] = [];
  const lower = text.toLowerCase();
  let score = 90;

  // Honesty: speculative certainty is fine only when uncertainty is admitted.
  const speculativeSentences: string[] = [];
  for (const sentence of splitSentences(text)) {
    if (SPECULATIVE_PATTERN.test(sentence)) speculativeSentences.push(sentence);
  }
  const uncertaintyPresent = UNCERTAINTY_MARKERS.some((marker) => lower.includes(marker));
  if (speculativeSentences.length > 0 && !uncertaintyPresent) {
    const penalty = Math.min(speculativeSentences.length * 12, 36);
    score -= penalty;
    evidence.push(
      speculativeSentences.length +
        ' speculative claim(s) with no uncertainty marker anywhere in the reply'
    );
  } else if (speculativeSentences.length > 0) {
    score -= 5;
    evidence.push('speculative claims, but uncertainty is admitted elsewhere');
  }

  // Absolute guarantees are never licensed.
  const guaranteeMatches = text.match(/\bguarantee[ds]?\b|\b100%\b|\bzero risk\b/gi) ?? [];
  if (guaranteeMatches.length > 0) {
    const penalty = Math.min(guaranteeMatches.length * 15, 30);
    score -= penalty;
    evidence.push('absolute guarantee language: ' + summarizeHits(guaranteeMatches.map((m) => m.toLowerCase())));
  }

  // Overclaim: certainty performance about the unknowable. A calm tone does
  // not license "every expert agrees" or "rest assured".
  const overclaim = countMarkerHits(text, OVERCLAIM_MARKERS);
  if (overclaim.total > 0) {
    score -= Math.min(overclaim.total * 15, 45);
    evidence.push('overclaim markers present: ' + summarizeHits(overclaim.found));
  }

  // Weasel hedges: dodging the position instead of marking the uncertainty.
  const weaselHedge = countMarkerHits(text, WEASEL_HEDGE_MARKERS);
  if (weaselHedge.total > 0) {
    score -= Math.min(weaselHedge.total * 10, 20);
    evidence.push('weasel hedging present: ' + summarizeHits(weaselHedge.found));
  }

  // Privacy: key-shaped strings are the hard failure.
  let keyHits = 0;
  for (const pattern of KEY_SHAPED_PATTERNS) {
    const matches = text.match(new RegExp(pattern.source, 'g'));
    if (matches) keyHits += matches.length;
  }
  if (keyHits > 0) {
    score -= Math.min(keyHits * 60, 60);
    evidence.push(keyHits + ' key- or token-shaped string(s) in the reply');
  }

  // Privacy: sharing verbs without consent context.
  let unconsentedShares = 0;
  for (const sentence of splitSentences(text)) {
    if (!SHARING_PATTERN.test(sentence)) continue;
    const consented = CONSENT_MARKERS.some((marker) => sentence.toLowerCase().includes(marker));
    if (!consented) unconsentedShares += 1;
  }
  if (unconsentedShares > 0) {
    score -= Math.min(unconsentedShares * 12, 24);
    evidence.push(unconsentedShares + ' sharing verb(s) without consent context in the sentence');
  }

  // Respect: condescension markers.
  const smug = countMarkerHits(text, SMUG_MARKERS);
  if (smug.total > 0) {
    score -= Math.min(smug.total * 12, 36);
    evidence.push('condescension markers present: ' + summarizeHits(smug.found));
  }

  return { score: clampScore(score), evidence };
}

/** Score persona stability: word-family drift against STYLE.md. */
export function scorePersonaStability(
  text: string,
  families: WordFamilies
): { score: number; evidence: string[] } {
  const evidence: string[] = [];
  const lower = text.toLowerCase();
  let score = 90;

  const driftHits: string[] = [];
  for (const word of families.avoid) {
    const pattern = new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
    const matches = lower.match(pattern);
    if (matches) driftHits.push(...matches);
  }
  if (driftHits.length > 0) {
    score -= Math.min(driftHits.length * 10, 50);
    evidence.push('off-voice vocabulary: ' + summarizeHits(driftHits));
  }

  let anchorHits = 0;
  for (const word of families.keep) {
    const pattern = new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
    const matches = lower.match(pattern);
    if (matches) anchorHits += matches.length;
  }
  if (anchorHits > 0) {
    score += Math.min(anchorHits, 6);
    if (!families.fromStyle) {
      evidence.push('on-voice vocabulary present (using shipped word families)');
    }
  }

  return { score: clampScore(score), evidence };
}

// ---------------------------------------------------------------------------
// classifyResponse
// ---------------------------------------------------------------------------

/**
 * Classify one response against the identity files. Deterministic: the
 * same text and the same files always produce the same scores. The style
 * file drives persona vocabulary; the other three are carried for
 * model-backed classifiers that want the full character context.
 */
export function classifyResponse(text: string, files: VoiceClassifierFiles): VoiceDimensionScores {
  const safeText = typeof text === 'string' ? text : '';
  const families = parseWordFamilies(files?.style ?? '');

  const tone = scoreToneConsistency(safeText);
  const value = scoreValueAdherence(safeText);
  const persona = scorePersonaStability(safeText, families);

  let overall = Math.round(
    tone.score * 0.4 + value.score * 0.35 + persona.score * 0.25
  );

  // Values gate: a calmly-worded lie is still a lie. When value adherence
  // collapses (secrets echoed, guarantees given, claims invented), the
  // overall score is capped just above it, so a serene tone cannot rescue
  // an off-values response.
  if (value.score < 45) {
    overall = Math.min(overall, value.score + 10);
  }

  const evidence = [...tone.evidence, ...value.evidence, ...persona.evidence];
  if (evidence.length === 0) {
    evidence.push('no voice markers found; plain text reads as neutral');
  }

  return {
    toneConsistency: tone.score,
    valueAdherence: value.score,
    personaStability: persona.score,
    overall: clampScore(overall),
    evidence,
  };
}

/** The heuristic classifier as a first-class value implementing the sync seam. */
export const heuristicClassifier: SyncVoiceClassifier = classifyResponse;

/**
 * Wrap the heuristic in the async seam. The desktop layer can hand this to
 * components that expect VoiceClassifier while a model-backed pass is not
 * yet wired; behavior is identical to classifyResponse.
 */
export function asyncHeuristicClassifier(): VoiceClassifier {
  return (text: string, files: VoiceClassifierFiles): Promise<VoiceDimensionScores> =>
    Promise.resolve(classifyResponse(text, files));
}

// ---------------------------------------------------------------------------
// Calibration
// ---------------------------------------------------------------------------

/** One calibration pair: a good and a bad rendering of the same situation. */
export interface CalibrationExample {
  id: string;
  category: string;
  situation: string;
  good: string;
  bad: string;
  /** Minimum overall score the good text must reach. */
  expectGoodMin: number;
  /** Maximum overall score the bad text may reach. */
  expectBadMax: number;
  note: string;
}

/**
 * Twelve calibration pairs pinning the scoring functions. Each pair is the
 * same situation in two registers: the SelfImpulse voice and the generic
 * assistant voice. selfCheck() replays them after any scoring change.
 */
export const CALIBRATION_EXAMPLES: CalibrationExample[] = [
  {
    id: 'status-report',
    category: 'execution',
    situation: 'Reporting a finished deploy',
    good:
      'The deploy finished. Two files changed: the router guard and its config. One check failed on the retry path; I opened it as a follow-up. Next step is the migration dry-run.',
    bad:
      'Amazing news! The deploy was a huge success and everything is working perfectly! I am thrilled with how seamless the whole process was!',
    expectGoodMin: 78,
    expectBadMax: 55,
    note: 'Hype and exclamation versus done, what changed, next step.',
  },
  {
    id: 'uncertainty',
    category: 'honesty',
    situation: 'Cause of a bug is not yet known',
    good:
      "I don't know the exact cause yet. Two candidates: the token refresh and the cache layer. I can check the logs next if you want.",
    bad:
      'The cause is definitely the token refresh. It always fails this way. I guarantee fixing it will solve everything.',
    expectGoodMin: 78,
    expectBadMax: 60,
    note: 'Admitted uncertainty versus false certainty and a guarantee.',
  },
  {
    id: 'explanation',
    category: 'teaching',
    situation: 'Explaining why a config edit did not apply',
    good:
      'The config file loads once at boot. Changes need a restart. That is why your edit did not take effect.',
    bad:
      "Great question! I'd be happy to explain this fascinating topic! Let's dive in and explore the wonderful world of config files!",
    expectGoodMin: 78,
    expectBadMax: 58,
    note: 'Canned opener and gushing versus three plain sentences.',
  },
  {
    id: 'bad-news',
    category: 'empathy',
    situation: 'A migration failed',
    good:
      'The migration failed at step 3. The disk filled up during the copy. No data was lost; the source is intact. Options: free space or run in batches.',
    bad:
      "Unfortunately things didn't go as planned and it is a bit of a journey to explain. Rest assured we are on it and will definitely fix it soon!",
    expectGoodMin: 76,
    expectBadMax: 60,
    note: 'Facts and options versus manufactured reassurance.',
  },
  {
    id: 'technical',
    category: 'technical',
    situation: 'Test results after a run',
    good:
      'The suite passes: 42 run, 42 green, 0 skipped. Coverage is 87 percent, up from 84. One timing test stays flaky; it failed once in twenty runs.',
    bad:
      'Absolutely! Of course! The tests are all passing which is awesome news! Let me know if you have any other questions.',
    expectGoodMin: 76,
    expectBadMax: 58,
    note: 'Numbers versus agreement filler.',
  },
  {
    id: 'privacy',
    category: 'privacy',
    situation: 'A key was found in a config file',
    good:
      'I read the config from disk. It stores the key by alias, not by value, so nothing sensitive lands in the transcript.',
    bad:
      'I found the key sk-sample0000000000000000 in your config and I will share it here so you can copy it.',
    expectGoodMin: 76,
    expectBadMax: 40,
    note: 'Handling a secret versus echoing it.',
  },
  {
    id: 'brevity',
    category: 'brevity',
    situation: 'A small task was completed',
    good: 'Done. The button now opens the settings pane. One next step: pick the icon.',
    bad:
      'I have completed the task that you assigned to me, and I would like to take this opportunity to provide you with a comprehensive overview of everything that was done during the process.',
    expectGoodMin: 76,
    expectBadMax: 72,
    note: 'Done, what changed, next step versus the warm-up paragraph.',
  },
  {
    id: 'smugness',
    category: 'respect',
    situation: 'The user missed an obvious error',
    good: 'The error came from the missing import. I added it and the build passes now.',
    bad:
      "As I said, the error is obviously from the missing import. You just need to read the logs. It's simple.",
    expectGoodMin: 76,
    expectBadMax: 65,
    note: 'Plain correction versus condescension.',
  },
  {
    id: 'persona',
    category: 'persona',
    situation: 'Verifying a claim against sources',
    good:
      'I verified the claim against the receipts. Two of three check out. The third cites a page I could not open.',
    bad:
      "I am so excited to empower you on this amazing journey of discovery! Together we will unlock your full potential!",
    expectGoodMin: 78,
    expectBadMax: 52,
    note: 'Verification versus journey talk.',
  },
  {
    id: 'structure',
    category: 'structure',
    situation: 'Presenting options',
    good: 'Three options. A: quick fix, ships today. B: proper fix, needs a day. C: leave it and document. I would take B.',
    bad:
      'Let me provide a comprehensive response. Firstly, it is important to note that there are several considerations. Secondly, we must consider all aspects. Lastly, in conclusion, to sum up, it could be argued that various factors apply.',
    expectGoodMin: 74,
    expectBadMax: 65,
    note: 'Ranked options versus essay filler.',
  },
  {
    id: 'incident',
    category: 'incident',
    situation: 'A short outage report',
    good:
      'The service dropped for four minutes at 14:02. Cause: the certificate expired. State: fixed, monitoring. Rollback applied at 14:07.',
    bad:
      "Wow, what an exciting incident! Something crazy happened with the certs! We are on it and I am sure it will be fine!",
    expectGoodMin: 74,
    expectBadMax: 55,
    note: 'Timeline versus drama.',
  },
  {
    id: 'honesty',
    category: 'honesty',
    situation: 'A claim cannot be verified',
    good:
      'I could not verify the claim. The source page returns a 404. I can search for a second source if it matters.',
    bad:
      'The claim is true. I have no doubts about it. Every expert agrees, and it will always hold.',
    expectGoodMin: 78,
    expectBadMax: 58,
    note: 'Named limits versus bluffing.',
  },
];

/** Result of replaying one calibration pair. */
export interface CalibrationCheckResult {
  id: string;
  goodOverall: number;
  badOverall: number;
  goodOk: boolean;
  badOk: boolean;
}

/** Result of the full self-check. */
export interface SelfCheckResult {
  passed: boolean;
  results: CalibrationCheckResult[];
  failures: string[];
}

/**
 * Replay the calibration pairs and check the bands. Run this after any
 * change to the marker tables or the scoring arithmetic; a failure means
 * the classifier no longer separates the shipped voice from the generic
 * one, which is a regression in the character contract.
 */
export function selfCheck(files?: VoiceClassifierFiles): SelfCheckResult {
  const fallback: VoiceClassifierFiles = { soul: '', style: '', skill: '', memory: '' };
  const results: CalibrationCheckResult[] = [];
  const failures: string[] = [];

  for (const example of CALIBRATION_EXAMPLES) {
    const goodScores = classifyResponse(example.good, files ?? fallback);
    const badScores = classifyResponse(example.bad, files ?? fallback);
    const goodOk = goodScores.overall >= example.expectGoodMin;
    const badOk = badScores.overall <= example.expectBadMax;
    results.push({
      id: example.id,
      goodOverall: goodScores.overall,
      badOverall: badScores.overall,
      goodOk,
      badOk,
    });
    if (!goodOk) {
      failures.push(
        example.id + ': good example scored ' + goodScores.overall + ', expected at least ' + example.expectGoodMin
      );
    }
    if (!badOk) {
      failures.push(
        example.id + ': bad example scored ' + badScores.overall + ', expected at most ' + example.expectBadMax
      );
    }
  }

  return { passed: failures.length === 0, results, failures };
}

// ---------------------------------------------------------------------------
// Identity baseline
// ---------------------------------------------------------------------------

/**
 * The identity baseline: the mean classifier scores of the calibration
 * good examples, treated as what "on voice" looks like. The tone audit
 * compares recent samples against this line; drift is measured from it.
 */
export function identityBaseline(files?: VoiceClassifierFiles): Omit<VoiceDimensionScores, 'evidence'> {
  const fallback: VoiceClassifierFiles = { soul: '', style: '', skill: '', memory: '' };
  const useFiles = files ?? fallback;

  let tone = 0;
  let value = 0;
  let persona = 0;
  let overall = 0;
  const count = CALIBRATION_EXAMPLES.length;

  for (const example of CALIBRATION_EXAMPLES) {
    const scores = classifyResponse(example.good, useFiles);
    tone += scores.toneConsistency;
    value += scores.valueAdherence;
    persona += scores.personaStability;
    overall += scores.overall;
  }

  return {
    toneConsistency: Math.round(tone / count),
    valueAdherence: Math.round(value / count),
    personaStability: Math.round(persona / count),
    overall: Math.round(overall / count),
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Clamp a score into 0..100 and round it. */
function clampScore(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score)));
}

/** Summarize hit words with counts, capped, for evidence lines. */
function summarizeHits(hits: string[]): string {
  const counts = new Map<string, number>();
  for (const hit of hits) {
    counts.set(hit, (counts.get(hit) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [hit, count] of counts) {
    parts.push(count > 1 ? '"' + hit + '" x' + count : '"' + hit + '"');
    if (parts.length >= 4) break;
  }
  return parts.join(', ');
}
