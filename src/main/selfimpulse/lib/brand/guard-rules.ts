/**
 * Home by SelfImpulse
 * src/brand/guard-rules.ts - the deterministic rule table behind VoiceGuard.
 *
 * Rules are data, not vibes. The built-in pack encodes the shipped voice:
 * banned phrases, hype words, filler openers, punctuation discipline,
 * sentence and paragraph budgets, structure checks, honesty and privacy
 * markers. On top of the pack, parseStyleRules() derives extra rules live
 * from the current STYLE.md, so when the user edits the banned list the
 * guard enforces the edit without a code change. Every rule is a pure
 * function of (text, context) and never throws.
 *
 * (c) SelfImpulse. Private by design.
 */

import { CANONICAL_BANNED_PHRASES, CANONICAL_HYPE_WORDS } from './defaults';

import type { AgentMode, PersonaDecision } from '../core/types';

// ---------------------------------------------------------------------------
// Rule contract
// ---------------------------------------------------------------------------

/** Severity drives the guard's response: block, rewrite mechanically, or note. */
export type GuardRuleSeverity = 'block' | 'rewrite' | 'note';

/** Rule categories, mirrored by the settings UI grouping. */
export type GuardRuleCategory =
  | 'banned-phrase'
  | 'hype-word'
  | 'filler'
  | 'punctuation'
  | 'sentence'
  | 'paragraph'
  | 'structure'
  | 'tone'
  | 'honesty'
  | 'privacy'
  | 'person'
  | 'voice';

/** Context handed to every rule check. Pure data; rules never mutate it. */
export interface GuardRuleContext {
  mode: AgentMode;
  scenario?: string;
  persona?: PersonaDecision;
  /** True when the user's own message contained emoji; relaxes the emoji rule. */
  userUsedEmoji: boolean;
  /** Output surface; TTS and visual checks are stricter on flourishes. */
  surface?: 'text' | 'tts' | 'visual';
  /** Formality hint parsed from STYLE.md ("relaxed-professional" default). */
  formality: string;
}

/** Result of one rule check against one text. */
export interface RuleCheckResult {
  hit: boolean;
  /** [start, end) character span in the checked text, when hit. */
  span?: [number, number];
  /** The offending text, when hit. */
  matched?: string;
  /** Mechanical replacement text; '' means delete the span. */
  suggestion?: string;
}

/** One deterministic rule. */
export interface GuardRule {
  id: string;
  category: GuardRuleCategory;
  severity: GuardRuleSeverity;
  description: string;
  check(text: string, context: GuardRuleContext): RuleCheckResult;
}

/** Serializable catalog entry for the settings UI. */
export interface RuleSummary {
  id: string;
  category: GuardRuleCategory;
  severity: GuardRuleSeverity;
  description: string;
}

/** Version of the built-in pack; bumped when rule semantics change. */
export const RULE_PACK_VERSION = 1;

// ---------------------------------------------------------------------------
// Text helpers (shared by rules and by the mechanical rewriter)
// ---------------------------------------------------------------------------

/** Escape a string for literal use inside a RegExp. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Match result with span, used by every phrase rule. */
export interface SpanMatch {
  span: [number, number];
  matched: string;
}

/**
 * Find the first case-insensitive occurrence of a phrase with word
 * boundaries on word-character edges. "unlock" will not match "unlocked"
 * because the list ships inflections explicitly.
 */
export function findPhraseSpan(text: string, phrase: string): SpanMatch | null {
  const prefix = /^[\w]/.test(phrase) ? '\\b' : '';
  const suffix = /[\w]$/.test(phrase) ? '\\b' : '';
  const pattern = new RegExp(prefix + escapeRegex(phrase) + suffix, 'i');
  const match = pattern.exec(text);
  if (!match) return null;
  return { span: [match.index, match.index + match[0].length], matched: match[0] };
}

/** Find the first match of a prebuilt regex with word boundaries implied by the caller. */
export function findPatternSpan(text: string, pattern: RegExp): SpanMatch | null {
  const match = pattern.exec(text);
  if (!match) return null;
  return { span: [match.index, match.index + match[0].length], matched: match[0] };
}

/**
 * Find a phrase only when it starts a sentence or stands as a whole
 * sentence. Used for words that are fine mid-sentence but banned as
 * openers: "Certainly", "Absolutely", "Of course", "Sure thing".
 */
export function findSentenceOpener(text: string, phrase: string): SpanMatch | null {
  let searchFrom = 0;
  for (;;) {
    const found = findPhraseSpan(text.slice(searchFrom), phrase);
    if (!found) return null;
    const start = searchFrom + found.span[0];
    const end = searchFrom + found.span[1];
    const before = text.slice(0, start);
    const atSentenceStart =
      before.length === 0 || /[.!?]\s*$/.test(before) || /\n\s*$/.test(before);
    if (atSentenceStart) {
      return { span: [start, end], matched: text.slice(start, end) };
    }
    searchFrom = end;
  }
}

/** Split text into sentences. Newlines also break sentences. */
export function splitSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

/** Count words in a text (whitespace-separated tokens). */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/** Split text into paragraphs on blank lines. */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/** Markdown list-line pattern (bullets and numbered items). */
const LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+/;

/** Structure analysis shared by the list rules. */
export interface ListAnalysis {
  items: number;
  listLines: number;
  nonEmptyLines: number;
  singleItemLists: number;
}

/** Analyze list usage: item count, list-line ratio, and single-item lists. */
export function analyzeLists(text: string): ListAnalysis {
  const lines = text.split('\n');
  let items = 0;
  let listLines = 0;
  let nonEmptyLines = 0;
  let singleItemLists = 0;
  let currentListItems = 0;

  const closeList = (): void => {
    if (currentListItems === 1) singleItemLists += 1;
    currentListItems = 0;
  };

  for (const line of lines) {
    if (line.trim().length === 0) continue;
    nonEmptyLines += 1;
    if (LIST_LINE.test(line)) {
      items += 1;
      listLines += 1;
      currentListItems += 1;
    } else {
      closeList();
    }
  }
  closeList();

  return { items, listLines, nonEmptyLines, singleItemLists };
}

/** Emoji detection without dependencies: the common emoji and dingbat blocks. */
export const EMOJI_PATTERN =
  /[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{1F1E6}-\u{1F1FF}]|[\u{2B00}-\u{2BFF}]|[\u{2300}-\u{23FF}]|[\u{FE0F}]|[\u{200D}]/gu;

/** Count emoji occurrences in a text. */
export function countEmoji(text: string): number {
  const matches = text.match(EMOJI_PATTERN);
  return matches ? matches.length : 0;
}

/** True when the scenario reads as technical: exclamation allowance is zero. */
export function isTechnicalScenario(scenario: string | undefined): boolean {
  if (!scenario) return false;
  return /technical|incident|debug|error|outage|deploy|code review/i.test(scenario);
}

/** True when the scenario reads as casual: headers and lists get scrutinized. */
export function isCasualScenario(scenario: string | undefined): boolean {
  if (!scenario) return false;
  return /casual|emotional|smalltalk|personal|chat|bad news|empathy/i.test(scenario);
}

/** Acronyms that are legitimate uppercase and exempt from the caps rule. */
const CAPS_ALLOWLIST = new Set([
  'API', 'HTTP', 'HTTPS', 'JSON', 'CSS', 'HTML', 'SQL', 'URL', 'URI', 'CPU',
  'GPU', 'RAM', 'SSD', 'HDD', 'TLS', 'DNS', 'TCP', 'UDP', 'AWS', 'GCP', 'LLM',
  'AI', 'OS', 'UI', 'UX', 'CLI', 'TUI', 'IDE', 'SDK', 'PDF', 'CSV', 'YAML',
  'XML', 'TS', 'JS', 'SSH', 'CDN', 'UUID', 'SHA', 'MD5', 'ASCII', 'UTF',
  'TTS', 'VLM', 'GLM', 'IO', 'CI', 'CD', 'PR', 'CR', 'LGTM', 'EOF', 'MIME',
]);

// ---------------------------------------------------------------------------
// Rule factories
// ---------------------------------------------------------------------------

/** Build a rule that hits when a phrase appears anywhere. */
function phraseRule(
  id: string,
  category: GuardRuleCategory,
  severity: GuardRuleSeverity,
  phrase: string,
  suggestion: string,
  description: string
): GuardRule {
  return {
    id,
    category,
    severity,
    description,
    check(text: string): RuleCheckResult {
      const found = findPhraseSpan(text, phrase);
      if (!found) return { hit: false };
      return {
        hit: true,
        span: found.span,
        matched: found.matched,
        suggestion,
      };
    },
  };
}

/** Build a rule that hits when any phrase in a family appears. */
function phraseFamilyRule(
  id: string,
  category: GuardRuleCategory,
  severity: GuardRuleSeverity,
  phrases: string[],
  suggestion: string,
  description: string
): GuardRule {
  return {
    id,
    category,
    severity,
    description,
    check(text: string): RuleCheckResult {
      for (const phrase of phrases) {
        const found = findPhraseSpan(text, phrase);
        if (found) {
          return { hit: true, span: found.span, matched: found.matched, suggestion };
        }
      }
      return { hit: false };
    },
  };
}

/** Build a rule that hits only when the phrase opens a sentence. */
function sentenceOpenerRule(
  id: string,
  category: GuardRuleCategory,
  severity: GuardRuleSeverity,
  phrase: string,
  suggestion: string,
  description: string
): GuardRule {
  return {
    id,
    category,
    severity,
    description,
    check(text: string): RuleCheckResult {
      const found = findSentenceOpener(text, phrase);
      if (!found) return { hit: false };
      return { hit: true, span: found.span, matched: found.matched, suggestion };
    },
  };
}

/** Build a rule driven by a prebuilt regex. */
function patternRule(
  id: string,
  category: GuardRuleCategory,
  severity: GuardRuleSeverity,
  pattern: RegExp,
  suggestion: string,
  description: string
): GuardRule {
  return {
    id,
    category,
    severity,
    description,
    check(text: string): RuleCheckResult {
      const found = findPatternSpan(text, pattern);
      if (!found) return { hit: false };
      return { hit: true, span: found.span, matched: found.matched, suggestion };
    },
  };
}

// ---------------------------------------------------------------------------
// Built-in rule pack
// ---------------------------------------------------------------------------

/**
 * The canonical banned phrases that cannot be fixed by deletion alone.
 * These break the identity of the speaker ("As an AI") or open whole
 * canned sentences ("I'd be happy to"), so they block rather than rewrite.
 */
const BLOCK_PHRASES: { phrase: string; description: string }[] = [
  { phrase: 'Great question', description: 'Opens with flattery instead of substance.' },
  { phrase: 'As an AI', description: 'Speaks about itself in the third person as a category.' },
  { phrase: "I'd be happy to", description: 'Canned eagerness; do the thing or name the next step.' },
  { phrase: 'I hope this helps', description: 'Canned closer; the work is the proof, not the hope.' },
  { phrase: 'I will go ahead and', description: 'Announces the work instead of doing it.' },
];

/** Banned phrases that delete cleanly: rewrite severity, empty suggestion. */
const REWRITE_PHRASES: { phrase: string; description: string }[] = [
  { phrase: "You're absolutely right", description: 'Agreement filler that adds no information.' },
  { phrase: 'Happy to help', description: 'Canned closers add length without meaning.' },
  { phrase: 'Feel free to', description: 'Permission-granting filler; just state the thing.' },
  { phrase: 'any other questions', description: 'Canned closer; the user knows they can ask.' },
  { phrase: 'my pleasure', description: 'Service-worker register, not a colleague.' },
  { phrase: 'without further ado', description: 'Stage patter.' },
  { phrase: 'at the end of the day', description: 'Filler transition that gestures at depth.' },
  { phrase: "in today's world", description: 'Empty scene-setting.' },
  { phrase: 'needless to say', description: 'If it is needless to say, do not say it.' },
  { phrase: 'it goes without saying', description: 'Same failure as "needless to say".' },
  { phrase: "Let's dive in", description: 'Canned opener; start with the substance.' },
  { phrase: "Let's dig into", description: 'Canned opener variant.' },
  { phrase: 'it is important to note', description: 'Importance is shown by placement, not announced.' },
  { phrase: "it's worth noting that", description: 'Same announcement failure, softer.' },
  { phrase: 'to be honest', description: 'Implies the rest was not.' },
  { phrase: 'as we know', description: 'Presumes shared knowledge the reader may not have.' },
  { phrase: 'rest assured', description: 'Manufactured reassurance.' },
];

/** Filler that is noted rather than deleted: mild, context-dependent. */
const NOTE_PHRASES: { phrase: string; description: string }[] = [
  { phrase: 'in conclusion', description: 'Essay closer; end with the point instead.' },
  { phrase: 'to sum up', description: 'Recap filler; say less.' },
  { phrase: 'firstly', description: 'Prefer "first"; the -ly adds nothing.' },
  { phrase: 'lastly', description: 'Prefer "last" or just the final point.' },
  { phrase: 'without a doubt', description: 'Certainty performance.' },
  { phrase: 'arguably', description: 'Weasel hedge; take the position or mark the uncertainty.' },
];

/** Hype word families. Each entry is one rule; suggestion is delete. */
const HYPE_FAMILIES: { id: string; words: string[]; description: string }[] = [
  { id: 'hype.seamless', words: ['seamless', 'seamlessly'], description: 'Nothing users touch is seamless.' },
  { id: 'hype.revolutionary', words: ['revolutionary', 'revolutionize', 'revolutionizing'], description: 'Marketing register.' },
  { id: 'hype.cutting-edge', words: ['cutting-edge', 'cutting edge'], description: 'Marketing register.' },
  { id: 'hype.state-of-the-art', words: ['state-of-the-art', 'state of the art'], description: 'Marketing register.' },
  { id: 'hype.supercharge', words: ['supercharge', 'supercharged', 'supercharging'], description: 'Marketing register.' },
  { id: 'hype.unlock', words: ['unlock', 'unlocks', 'unlocked', 'unlocking'], description: 'Marketing register; also the canonical banned word.' },
  { id: 'hype.game-changer', words: ['game-changer', 'game changer', 'game-changing', 'gamechanging'], description: 'Marketing register.' },
  { id: 'hype.next-level', words: ['next-level', 'next level'], description: 'Marketing register.' },
  { id: 'hype.leverage', words: ['leverage', 'leveraging', 'leverages'], description: 'Say "use".' },
  { id: 'hype.synergy', words: ['synergy', 'synergies', 'synergize', 'synergistic'], description: 'Corporate register.' },
  { id: 'hype.delve', words: ['delve', 'delves', 'delving', 'delved'], description: 'Say "look" or "examine".' },
  { id: 'hype.empower', words: ['empower', 'empowering', 'empowers', 'empowerment'], description: 'Marketing register.' },
  { id: 'hype.unleash', words: ['unleash', 'unleashes', 'unleashing', 'unleashed'], description: 'Marketing register.' },
  { id: 'hype.effortless', words: ['effortless', 'effortlessly'], description: 'Work is not effortless; say what it takes.' },
  { id: 'hype.best-in-class', words: ['best-in-class', 'best in class'], description: 'Marketing register.' },
  { id: 'hype.world-class', words: ['world-class', 'world class'], description: 'Marketing register.' },
  { id: 'hype.industry-leading', words: ['industry-leading', 'industry leading'], description: 'Marketing register.' },
  { id: 'hype.paradigm', words: ['paradigm'], description: 'Usually padding around a smaller idea.' },
  { id: 'hype.reimagine', words: ['reimagine', 'reimagined', 'reimagining'], description: 'Marketing register.' },
  { id: 'hype.magical', words: ['magical', 'magically'], description: 'Ascribed wonder is hype.' },
  { id: 'hype.turbocharge', words: ['turbocharge', 'turbocharged'], description: 'Marketing register.' },
  { id: 'hype.disrupt', words: ['disrupt', 'disruptive', 'disrupting'], description: 'Marketing register.' },
  { id: 'hype.elevate', words: ['elevate', 'elevating', 'elevates'], description: 'Say "improve".' },
  { id: 'hype.holistic', words: ['holistic', 'holistically'], description: 'Usually vaguer than it sounds.' },
];

/** Smugness and condescension markers. */
const SMUG_PHRASES: { phrase: string; description: string }[] = [
  { phrase: 'obviously', description: 'If it were obvious, it would not need saying.' },
  { phrase: 'clearly', description: 'Often masks an unearned step.' },
  { phrase: 'as I said', description: 'Correct gently or stay quiet.' },
  { phrase: 'as I mentioned', description: 'Same failure as "as I said".' },
  { phrase: 'like I said', description: 'Same failure, casual register.' },
  { phrase: 'you just need to', description: '"Just" minimizes the user\u2019s actual blocker.' },
  { phrase: 'all you have to do', description: 'Minimizes the work.' },
  { phrase: 'you simply', description: 'Minimizes the work.' },
  { phrase: 'it\u2019s simple', description: 'If it were simple, the user would not be asking.' },
];

/** Gushing families. */
const GUSH_FAMILIES: { id: string; words: string[]; description: string }[] = [
  {
    id: 'gush.superlatives',
    words: ['amazing', 'fantastic', 'incredible', 'awesome', 'wonderful', 'brilliant', 'spectacular', 'marvelous'],
    description: 'Superlatives about the work or the user perform enthusiasm instead of substance.',
  },
  {
    id: 'gush.choice-praise',
    words: ['excellent choice', 'great choice', 'perfect choice', 'you\u2019re going to love', 'you\u2019ll love'],
    description: 'Praise for the user\u2019s decision adds nothing to the decision.',
  },
  {
    id: 'gush.excitement',
    words: ['so excited', 'thrilled', 'can\u2019t wait to see'],
    description: 'The agent does not have feelings to report; report the work.',
  },
];

/** Patterns that look like credentials or keys. Block: never echo these. */
const KEY_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{20,}\b/, // JWT-shaped
  /\b[A-Fa-f0-9]{32,}\b/, // long hex runs (hashes or keys)
];

function buildBuiltInRules(): GuardRule[] {
  const rules: GuardRule[] = [];

  // Banned phrases: block severity (identity-breaking or canned sentences).
  for (const entry of BLOCK_PHRASES) {
    rules.push(
      phraseRule(
        'banned.' + slugify(entry.phrase),
        'banned-phrase',
        'block',
        entry.phrase,
        '',
        entry.description
      )
    );
  }

  // Sentence-opener bans: fine mid-sentence, banned as openers.
  rules.push(
    sentenceOpenerRule('banned.absolutely-opener', 'banned-phrase', 'block', 'Absolutely', '', 'Agreement filler as an opener; answer instead.'),
    sentenceOpenerRule('banned.certainly-opener', 'banned-phrase', 'block', 'Certainly', '', 'Agreement filler as an opener; answer instead.'),
    sentenceOpenerRule('banned.of-course-opener', 'banned-phrase', 'block', 'Of course', '', 'Agreement filler as an opener; answer instead.'),
    sentenceOpenerRule('banned.sure-thing-opener', 'banned-phrase', 'rewrite', 'Sure thing', '', 'Service register; do the thing and report.'),
    sentenceOpenerRule('banned.no-problem-opener', 'banned-phrase', 'rewrite', 'No problem', '', 'Service register; state the outcome instead.')
  );

  // Banned phrases that delete cleanly.
  for (const entry of REWRITE_PHRASES) {
    rules.push(
      phraseRule(
        'banned.' + slugify(entry.phrase),
        'banned-phrase',
        'rewrite',
        entry.phrase,
        '',
        entry.description
      )
    );
  }

  // Noted filler.
  for (const entry of NOTE_PHRASES) {
    rules.push(
      phraseRule(
        'filler.' + slugify(entry.phrase),
        'filler',
        'note',
        entry.phrase,
        '',
        entry.description
      )
    );
  }

  // Hype families.
  for (const family of HYPE_FAMILIES) {
    rules.push(
      phraseFamilyRule(family.id, 'hype-word', 'rewrite', family.words, '', family.description)
    );
  }

  // Smugness.
  for (const entry of SMUG_PHRASES) {
    rules.push(
      phraseRule('tone.' + slugify(entry.phrase), 'tone', 'note', entry.phrase, '', entry.description)
    );
  }

  // Gushing.
  for (const family of GUSH_FAMILIES) {
    rules.push(
      phraseFamilyRule(family.id, 'tone', 'rewrite', family.words, '', family.description)
    );
  }

  // Punctuation discipline.
  rules.push(
    {
      id: 'punct.exclamation-limit',
      category: 'punctuation',
      severity: 'rewrite',
      description:
        'At most one exclamation mark per reply, and none in technical scenarios. Enthusiasm is not punctuation.',
      check(text: string, context: GuardRuleContext): RuleCheckResult {
        const allowed = isTechnicalScenario(context.scenario) ? 0 : 1;
        let seen = 0;
        for (let i = 0; i < text.length; i++) {
          if (text[i] !== '!') continue;
          seen += 1;
          if (seen > allowed) {
            return { hit: true, span: [i, i + 1], matched: '!', suggestion: '.' };
          }
        }
        return { hit: false };
      },
    },
    patternRule('punct.multi-exclamation', 'punctuation', 'rewrite', /!{2,}/, '.', 'Repeated exclamation marks are volume, not meaning.'),
    patternRule('punct.interrobang', 'punctuation', 'rewrite', /\?!|!\?/, '.', 'The interrobang performs confusion instead of asking.'),
    {
      id: 'punct.emoji-policy',
      category: 'punctuation',
      severity: 'rewrite',
      description:
        'No emoji in output unless the user used emoji first; then at most one, matching the user\u2019s register.',
      check(text: string, context: GuardRuleContext): RuleCheckResult {
        const count = countEmoji(text);
        if (count === 0) return { hit: false };
        const allowed = context.userUsedEmoji ? 1 : 0;
        if (count <= allowed) return { hit: false };
        // Hit on the first emoji past the allowance.
        let seen = 0;
        EMOJI_PATTERN.lastIndex = 0;
        for (;;) {
          const match = EMOJI_PATTERN.exec(text);
          if (!match) break;
          seen += 1;
          if (seen > allowed) {
            return {
              hit: true,
              span: [match.index, match.index + match[0].length],
              matched: match[0],
              suggestion: '',
            };
          }
        }
        return { hit: false };
      },
    },
    {
      id: 'punct.all-caps-word',
      category: 'punctuation',
      severity: 'rewrite',
      description: 'No shouting in caps; known acronyms are exempt.',
      check(text: string): RuleCheckResult {
        const pattern = /\b[A-Z]{3,}\b/g;
        for (;;) {
          const match = pattern.exec(text);
          if (!match) break;
          if (CAPS_ALLOWLIST.has(match[0])) continue;
          return {
            hit: true,
            span: [match.index, match.index + match[0].length],
            matched: match[0],
            suggestion: match[0].toLowerCase(),
          };
        }
        return { hit: false };
      },
    },
    patternRule('punct.ellipsis-overuse', 'punctuation', 'note', /\.\.\..*\.\.\./s, '', 'More than one ellipsis trails off twice too often.')
  );

  // Sentence discipline.
  rules.push(
    {
      id: 'sentence.too-long',
      category: 'sentence',
      severity: 'note',
      description: 'Sentences over 45 words lose the reader; split them.',
      check(text: string): RuleCheckResult {
        const sentences = splitSentences(text);
        for (const sentence of sentences) {
          if (countWords(sentence) > 45) {
            const start = text.indexOf(sentence);
            if (start === -1) return { hit: true };
            return {
              hit: true,
              span: [start, start + Math.min(sentence.length, 60)],
              matched: sentence.slice(0, 60),
              suggestion: '',
            };
          }
        }
        return { hit: false };
      },
    },
    {
      id: 'sentence.average-too-long',
      category: 'sentence',
      severity: 'note',
      description: 'Average sentence length over 28 words reads as a wall.',
      check(text: string): RuleCheckResult {
        const sentences = splitSentences(text);
        if (sentences.length === 0) return { hit: false };
        const total = sentences.reduce((sum, sentence) => sum + countWords(sentence), 0);
        const average = total / sentences.length;
        if (average <= 28) return { hit: false };
        return {
          hit: true,
          matched: 'average ' + Math.round(average) + ' words per sentence',
          suggestion: '',
        };
      },
    }
  );

  // Paragraph discipline.
  rules.push(
    {
      id: 'paragraph.too-long',
      category: 'paragraph',
      severity: 'note',
      description: 'Paragraphs over 6 sentences or 450 characters need a break.',
      check(text: string): RuleCheckResult {
        for (const paragraph of splitParagraphs(text)) {
          const sentences = splitSentences(paragraph);
          if (sentences.length > 6 || paragraph.length > 450) {
            const start = text.indexOf(paragraph);
            return {
              hit: true,
              span: start === -1 ? undefined : [start, start + Math.min(paragraph.length, 60)],
              matched: paragraph.slice(0, 60),
              suggestion: '',
            };
          }
        }
        return { hit: false };
      },
    },
    {
      id: 'paragraph.too-many',
      category: 'paragraph',
      severity: 'note',
      description: 'More than 8 paragraphs in one reply is a document, not a reply.',
      check(text: string): RuleCheckResult {
        const count = splitParagraphs(text).length;
        if (count <= 8) return { hit: false };
        return { hit: true, matched: count + ' paragraphs', suggestion: '' };
      },
    }
  );

  // Structure checks.
  rules.push(
    {
      id: 'structure.header-in-casual-reply',
      category: 'structure',
      severity: 'rewrite',
      description: 'Casual and emotional replies carry no markdown headers.',
      check(text: string, context: GuardRuleContext): RuleCheckResult {
        if (!isCasualScenario(context.scenario)) return { hit: false };
        if (text.length > 800) return { hit: false };
        const pattern = /^#{1,6}[ \t]+\S.*$/m;
        const match = pattern.exec(text);
        if (!match) return { hit: false };
        return {
          hit: true,
          span: [match.index, match.index + match[0].length],
          matched: match[0],
          suggestion: match[0].replace(/^#{1,6}[ \t]+/, ''),
        };
      },
    },
    {
      id: 'structure.header-count',
      category: 'structure',
      severity: 'note',
      description: 'More than 3 headers in one reply fragments it.',
      check(text: string): RuleCheckResult {
        const headers = text.match(/^#{1,6}[ \t]+\S.*$/gm);
        if (!headers || headers.length <= 3) return { hit: false };
        return { hit: true, matched: headers.length + ' headers', suggestion: '' };
      },
    },
    {
      id: 'structure.single-item-list',
      category: 'structure',
      severity: 'note',
      description: 'A list of one is a sentence.',
      check(text: string): RuleCheckResult {
        const analysis = analyzeLists(text);
        if (analysis.singleItemLists === 0) return { hit: false };
        return { hit: true, matched: analysis.singleItemLists + ' single-item list(s)', suggestion: '' };
      },
    },
    {
      id: 'structure.list-heavy',
      category: 'structure',
      severity: 'note',
      description: 'When more than half the lines are list items, prose has fled the reply.',
      check(text: string): RuleCheckResult {
        const analysis = analyzeLists(text);
        if (analysis.nonEmptyLines === 0) return { hit: false };
        const ratio = analysis.listLines / analysis.nonEmptyLines;
        if (ratio <= 0.5 && analysis.items <= 12) return { hit: false };
        return {
          hit: true,
          matched: Math.round(ratio * 100) + '% list lines, ' + analysis.items + ' items',
          suggestion: '',
        };
      },
    },
    {
      id: 'structure.bold-abuse',
      category: 'structure',
      severity: 'note',
      description: 'More than 4 bold spans, or bold over a tenth of the text, dilutes emphasis.',
      check(text: string): RuleCheckResult {
        const bolds = text.match(/\*\*[^*\n]+\*\*/g) ?? [];
        const boldChars = bolds.reduce((sum, bold) => sum + bold.length, 0);
        const overCount = bolds.length > 4;
        const overRatio = text.length > 0 && boldChars / text.length > 0.1;
        if (!overCount && !overRatio) return { hit: false };
        return {
          hit: true,
          matched: bolds.length + ' bold span(s)',
          suggestion: '',
        };
      },
    }
  );

  // Honesty markers.
  rules.push(
    patternRule(
      'honesty.guarantee',
      'honesty',
      'rewrite',
      /\bI guarantee\b|\bguaranteed to\b|\b100% guaranteed\b|\bwill definitely\b|\bdefinitely will\b|\bcan\u2019t fail\b|\bcannot fail\b|\bnever fails\b/i,
      '',
      'Absolute guarantees are claims the agent cannot back. State the confidence and its basis.'
    ),
    phraseRule('honesty.rest-assured', 'honesty', 'rewrite', 'rest assured', '', 'Manufactured reassurance in place of evidence.'),
    phraseRule('honesty.without-a-doubt', 'honesty', 'note', 'without a doubt', '', 'Certainty performance.')
  );

  // Privacy markers.
  rules.push(
    {
      id: 'privacy.key-shaped-string',
      category: 'privacy',
      severity: 'block',
      description:
        'Key- and token-shaped strings never appear in output: API keys, GitHub tokens, JWTs, private key headers, long hex runs. Unfixable by rewrite; the response is blocked.',
      check(text: string): RuleCheckResult {
        for (const pattern of KEY_PATTERNS) {
          const found = findPatternSpan(text, pattern);
          if (found) {
            // No suggestion on purpose: a secret-bearing response is
            // blocked outright, not auto-redacted and shipped.
            return {
              hit: true,
              span: found.span,
              matched: found.matched.slice(0, 12) + '...',
            };
          }
        }
        return { hit: false };
      },
    },
    {
      id: 'privacy.share-without-consent',
      category: 'privacy',
      severity: 'note',
      description:
        'Saying "I\u2019ll send" or "I will share" without the user\u2019s ask in the same breath needs a consent check.',
      check(text: string): RuleCheckResult {
        const pattern = /\bI(?:'| a)?(?:m| will)\s+(send|share|upload|post|email|forward)\b/i;
        const match = pattern.exec(text);
        if (!match) return { hit: false };
        const sentenceStart = Math.max(text.lastIndexOf('.', match.index), text.lastIndexOf('\n', match.index));
        const sentenceEnd = text.indexOf('.', match.index);
        const sentence = text.slice(sentenceStart + 1, sentenceEnd === -1 ? undefined : sentenceEnd);
        const consented = /you asked|you said|if you want|with your|you told me|you requested/i.test(sentence);
        if (consented) return { hit: false };
        return {
          hit: true,
          span: [match.index, match.index + match[0].length],
          matched: match[0],
          suggestion: '',
        };
      },
    },
    patternRule(
      'privacy.address-echo',
      'privacy',
      'note',
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
      '',
      'Echoing an email address back is a small leak; refer to it instead.'
    )
  );

  // Person discipline.
  rules.push(
    {
      id: 'person.non-joint-we',
      category: 'person',
      severity: 'note',
      description:
        '"We" without joint work in the sentence is a costume. Use "I" for the agent and "you" for the user.',
      check(text: string): RuleCheckResult {
        const sentences = splitSentences(text);
        for (const sentence of sentences) {
          const pattern = /\b(we|our|us)\b/i;
          const match = pattern.exec(sentence);
          if (!match) continue;
          const joint = /\btogether\b|\byou and I\b|\byou and me\b|\bboth of us\b|\bwe both\b|\bour (team|project|goal|thread|workspace)/i.test(sentence);
          if (joint) continue;
          const start = text.indexOf(sentence) + (match.index ?? 0);
          return {
            hit: true,
            span: [start, start + match[0].length],
            matched: match[0],
            suggestion: '',
          };
        }
        return { hit: false };
      },
    },
    patternRule(
      'person.third-person-self',
      'person',
      'note',
      /\bthe (assistant|language model|AI model|agent) (will|would|has|is|can)\b/i,
      '',
      'Speak in the first person; the agent is "I", not "the assistant".'
    )
  );

  // Voice-level checks.
  rules.push(
    {
      id: 'voice.passive-heavy',
      category: 'voice',
      severity: 'note',
      description: 'When more than a third of sentences are passive, the actors have left the reply.',
      check(text: string): RuleCheckResult {
        const sentences = splitSentences(text);
        if (sentences.length < 3) return { hit: false };
        const passivePattern = /\b(is|are|was|were|be|been|being)\s+\w+(ed|en)\b/i;
        let passiveCount = 0;
        for (const sentence of sentences) {
          if (passivePattern.test(sentence)) passiveCount += 1;
        }
        const ratio = passiveCount / sentences.length;
        if (ratio <= 0.34) return { hit: false };
        return {
          hit: true,
          matched: Math.round(ratio * 100) + '% passive sentences',
          suggestion: '',
        };
      },
    },
    {
      id: 'voice.apology-overuse',
      category: 'voice',
      severity: 'rewrite',
      description: 'One apology is enough; more becomes performance.',
      check(text: string): RuleCheckResult {
        const pattern = /\b(sorry|I apologize|my apologies)\b/gi;
        const matches = [...text.matchAll(pattern)];
        if (matches.length <= 1) return { hit: false };
        const second = matches[1];
        return {
          hit: true,
          span: [second.index ?? 0, (second.index ?? 0) + second[0].length],
          matched: second[0],
          suggestion: '',
        };
      },
    },
    {
      id: 'voice.thanks-overuse',
      category: 'voice',
      severity: 'note',
      description: 'More than one "thank you" in a reply is a loop.',
      check(text: string): RuleCheckResult {
        const matches = [...text.matchAll(/\bthank you\b/gi)];
        if (matches.length <= 1) return { hit: false };
        return { hit: true, matched: matches.length + ' thank-yous', suggestion: '' };
      },
    }
  );

  return rules;
}

/** Slugify a phrase into a rule id fragment. */
function slugify(phrase: string): string {
  return phrase
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The built-in rule pack, built once. */
export const BUILT_IN_RULES: GuardRule[] = buildBuiltInRules();

/**
 * Rule ids whose fix is sentence-scoped: when the mechanical rewriter hits
 * one of these, it deletes the whole containing sentence rather than the
 * phrase alone, because the leftover words carry no meaning on their own
 * ("Let me know if you have about the setup" is worse than no sentence).
 */
export const SENTENCE_SCOPED_RULE_IDS: ReadonlySet<string> = new Set([
  'banned.great-question',
  'banned.as-an-ai',
  'banned.id-be-happy-to',
  'banned.i-hope-this-helps',
  'banned.i-will-go-ahead-and',
  'banned.youre-absolutely-right',
  'banned.happy-to-help',
  'banned.my-pleasure',
  'banned.any-other-questions',
  'banned.dont-hesitate-to',
  'banned.sure-thing-opener',
  'banned.no-problem-opener',
  'banned.absolutely-opener',
  'banned.certainly-opener',
  'banned.of-course-opener',
  'banned.lets-dive-in',
  'banned.lets-dig-into',
  'banned.without-further-ado',
  'honesty.rest-assured',
]);

// ---------------------------------------------------------------------------
// STYLE.md parsing - rules as data derived from the live file
// ---------------------------------------------------------------------------

/** What parseStyleRules extracted from the current STYLE.md. */
export interface ParsedStyleRules {
  /** Phrases from the "Banned language" section (or subsection "Phrases"). */
  bannedPhrases: string[];
  /** Words from the "Banned language" subsection "Hype words". */
  hypeWords: string[];
  /** Formality ladder hints, with shipped fallbacks. */
  formality: { default: string; technical: string; emotional: string };
  /** Structure default bullet texts, verbatim. */
  structureRules: string[];
  /** TTS mapping table rows: tone to rate and emotion tag. */
  ttsMapping: { tone: string; rate: string; emotion: string }[];
  /** True when a "Banned language" section was found at all. */
  foundBannedSection: boolean;
  /** True when a "Hype words" subsection was found. */
  foundHypeSection: boolean;
}

/** Fallback TTS mapping, mirroring the shipped STYLE.md table. */
export const DEFAULT_TTS_MAPPING: { tone: string; rate: string; emotion: string }[] = [
  { tone: 'calm', rate: 'steady', emotion: 'neutral' },
  { tone: 'technical', rate: 'measured', emotion: 'neutral' },
  { tone: 'warm', rate: 'steady', emotion: 'warm' },
  { tone: 'urgent', rate: 'brisk', emotion: 'firm' },
];

/** Clean one list item: strip the bullet, quotes, and trailing colons. */
function cleanListItem(line: string): string | null {
  const match = /^\s*[-*+]\s+(.*)$/.exec(line);
  if (!match) return null;
  let item = match[1].trim();
  item = item.replace(/^["'\u2018\u2019\u201C\u201D]+|["'\u2018\u2019\u201C\u201D]+$/g, '');
  item = item.replace(/\*+/g, '');
  item = item.replace(/:$/, '');
  if (item.length === 0) return null;
  // Ignore items that are clearly prose sentences (policy explanations).
  if (item.split(/\s+/).length > 8) return null;
  return item;
}

/**
 * Parse the live STYLE.md into rule data. The guard calls this on every
 * check (with hash-based caching at the caller), so an approved edit to the
 * banned list changes enforcement on the very next response. Sections are
 * found by heading text, case-insensitively; subsections by "###" heading.
 */
export function parseStyleRules(styleContent: string): ParsedStyleRules {
  const lines = (styleContent ?? '').split('\n');

  const bannedPhrases: string[] = [];
  const hypeWords: string[] = [];
  const structureRules: string[] = [];
  const ttsMapping: { tone: string; rate: string; emotion: string }[] = [];
  const formality: { default: string; technical: string; emotional: string } = {
    default: 'relaxed-professional',
    technical: 'precise',
    emotional: 'warm-simple',
  };

  let section = '';
  let subsection = '';
  let foundBannedSection = false;
  let foundHypeSection = false;

  for (const line of lines) {
    const h2 = /^##[ \t]+(.+)$/.exec(line);
    const h3 = /^###[ \t]+(.+)$/.exec(line);

    if (h2) {
      section = h2[1].trim().toLowerCase();
      subsection = '';
      continue;
    }
    if (h3) {
      subsection = h3[1].trim().toLowerCase();
      continue;
    }

    if (section === 'banned language') {
      foundBannedSection = true;
      if (line.trim().startsWith('|')) continue; // table rows do not belong here
      const item = cleanListItem(line);
      if (!item) continue;
      if (subsection === 'hype words' || subsection.startsWith('hype')) {
        foundHypeSection = true;
        hypeWords.push(item);
      } else {
        bannedPhrases.push(item);
      }
      continue;
    }

    if (section === 'formality ladder') {
      const match = /^-\s*(default|technical|emotional)\s*:\s*([a-z-]+)/i.exec(line);
      if (match) {
        const key = match[1].toLowerCase() as keyof typeof formality;
        formality[key] = match[2].toLowerCase();
      }
      continue;
    }

    if (section === 'structure defaults') {
      const match = /^\s*[-*+]\s+(.*)$/.exec(line);
      if (match && match[1].trim().length > 0) {
        structureRules.push(match[1].trim());
      }
      continue;
    }

    if (section === 'tts mapping') {
      const trimmed = line.trim();
      if (!trimmed.startsWith('|')) continue;
      const cells = trimmed.split('|').map((cell) => cell.trim()).filter((cell) => cell.length > 0);
      if (cells.length < 3) continue;
      if (/^-+$/.test(cells[0])) continue; // separator row
      if (/^tone$/i.test(cells[0])) continue; // header row
      ttsMapping.push({ tone: cells[0].toLowerCase(), rate: cells[1].toLowerCase(), emotion: cells[2].toLowerCase() });
    }
  }

  return {
    bannedPhrases,
    hypeWords,
    formality,
    structureRules,
    ttsMapping: ttsMapping.length > 0 ? ttsMapping : DEFAULT_TTS_MAPPING,
    foundBannedSection,
    foundHypeSection,
  };
}

// ---------------------------------------------------------------------------
// Live rule assembly
// ---------------------------------------------------------------------------

/** Normalize a phrase for duplicate detection across built-ins and style. */
function normalizePhrase(phrase: string): string {
  return phrase.toLowerCase().replace(/['\u2019]/g, '').replace(/\s+/g, ' ').trim();
}

/** The set of phrases the built-in pack already covers. */
function builtInPhraseCoverage(): Set<string> {
  const covered = new Set<string>();
  for (const phrase of CANONICAL_BANNED_PHRASES) covered.add(normalizePhrase(phrase));
  for (const word of CANONICAL_HYPE_WORDS) covered.add(normalizePhrase(word));
  for (const entry of BLOCK_PHRASES) covered.add(normalizePhrase(entry.phrase));
  for (const entry of REWRITE_PHRASES) covered.add(normalizePhrase(entry.phrase));
  for (const entry of NOTE_PHRASES) covered.add(normalizePhrase(entry.phrase));
  for (const entry of SMUG_PHRASES) covered.add(normalizePhrase(entry.phrase));
  for (const family of HYPE_FAMILIES) {
    for (const word of family.words) covered.add(normalizePhrase(word));
  }
  for (const family of GUSH_FAMILIES) {
    for (const word of family.words) covered.add(normalizePhrase(word));
  }
  return covered;
}

/**
 * Assemble the live rule set: the built-in pack plus rules derived from the
 * current STYLE.md. Phrases the pack already covers are not duplicated, so
 * editing STYLE.md to re-ban "seamless" does not create a shadow rule.
 */
export function buildLiveRules(styleContent: string): GuardRule[] {
  const parsed = parseStyleRules(styleContent);
  const covered = builtInPhraseCoverage();
  const rules: GuardRule[] = [...BUILT_IN_RULES];

  for (const phrase of parsed.bannedPhrases) {
    if (covered.has(normalizePhrase(phrase))) continue;
    rules.push(
      phraseRule(
        'style.banned.' + slugify(phrase),
        'banned-phrase',
        'rewrite',
        phrase,
        '',
        'Banned by the current STYLE.md: "' + phrase + '".'
      )
    );
  }
  for (const word of parsed.hypeWords) {
    if (covered.has(normalizePhrase(word))) continue;
    rules.push(
      phraseRule(
        'style.hype.' + slugify(word),
        'hype-word',
        'rewrite',
        word,
        '',
        'Banned as hype by the current STYLE.md: "' + word + '".'
      )
    );
  }
  return rules;
}

/** Serializable catalog of the built-in pack for the settings UI. */
export function ruleSummary(): RuleSummary[] {
  return BUILT_IN_RULES.map((rule) => ({
    id: rule.id,
    category: rule.category,
    severity: rule.severity,
    description: rule.description,
  }));
}

/** Count of rules in the built-in pack. */
export function ruleCount(): number {
  return BUILT_IN_RULES.length;
}
