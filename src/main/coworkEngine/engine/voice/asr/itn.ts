/**
 * ASR transcript post-processing: inverse text normalization.
 *
 * Ordered, dictionary-driven string passes that make raw transcripts easier
 * for the grammar matcher and history search to consume: filler removal,
 * spoken times and durations, spoken numbers, ordinals, and sentence casing.
 * Every pass either leaves a span alone or rewrites it from a closed table;
 * passes are idempotent so replaying a processed transcript changes nothing.
 */

/** Units 0-19, the irregular core of the number system. */
const UNITS: Readonly<Record<string, number>> = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19
});

/** Tens 20-90, combined with units for compound numbers. */
const TENS: Readonly<Record<string, number>> = Object.freeze({
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
});

/** Scale multipliers recognized in compound numbers. */
const SCALES: Readonly<Record<string, number>> = Object.freeze({
  hundred: 100, thousand: 1000
});

/** Simple ordinal spellings. */
const ORDINALS: Readonly<Record<string, string>> = Object.freeze({
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th',
  sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th'
});

/** Duration unit words to their canonical singular form. */
const DURATION_UNITS: Readonly<Record<string, string>> = Object.freeze({
  second: 'second', seconds: 'second', sec: 'second', secs: 'second',
  minute: 'minute', minutes: 'minute', min: 'minute', mins: 'minute',
  hour: 'hour', hours: 'hour', hr: 'hour', hrs: 'hour',
  day: 'day', days: 'day', week: 'week', weeks: 'week'
});

/** Default filler words removed before number parsing. */
export const DEFAULT_FILLERS: readonly string[] = Object.freeze([
  'um', 'uh', 'erm', 'hmm', 'huh', 'er', 'ah'
]);

/** Escape regex metacharacters in a literal string. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Remove filler words at word boundaries. */
export function removeFillers(text: string, fillers: readonly string[] = DEFAULT_FILLERS): string {
  if (fillers.length === 0) return text;
  const pattern = new RegExp(`\\b(${fillers.map(escapeRegex).join('|')})\\b[,\\s]*`, 'gi');
  return text.replace(pattern, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** Parse a spoken number phrase into a number, or null when unrecognized. */
export function parseSpokenNumber(phrase: string): number | null {
  const words = phrase.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return null;

  const pointIndex = words.indexOf('point');
  if (pointIndex > 0) {
    const intValue = parseSimpleNumber(words.slice(0, pointIndex));
    const fracWords = words.slice(pointIndex + 1);
    const fracDigits = fracWords.every((w) => UNITS[w] !== undefined && UNITS[w] <= 9);
    if (intValue !== null && fracDigits && fracWords.length > 0) {
      const fracText = fracWords.map((w) => String(UNITS[w])).join('');
      return Number(`${intValue}.${fracText}`);
    }
    return null;
  }

  if (words.length === 2 && ['quarters', 'quarter', 'half', 'third', 'thirds'].includes(words[1])) {
    const numerator = UNITS[words[0]] ?? TENS[words[0]];
    if (numerator !== undefined) {
      const denominator = words[1] === 'half' ? 2 : words[1].startsWith('quarter') ? 4 : 3;
      return numerator / denominator;
    }
    return null;
  }

  return parseSimpleNumber(words);
}

/** Integer parsing over units, tens, and scales. */
function parseSimpleNumber(words: readonly string[]): number | null {
  let total = 0;
  let current = 0;
  let sawAny = false;
  for (const word of words) {
    const unit = UNITS[word];
    if (unit !== undefined) {
      current += unit;
      sawAny = true;
      continue;
    }
    const ten = TENS[word];
    if (ten !== undefined) {
      current += ten;
      sawAny = true;
      continue;
    }
    const scale = SCALES[word];
    if (scale !== undefined) {
      total += (current === 0 ? 1 : current) * scale;
      current = 0;
      sawAny = true;
      continue;
    }
    if (word === 'and') continue;
    return null;
  }
  if (!sawAny) return null;
  return total + current;
}

/** Canonical digit formatting: integers plain, decimals trimmed. */
function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(4)));
}

const NUMBER_WORD_ALTERNATION: string = [
  ...Object.keys(UNITS),
  ...Object.keys(TENS),
  ...Object.keys(SCALES),
  'point',
  'and'
].map(escapeRegex).join('|');

const NUMBER_RUN_PATTERN = new RegExp(
  `\\b(?:${NUMBER_WORD_ALTERNATION})(?:\\s+(?:${NUMBER_WORD_ALTERNATION}))*\\b`,
  'gi'
);

/** Rewrite standalone runs of number words as digits. */
export function convertNumbers(text: string): string {
  return text.replace(NUMBER_RUN_PATTERN, (match) => {
    const value = parseSpokenNumber(match);
    return value !== null ? formatNumber(value) : match;
  });
}

/** Rewrite simple spoken ordinals as digit-plus-suffix. */
export function convertOrdinals(text: string): string {
  return text.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi, (match) => {
    return ORDINALS[match.toLowerCase()] ?? match;
  });
}

/** Rewrite spoken clock times such as "three fifteen p m" or "seven o'clock". */
export function convertTimes(text: string): string {
  let out = text;
  out = out.replace(
    /\b(\w+)\s+(\w+)\s*(a\.?m\.?|p\.?m\.?)\b/gi,
    (match, hourWord: string, minuteWord: string, meridiem: string) => {
      const hour = UNITS[hourWord.toLowerCase()] ?? TENS[hourWord.toLowerCase()];
      const minute = parseSpokenNumber(minuteWord.toLowerCase());
      if (hour === undefined || minute === null || minute >= 60) return match;
      const marker = meridiem.toLowerCase().startsWith('p') ? 'PM' : 'AM';
      return `${hour}:${String(minute).padStart(2, '0')} ${marker}`;
    }
  );
  out = out.replace(/\b(\w+)\s+o['’]?clock\b/gi, (match, hourWord: string) => {
    const hour = UNITS[hourWord.toLowerCase()];
    return hour !== undefined && hour <= 24 ? `${hour}:00` : match;
  });
  return out;
}

/** Rewrite spoken durations attached to digits or single number words. */
export function convertDurations(text: string): string {
  return text.replace(
    /\b([\w.]+)\s+(second|seconds|sec|secs|minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks)\b/gi,
    (match, valueToken: string, unitToken: string) => {
      const value = parseSpokenNumber(valueToken.toLowerCase()) ??
        (Number.isFinite(Number(valueToken)) ? Number(valueToken) : null);
      if (value === null) return match;
      const canonical = DURATION_UNITS[unitToken.toLowerCase()] ?? unitToken.toLowerCase();
      return `${formatNumber(value)} ${canonical}`;
    }
  );
}

/** Capitalize sentence starts and guarantee terminal punctuation. */
export function applySentenceCasings(text: string): string {
  let out = text.trim();
  if (out.length === 0) return out;
  out = out.replace(/(^|[.!?]\s+)([a-z])/g, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
  out = out.replace(/\bi\b/g, 'I');
  out = out.replace(/\bi'm\b/gi, "I'm").replace(/\bi'll\b/gi, "I'll").replace(/\bi've\b/gi, "I've");
  if (!/[.!?]$/.test(out)) out = `${out}.`;
  return out;
}

/** Toggles for the post-processing passes. */
export interface PostProcessorConfig {
  readonly removeFillers: boolean;
  readonly fillers: readonly string[];
  readonly convertNumbers: boolean;
  readonly convertOrdinals: boolean;
  readonly convertTimes: boolean;
  readonly convertDurations: boolean;
  readonly fixCasing: boolean;
}

/** All passes enabled with default filler vocabulary. */
export const DEFAULT_POST_PROCESSOR_CONFIG: Readonly<PostProcessorConfig> = Object.freeze({
  removeFillers: true,
  fillers: DEFAULT_FILLERS,
  convertNumbers: true,
  convertOrdinals: true,
  convertTimes: true,
  convertDurations: true,
  fixCasing: true
});

/** Ordered transcript normalizer; no state, no I/O. */
export class TranscriptPostProcessor {
  private readonly config: PostProcessorConfig;

  /** Merge caller toggles over the defaults. */
  constructor(config: Partial<PostProcessorConfig> = {}) {
    this.config = { ...DEFAULT_POST_PROCESSOR_CONFIG, ...config };
  }

  /**
   * Apply all enabled passes. Order is load-bearing: fillers first, times
   * before numbers (the time parser wants spoken words), durations next,
   * then plain numbers, ordinals, and casing.
   */
  process(raw: string): string {
    let text = raw.trim();
    if (text.length === 0) return text;
    if (this.config.removeFillers) text = removeFillers(text, this.config.fillers);
    if (this.config.convertTimes) text = convertTimes(text);
    if (this.config.convertDurations) text = convertDurations(text);
    if (this.config.convertNumbers) text = convertNumbers(text);
    if (this.config.convertOrdinals) text = convertOrdinals(text);
    if (this.config.fixCasing) text = applySentenceCasings(text);
    return text;
  }

  /** Whether normalizing would change the input. */
  wouldChange(raw: string): boolean {
    return this.process(raw) !== raw;
  }
}
