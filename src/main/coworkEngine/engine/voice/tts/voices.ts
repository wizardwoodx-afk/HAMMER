/**
 * TTS voice profiles and pronunciation lexicon.
 *
 * Profiles are frozen data: base prosody plus the clamps a render job must
 * respect, resolved by id with a safe fallback. The pronunciation lexicon
 * applies ordered word substitutions before markup parsing, skipping tag
 * spans so attributes are never rewritten. A version-number reader converts
 * tokens such as "v2.1" into speakable words.
 */
import { NEUTRAL_PROSODY, clamp, type LexiconEntry, type Prosody } from '../types';

/** A named prosody preset with explicit clamps. */
export interface VoiceProfile {
  readonly id: string;
  readonly displayName: string;
  readonly base: Prosody;
  readonly minRate: number;
  readonly maxRate: number;
  readonly minPitchSemitones: number;
  readonly maxPitchSemitones: number;
  readonly minVolumeDb: number;
  readonly maxVolumeDb: number;
  readonly tone: 'neutral' | 'calm' | 'energetic' | 'alert' | 'soft';
}

/** Built-in voice profiles. */
export const BUILTIN_VOICE_PROFILES: readonly VoiceProfile[] = Object.freeze([
  {
    id: 'voice.default',
    displayName: 'Default',
    base: NEUTRAL_PROSODY,
    minRate: 0.7,
    maxRate: 1.6,
    minPitchSemitones: -4,
    maxPitchSemitones: 4,
    minVolumeDb: -12,
    maxVolumeDb: 6,
    tone: 'neutral'
  },
  {
    id: 'voice.calm',
    displayName: 'Calm',
    base: { rate: 0.9, pitchSemitones: -1, volumeDb: -2 },
    minRate: 0.6,
    maxRate: 1.2,
    minPitchSemitones: -5,
    maxPitchSemitones: 2,
    minVolumeDb: -16,
    maxVolumeDb: 0,
    tone: 'calm'
  },
  {
    id: 'voice.alert',
    displayName: 'Alert',
    base: { rate: 1.15, pitchSemitones: 2, volumeDb: 3 },
    minRate: 0.9,
    maxRate: 2,
    minPitchSemitones: 0,
    maxPitchSemitones: 8,
    minVolumeDb: -6,
    maxVolumeDb: 10,
    tone: 'alert'
  },
  {
    id: 'voice.soft',
    displayName: 'Soft',
    base: { rate: 0.95, pitchSemitones: -2, volumeDb: -10 },
    minRate: 0.7,
    maxRate: 1.3,
    minPitchSemitones: -6,
    maxPitchSemitones: 2,
    minVolumeDb: -24,
    maxVolumeDb: -4,
    tone: 'soft'
  }
]);

/** Registry of voice profiles with prosody clamping. */
export class VoiceProfileRegistry {
  private readonly profiles = new Map<string, VoiceProfile>();

  /** Seed the registry with built-in profiles. */
  constructor(builtins: readonly VoiceProfile[] = BUILTIN_VOICE_PROFILES) {
    for (const profile of builtins) this.profiles.set(profile.id, profile);
  }

  /** Register or replace a custom profile. */
  register(profile: VoiceProfile): void {
    if (profile.id.trim().length === 0) throw new Error('VoiceProfile id must be non-empty');
    this.profiles.set(profile.id, profile);
  }

  /** Resolve a profile by id, falling back to the default. */
  resolve(id: string | null | undefined): VoiceProfile {
    if (id !== null && id !== undefined) {
      const found = this.profiles.get(id);
      if (found !== undefined) return found;
    }
    const fallback = this.profiles.get('voice.default');
    if (fallback !== undefined) return fallback;
    return BUILTIN_VOICE_PROFILES[0];
  }

  /** All registered profiles. */
  list(): readonly VoiceProfile[] {
    return [...this.profiles.values()];
  }

  /** Clamp a requested prosody into a profile's range. */
  resolveProsody(profile: VoiceProfile, requested: Prosody | null | undefined): Prosody {
    if (requested === null || requested === undefined) return profile.base;
    return {
      rate: clamp(requested.rate, profile.minRate, profile.maxRate),
      pitchSemitones: clamp(requested.pitchSemitones, profile.minPitchSemitones, profile.maxPitchSemitones),
      volumeDb: clamp(requested.volumeDb, profile.minVolumeDb, profile.maxVolumeDb)
    };
  }
}

/** Built-in pronunciation rules for common abbreviations and symbols. */
export const BUILTIN_LEXICON: readonly LexiconEntry[] = Object.freeze([
  { match: 'API', replacement: 'A P I', regex: true },
  { match: 'JSON', replacement: 'Jason', regex: true },
  { match: 'SQL', replacement: 'sequel', regex: true },
  { match: 'HTTP', replacement: 'H T T P', regex: true },
  { match: 'URL', replacement: 'U R L', regex: true },
  { match: 'CLI', replacement: 'C L I', regex: true },
  { match: 'TTS', replacement: 'text to speech', regex: true },
  { match: 'ASR', replacement: 'speech recognition', regex: true },
  { match: '&', replacement: ' and ' },
  { match: 'vs\\.?', replacement: 'versus', regex: true },
  { match: 'w/', replacement: 'with', regex: true },
  { match: 'approx\\.?', replacement: 'approximately', regex: true }
]);

/** Ordered word-substitution lexicon, applied before markup parsing. */
export class PronunciationLexicon {
  private readonly entries: LexiconEntry[] = [];
  private compiled: Array<{ source: RegExp; replacement: string }> = [];

  /** Seed the lexicon with built-in rules. */
  constructor(builtins: readonly LexiconEntry[] = BUILTIN_LEXICON) {
    for (const entry of builtins) this.register(entry);
  }

  /** Append a rule at the end of the ordered chain. */
  register(entry: LexiconEntry): void {
    this.entries.push(entry);
    this.compile();
  }

  /** Rebuild the compiled regex list. */
  private compile(): void {
    this.compiled = this.entries.map((entry) => {
      const flags = `g${entry.caseSensitive === true ? '' : 'i'}`;
      const source = entry.regex === true
        ? entry.match
        : entry.match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return { source: new RegExp(source, flags), replacement: entry.replacement };
    });
  }

  /** Apply all rules to speech text, skipping markup tag spans. */
  apply(text: string): string {
    if (this.compiled.length === 0 || !text.includes('<')) return this.applyAll(text);
    const segments = text.split(/(<[^>]*>)/);
    const out: string[] = [];
    for (const segment of segments) {
      if (segment.startsWith('<') && segment.endsWith('>')) out.push(segment);
      else out.push(this.applyAll(segment));
    }
    return out.join('');
  }

  /** Apply every compiled rule in order. */
  private applyAll(text: string): string {
    let out = text;
    for (const entry of this.compiled) out = out.replace(entry.source, entry.replacement);
    return out;
  }

  /** Number of registered rules. */
  get size(): number {
    return this.entries.length;
  }
}

/** Convert version-like tokens into speakable words. */
export function speakableVersions(text: string): string {
  let out = text.replace(/\bv(\d+(?:\.\d+)*)\b/gi, (_match, digits: string) => `version ${digitsToWords(digits)}`);
  out = out.replace(/\b(\d+\.\d+(?:\.\d+)*)\b/g, (_match, digits: string) => digitsToWords(digits));
  return out;
}

/** "2.3.0" -> "two point three point zero". */
function digitsToWords(digits: string): string {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  return digits
    .split('')
    .map((ch) => (ch === '.' ? 'point' : words[Number(ch)] ?? ch))
    .join(' ');
}
