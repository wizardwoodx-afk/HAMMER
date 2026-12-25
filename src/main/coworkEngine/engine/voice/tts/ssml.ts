/**
 * TTS speech-markup parser.
 *
 * A deliberately small, safe subset of SSML: <speak>, <break>, <emphasis>,
 * and <prosody>. Unknown constructs degrade to literal text, malformed
 * markup never throws, and prosody is inherited down nested tags. Output is
 * an ordered span list ready for chunking.
 */
import { EMPHASIS_LEVELS, clamp, type EmphasisLevel, type Prosody, type ProsodySpan } from '../types';

/** Diagnostic produced by the parser instead of an exception. */
export interface MarkupWarning {
  readonly kind: 'unclosed-tag' | 'unknown-tag' | 'bad-attribute';
  readonly at: number;
  readonly detail: string;
}

/** Parser result with spans, warnings, and a markup-presence flag. */
export interface ParseOutcome {
  readonly spans: readonly ProsodySpan[];
  readonly warnings: readonly MarkupWarning[];
  readonly hadMarkup: boolean;
}

const RATE_PRESETS: Readonly<Record<string, number>> = Object.freeze({
  'x-slow': 0.6, slow: 0.8, medium: 1, fast: 1.35, 'x-fast': 1.8
});

const PITCH_PRESETS: Readonly<Record<string, number>> = Object.freeze({
  'x-low': -6, low: -3, medium: 0, high: 3, 'x-high': 6
});

const VOLUME_PRESETS: Readonly<Record<string, number>> = Object.freeze({
  silent: -60, 'x-soft': -12, soft: -6, medium: 0, loud: 6, 'x-loud': 12
});

/** Parse a rate attribute: preset, multiplier, or percent delta. */
export function parseRate(raw: string, inheritedRate: number): number | null {
  const text = raw.trim().toLowerCase();
  if (text in RATE_PRESETS) return RATE_PRESETS[text];
  if (/^\+?\d+(\.\d+)?$/.test(text)) {
    const value = Number(text);
    return value > 0.05 && value < 5 ? value : null;
  }
  const percent = text.match(/^([+-]?\d+(?:\.\d+)?)%$/);
  if (percent !== null) {
    const value = inheritedRate * (1 + Number(percent[1]) / 100);
    return value > 0.05 && value < 5 ? value : null;
  }
  return null;
}

/** Parse a pitch attribute: preset, semitone delta, or percent delta. */
export function parsePitchSemitones(raw: string, inherited: number): number | null {
  const text = raw.trim().toLowerCase();
  if (text in PITCH_PRESETS) return PITCH_PRESETS[text];
  const st = text.match(/^([+-]?\d+(?:\.\d+)?)\s*st$/);
  if (st !== null) {
    const value = inherited + Number(st[1]);
    return value >= -12 && value <= 12 ? value : null;
  }
  const percent = text.match(/^([+-]?\d+(?:\.\d+)?)%$/);
  if (percent !== null) {
    const value = inherited * (1 + Number(percent[1]) / 100);
    return value >= -12 && value <= 12 ? value : null;
  }
  return null;
}

/** Parse a volume attribute: preset, dB delta, or percent delta. */
export function parseVolumeDb(raw: string, inherited: number): number | null {
  const text = raw.trim().toLowerCase();
  if (text in VOLUME_PRESETS) return VOLUME_PRESETS[text];
  const db = text.match(/^([+-]?\d+(?:\.\d+)?)\s*d?b$/);
  if (db !== null) {
    const value = inherited + Number(db[1]);
    return value >= -60 && value <= 24 ? value : null;
  }
  const percent = text.match(/^([+-]?\d+(?:\.\d+)?)%$/);
  if (percent !== null) {
    const value = inherited * (1 + Number(percent[1]) / 100);
    return value >= -60 && value <= 24 ? value : null;
  }
  return null;
}

/** Parse a break duration or strength preset into millis. */
export function parseBreakMs(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  const strength: Record<string, number> = { weak: 120, moderate: 350, strong: 700 };
  if (text in strength) return strength[text];
  const seconds = text.match(/^(\d+(?:\.\d+)?)\s*s$/);
  if (seconds !== null) return Math.round(Number(seconds[1]) * 1000);
  const millis = text.match(/^(\d+(?:\.\d+)?)\s*ms?$/);
  if (millis !== null) return Math.round(Number(millis[1]));
  return null;
}

/** Parse an emphasis level, defaulting to moderate. */
export function parseEmphasisLevel(raw: string | null): EmphasisLevel {
  if (raw === null) return 'moderate';
  const text = raw.trim().toLowerCase();
  return EMPHASIS_LEVELS.find((level) => level === text) ?? 'moderate';
}

/** One lexical token of the markup scanner. */
type Token =
  | { readonly kind: 'text'; readonly text: string; readonly start: number; readonly end: number }
  | { readonly kind: 'open'; readonly tag: string; readonly attrs: Readonly<Record<string, string>>; readonly start: number; readonly end: number }
  | { readonly kind: 'close'; readonly tag: string; readonly start: number; readonly end: number }
  | { readonly kind: 'self-closed'; readonly tag: string; readonly attrs: Readonly<Record<string, string>>; readonly start: number; readonly end: number };

const KNOWN_TAGS: ReadonlySet<string> = new Set(['speak', 'break', 'emphasis', 'prosody']);
const SELF_CLOSING_TAGS: ReadonlySet<string> = new Set(['break']);

/** Scan raw markup into tokens, degrading unknown tags to text. */
function tokenize(raw: string): { tokens: Token[]; warnings: MarkupWarning[] } {
  const tokens: Token[] = [];
  const warnings: MarkupWarning[] = [];
  let textStart = 0;
  let i = 0;
  while (i < raw.length) {
    const lt = raw.indexOf('<', i);
    if (lt < 0) break;
    const gt = raw.indexOf('>', lt + 1);
    if (gt < 0) {
      warnings.push({ kind: 'unclosed-tag', at: lt, detail: 'tag without closing >' });
      break;
    }
    const inner = raw.slice(lt + 1, gt);
    if (textStart < lt) tokens.push({ kind: 'text', text: raw.slice(textStart, lt), start: textStart, end: lt });
    if (inner.startsWith('/')) {
      const tag = inner.slice(1).trim().toLowerCase();
      if (KNOWN_TAGS.has(tag)) tokens.push({ kind: 'close', tag, start: lt, end: gt + 1 });
      else {
        warnings.push({ kind: 'unknown-tag', at: lt, detail: `</${tag}>` });
        tokens.push({ kind: 'text', text: raw.slice(lt, gt + 1), start: lt, end: gt + 1 });
      }
    } else {
      const selfClosed = inner.endsWith('/');
      const body = selfClosed ? inner.slice(0, -1) : inner;
      const parsed = parseOpenTag(body);
      if (parsed === null) {
        warnings.push({ kind: 'bad-attribute', at: lt, detail: `<${body}>` });
        tokens.push({ kind: 'text', text: raw.slice(lt, gt + 1), start: lt, end: gt + 1 });
      } else if (!KNOWN_TAGS.has(parsed.tag)) {
        warnings.push({ kind: 'unknown-tag', at: lt, detail: `<${parsed.tag}>` });
        tokens.push({ kind: 'text', text: raw.slice(lt, gt + 1), start: lt, end: gt + 1 });
      } else if (selfClosed || SELF_CLOSING_TAGS.has(parsed.tag)) {
        tokens.push({ kind: 'self-closed', ...parsed, start: lt, end: gt + 1 });
      } else {
        tokens.push({ kind: 'open', ...parsed, start: lt, end: gt + 1 });
      }
    }
    i = gt + 1;
    textStart = i;
  }
  if (textStart < raw.length) tokens.push({ kind: 'text', text: raw.slice(textStart), start: textStart, end: raw.length });
  return { tokens, warnings };
}

/** Parse the inside of an open tag into a tag name and attributes. */
function parseOpenTag(body: string): { tag: string; attrs: Record<string, string> } | null {
  const match = body.match(/^\s*([a-zA-Z][a-zA-Z0-9-]*)\s*(.*)$/s);
  if (match === null) return null;
  const tag = match[1].toLowerCase();
  const attrs: Record<string, string> = {};
  const attrPattern = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = attrPattern.exec(match[2])) !== null) {
    attrs[attrMatch[1].toLowerCase()] = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
  }
  return { tag, attrs };
}

/** Parse speech markup into prosody-annotated spans. */
export function parseMarkup(raw: string, baseProsody: Prosody): ParseOutcome {
  const { tokens, warnings } = tokenize(raw);
  const spans: ProsodySpan[] = [];
  const prosodyStack: Prosody[] = [baseProsody];
  const emphasisStack: Array<EmphasisLevel | null> = [null];
  const openPositions: Array<{ tag: string; at: number }> = [];
  let pendingBreakMs = 0;

  const emitText = (text: string, start: number, end: number): void => {
    if (text.length === 0) return;
    spans.push({
      text: unescapeEntities(text),
      prosody: prosodyStack[prosodyStack.length - 1],
      emphasis: emphasisStack[emphasisStack.length - 1],
      breakBeforeMs: pendingBreakMs,
      sourceStart: start,
      sourceEnd: end
    });
    pendingBreakMs = 0;
  };

  for (const token of tokens) {
    switch (token.kind) {
      case 'text':
        emitText(token.text, token.start, token.end);
        break;
      case 'open': {
        openPositions.push({ tag: token.tag, at: token.start });
        if (token.tag === 'prosody') {
          const inherited = prosodyStack[prosodyStack.length - 1];
          const rateRaw = token.attrs['rate'];
          const pitchRaw = token.attrs['pitch'];
          const volumeRaw = token.attrs['volume'];
          const rate = rateRaw !== undefined ? parseRate(rateRaw, inherited.rate) : null;
          const pitch = pitchRaw !== undefined ? parsePitchSemitones(pitchRaw, inherited.pitchSemitones) : null;
          const volume = volumeRaw !== undefined ? parseVolumeDb(volumeRaw, inherited.volumeDb) : null;
          if (rateRaw !== undefined && rate === null) warnings.push({ kind: 'bad-attribute', at: token.start, detail: `rate="${rateRaw}"` });
          if (pitchRaw !== undefined && pitch === null) warnings.push({ kind: 'bad-attribute', at: token.start, detail: `pitch="${pitchRaw}"` });
          if (volumeRaw !== undefined && volume === null) warnings.push({ kind: 'bad-attribute', at: token.start, detail: `volume="${volumeRaw}"` });
          prosodyStack.push({
            rate: clamp(rate ?? inherited.rate, 0.25, 4),
            pitchSemitones: clamp(pitch ?? inherited.pitchSemitones, -12, 12),
            volumeDb: clamp(volume ?? inherited.volumeDb, -60, 24)
          });
        } else if (token.tag === 'emphasis') {
          emphasisStack.push(parseEmphasisLevel(token.attrs['level'] ?? null));
        }
        break;
      }
      case 'close': {
        if (token.tag === 'prosody') {
          if (prosodyStack.length > 1) prosodyStack.pop();
          else warnings.push({ kind: 'unclosed-tag', at: token.start, detail: '</prosody> without opener' });
        } else if (token.tag === 'emphasis') {
          if (emphasisStack.length > 1) emphasisStack.pop();
          else warnings.push({ kind: 'unclosed-tag', at: token.start, detail: '</emphasis> without opener' });
        }
        const openIndex = openPositions.findIndex((entry) => entry.tag === token.tag);
        if (openIndex >= 0) openPositions.splice(openIndex, 1);
        break;
      }
      case 'self-closed': {
        if (token.tag === 'break') {
          const raw = token.attrs['time'] ?? token.attrs['strength'] ?? 'moderate';
          const ms = parseBreakMs(raw);
          if (ms === null) warnings.push({ kind: 'bad-attribute', at: token.start, detail: `break time="${raw}"` });
          else pendingBreakMs += ms;
        }
        break;
      }
    }
  }
  for (const open of openPositions) {
    warnings.push({ kind: 'unclosed-tag', at: open.at, detail: `<${open.tag}> never closed` });
  }
  return {
    spans,
    warnings,
    hadMarkup: tokens.some((token) => token.kind !== 'text')
  };
}

/** Unescape the four XML entities relevant to speech text. */
function unescapeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Merge adjacent spans with identical prosody/emphasis and no break. */
export function mergeSpans(spans: readonly ProsodySpan[]): readonly ProsodySpan[] {
  const out: ProsodySpan[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (
      last !== undefined &&
      span.breakBeforeMs === 0 &&
      last.emphasis === span.emphasis &&
      last.prosody.rate === span.prosody.rate &&
      last.prosody.pitchSemitones === span.prosody.pitchSemitones &&
      last.prosody.volumeDb === span.prosody.volumeDb
    ) {
      out[out.length - 1] = { ...last, text: `${last.text}${span.text}`, sourceEnd: span.sourceEnd };
    } else {
      out.push(span);
    }
  }
  return out;
}

/** Total explicit break millis requested by a span list. */
export function totalBreakMs(spans: readonly ProsodySpan[]): number {
  return spans.reduce((acc, span) => acc + span.breakBeforeMs, 0);
}
