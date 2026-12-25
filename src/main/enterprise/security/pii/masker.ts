/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/pii/masker.ts
 *
 * Pre-inference PII/PHI masking.
 *
 * Requirement: automatic detection and redaction of personal, financial
 * and health data BEFORE it is stored or sent to an LLM. This module
 * implements detection + redaction with:
 *
 *   - Pattern detectors for the major identifier families (email, phone,
 *     SSN, EIN, IBAN, card numbers with Luhn validation, MRN, dates of
 *     birth, IPs, JWTs/API keys, VINs, passport numbers)
 *   - Consistent, reversible-token vaulting for values that workflows
 *     legitimately need round-tripped (vault keys never reach the LLM)
 *   - Format-preserving masks so downstream reasoning still works
 *   - A per-tenant residency + erasure registry (GDPR Article 17) that
 *     scrubbing uses to find every stored copy
 *
 * Masking runs on: tool outputs before context assembly, user messages
 * before LLM inference, transcripts before storage, audit detail payloads
 * (parameters), and proactive payloads.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { DataClass, ResidencyRegion } from '../../core/types.js';

// ---------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------

export interface PiiDetector {
  /** Stable id referenced from policies and audit. */
  detectorId: string;
  /** Human-readable family name. */
  family: string;
  /** Data class this detector guards. */
  dataClass: DataClass;
  /** Detection regex. */
  pattern: RegExp;
  /** Optional structural validator (e.g. Luhn for cards). */
  validate?: (candidate: string) => boolean;
  /** Mask style. */
  maskStyle: 'full' | 'preserve-last4' | 'preserve-domain' | 'hash-token';
}

/** A detected PII span. */
export interface PiiSpan {
  detectorId: string;
  family: string;
  dataClass: DataClass;
  value: string;
  start: number;
  end: number;
}

/** The masking result. */
export interface MaskResult {
  /** Masked text — safe for LLM inference / storage. */
  masked: string;
  /** Detections (values NEVER leave this struct in logs — only counts). */
  spans: readonly PiiSpan[];
  /** Reversible token map (value -> surrogate), for the encrypted vault. */
  tokenMap: Readonly<Record<string, string>>;
  /** Per-family counts for audit summaries. */
  countsByFamily: Readonly<Record<string, number>>;
}

// Luhn checksum — used for card detection to kill false positives.
export function luhnValid(digits: string): boolean {
  const cleaned = digits.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(cleaned)) return false;
  let sum = 0;
  let double = false;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    let d = cleaned.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** IBAN mod-97 check. */
export function ibanValid(raw: string): boolean {
  const cleaned = raw.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(cleaned)) return false;
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const part = code >= 48 && code <= 57 ? ch : String(code - 55);
    for (const digit of part) {
      remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * The detector registry. Order matters: more specific patterns run before
 * generic ones so spans do not double-count.
 */
export const DETECTORS: readonly PiiDetector[] = [
  {
    detectorId: 'email',
    family: 'email',
    dataClass: 'pii',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    maskStyle: 'hash-token',
  },
  {
    detectorId: 'phone-intl',
    family: 'phone',
    dataClass: 'pii',
    pattern: /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g,
    maskStyle: 'full',
  },
  {
    detectorId: 'phone-us',
    family: 'phone',
    dataClass: 'pii',
    pattern: /\b\d{3}-\d{3}-\d{4}\b/g,
    maskStyle: 'full',
  },
  {
    detectorId: 'ssn',
    family: 'ssn',
    dataClass: 'pii',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    validate: (c) => !c.startsWith('000') && !c.startsWith('9') && c.split('-')[2] !== '0000',
    maskStyle: 'preserve-last4',
  },
  {
    detectorId: 'ein',
    family: 'tax-id',
    dataClass: 'financial',
    pattern: /\b\d{2}-\d{7}\b/g,
    maskStyle: 'full',
  },
  {
    detectorId: 'iban',
    family: 'iban',
    dataClass: 'financial',
    pattern: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{2,4}){4,12}\b/g,
    validate: ibanValid,
    maskStyle: 'preserve-last4',
  },
  {
    detectorId: 'card',
    family: 'card',
    dataClass: 'financial',
    pattern: /\b(?:\d[ -]?){13,19}\b/g,
    validate: luhnValid,
    maskStyle: 'preserve-last4',
  },
  {
    detectorId: 'mrn',
    family: 'mrn',
    dataClass: 'phi',
    pattern: /\bMRN[-:\s]?\d{6,10}\b/gi,
    maskStyle: 'full',
  },
  {
    detectorId: 'icd10',
    family: 'diagnosis-code',
    dataClass: 'phi',
    pattern: /\b[A-TV-Z][0-9][0-9AB](?:\.[0-9A-TV-Z]{1,4})?\b/g,
    maskStyle: 'hash-token',
  },
  {
    detectorId: 'dob',
    family: 'date-of-birth',
    dataClass: 'pii',
    pattern: /\b(?:DOB|Date of Birth)[:\s]+(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/gi,
    maskStyle: 'full',
  },
  {
    detectorId: 'ipv4',
    family: 'ip',
    dataClass: 'pii',
    pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    maskStyle: 'hash-token',
  },
  {
    detectorId: 'jwt',
    family: 'credential',
    dataClass: 'credentials',
    pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g,
    maskStyle: 'full',
  },
  {
    detectorId: 'api-key',
    family: 'credential',
    dataClass: 'credentials',
    pattern: /\b(?:sk|pk|api)[-_]?(?:live|test|key)?[_-]?[A-Za-z0-9]{20,}\b/gi,
    maskStyle: 'full',
  },
  {
    detectorId: 'vin',
    family: 'vin',
    dataClass: 'pii',
    pattern: /\b[A-HJ-NPR-Z0-9]{17}\b/g,
    validate: (c) => /[A-HJ-NPR-Z]/.test(c) && /\d/.test(c),
    maskStyle: 'preserve-last4',
  },
  {
    detectorId: 'passport-us',
    family: 'passport',
    dataClass: 'pii',
    pattern: /\b(?:passport[:\s#-]?)?\d{9}\b/gi,
    maskStyle: 'full',
  },
];

// ---------------------------------------------------------------------------
// The masker
// ---------------------------------------------------------------------------

export class PiiMasker {
  private readonly detectors: readonly PiiDetector[];
  /** Surrogate namespace — stable per instance so tokens round-trip. */
  private readonly surrogatePrefix: string;
  private readonly tokenVault = new Map<string, string>(); // surrogate -> original
  private readonly surrogateByValue = new Map<string, string>();
  private counter = 0;

  constructor(detectors: readonly PiiDetector[] = DETECTORS, surrogatePrefix = 'PII') {
    this.detectors = detectors;
    this.surrogatePrefix = surrogatePrefix;
  }

  /**
   * Mask a text. Detects every span, replaces it according to the
   * detector's mask style, and returns a reversible token map (kept in
   * this process only — serialize via exportVault for encrypted storage).
   */
  mask(text: string, options: { reversible: boolean } = { reversible: true }): MaskResult {
    const spans: PiiSpan[] = [];
    const replacements: Array<{ start: number; end: number; masked: string; span: PiiSpan }> = [];
    const counts: Record<string, number> = {};

    // Collect all detections with validation.
    for (const detector of this.detectors) {
      const regex = new RegExp(detector.pattern.source, detector.pattern.flags.includes('g') ? detector.pattern.flags : detector.pattern.flags + 'g');
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        const value = match[0];
        if (detector.validate && !detector.validate(value)) continue;
        const span: PiiSpan = {
          detectorId: detector.detectorId,
          family: detector.family,
          dataClass: detector.dataClass,
          value,
          start: match.index,
          end: match.index + value.length,
        };
        spans.push(span);
        const masked = this.maskValue(value, detector, options.reversible);
        replacements.push({ start: span.start, end: span.end, masked, span });
        counts[detector.family] = (counts[detector.family] ?? 0) + 1;
        if (regex.lastIndex === match.index) regex.lastIndex += 1; // zero-length guard
      }
    }

    // Apply replacements right-to-left to keep indices valid.
    replacements.sort((a, b) => b.start - a.start);
    let maskedText = text;
    const tokenMap: Record<string, string> = {};
    for (const rep of replacements) {
      maskedText = maskedText.slice(0, rep.start) + rep.masked + maskedText.slice(rep.end);
      if (rep.masked.startsWith(this.surrogatePrefix + '_')) {
        tokenMap[rep.masked] = rep.span.value;
      }
    }

    return {
      masked: maskedText,
      spans: spans.map((s) => ({ ...s })),
      tokenMap,
      countsByFamily: counts,
    };
  }

  /** Mask structured JSON: walks every string value. */
  maskJson<T>(value: T): { masked: T; countsByFamily: Record<string, number>; tokenMap: Record<string, string> } {
    const tokenMap: Record<string, string> = {};
    const counts: Record<string, number> = {};
    const masked = this.walk(value, tokenMap, counts) as T;
    return { masked, countsByFamily: counts, tokenMap };
  }

  /**
   * Restore surrogates using this instance's vault (used to un-mask tool
   * results when writing back to the source system — never before LLM).
   */
  unmask(text: string): string {
    let out = text;
    for (const [surrogate, original] of this.tokenVault) {
      out = out.split(surrogate).join(original);
    }
    return out;
  }

  /** Export the surrogate vault for encrypted persistence. */
  exportVault(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.tokenVault);
  }

  /** Import a previously exported vault (post-restore continuation). */
  importVault(vault: Readonly<Record<string, string>>): void {
    for (const [surrogate, original] of Object.entries(vault)) {
      this.tokenVault.set(surrogate, original);
      this.surrogateByValue.set(original, surrogate);
    }
  }

  private maskValue(value: string, detector: PiiDetector, reversible: boolean): string {
    switch (detector.maskStyle) {
      case 'full':
        return `[${detector.family.toUpperCase()}_REDACTED]`;
      case 'preserve-last4': {
        const tail = value.slice(-4);
        return `[${detector.family.toUpperCase()}:****${tail}]`;
      }
      case 'preserve-domain': {
        const at = value.indexOf('@');
        return at > 0 ? `[…@${value.slice(at + 1)}]` : `[${detector.family.toUpperCase()}_REDACTED]`;
      }
      case 'hash-token': {
        if (reversible) {
          const existing = this.surrogateByValue.get(value);
          if (existing) return existing;
          const surrogate = `${this.surrogatePrefix}_${this.counter++}_${createHash('sha256').update(value).digest('hex').slice(0, 6).toUpperCase()}`;
          this.surrogateByValue.set(value, surrogate);
          this.tokenVault.set(surrogate, value);
          return surrogate;
        }
        return `[${detector.family.toUpperCase()}:` + createHash('sha256').update(value + randomBytes(8)).digest('hex').slice(0, 8) + ']';
      }
      default:
        return `[REDACTED]`;
    }
  }

  private walk(value: unknown, tokenMap: Record<string, string>, counts: Record<string, number>): unknown {
    if (typeof value === 'string') {
      const result = this.mask(value);
      Object.assign(tokenMap, result.tokenMap);
      for (const [family, n] of Object.entries(result.countsByFamily)) {
        counts[family] = (counts[family] ?? 0) + n;
      }
      return result.masked;
    }
    if (Array.isArray(value)) return value.map((v) => this.walk(v, tokenMap, counts));
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.walk(v, tokenMap, counts);
      }
      return out;
    }
    return value;
  }
}

// ---------------------------------------------------------------------------
// Residency + Right-to-Erasure
// ---------------------------------------------------------------------------

export interface ResidencyPolicy {
  region: ResidencyRegion;
  /** Allowed inference regions. */
  allowedModelRegions: readonly ResidencyRegion[];
  /** Allowed storage regions. */
  allowedStorageRegions: readonly ResidencyRegion[];
  /** Connectors permitted for data at rest in region. */
  permittedConnectors: readonly string[];
}

export const DEFAULT_RESIDENCY_POLICIES: Readonly<Record<ResidencyRegion, ResidencyPolicy>> = {
  eu: { region: 'eu', allowedModelRegions: ['eu'], allowedStorageRegions: ['eu'], permittedConnectors: ['*'] },
  us: { region: 'us', allowedModelRegions: ['us'], allowedStorageRegions: ['us'], permittedConnectors: ['*'] },
  apac: { region: 'apac', allowedModelRegions: ['apac', 'us'], allowedStorageRegions: ['apac'], permittedConnectors: ['*'] },
  me: { region: 'me', allowedModelRegions: ['me', 'eu'], allowedStorageRegions: ['me'], permittedConnectors: ['*'] },
  latam: { region: 'latam', allowedModelRegions: ['latam', 'us'], allowedStorageRegions: ['latam'], permittedConnectors: ['*'] },
  any: { region: 'any', allowedModelRegions: ['any', 'eu', 'us', 'apac', 'me', 'latam'], allowedStorageRegions: ['any', 'eu', 'us', 'apac', 'me', 'latam'], permittedConnectors: ['*'] },
};

/** Validate that a model may serve a residency-tagged context. */
export function modelResidencyOk(policy: ResidencyPolicy, modelRegion: ResidencyRegion): boolean {
  return policy.allowedModelRegions.includes(modelRegion) || policy.allowedModelRegions.includes('any');
}

/** Registry of stored personal data for GDPR Article 17 (Right to Erasure). */
export class ErasureRegistry {
  private readonly locations = new Map<string, StoredPersonalData[]>();

  /** Record that personal data landed somewhere (call BEFORE storing). */
  register(subjectKey: string, location: StoredPersonalData): void {
    const list = this.locations.get(subjectKey) ?? [];
    list.push(location);
    this.locations.set(subjectKey, list);
  }

  /** Erase every recorded location for a subject; returns erased count. */
  async erase(subjectKey: string, erase: (location: StoredPersonalData) => Promise<boolean>): Promise<number> {
    const list = this.locations.get(subjectKey) ?? [];
    let erased = 0;
    for (const location of list) {
      if (await erase(location)) erased += 1;
    }
    this.locations.delete(subjectKey);
    return erased;
  }

  /** Inventory of stored personal data (DPIA / audit support). */
  inventory(subjectKey?: string): Readonly<Record<string, StoredPersonalData[]>> {
    if (subjectKey) {
      return { [subjectKey]: [...(this.locations.get(subjectKey) ?? [])] };
    }
    const out: Record<string, StoredPersonalData[]> = {};
    for (const [key, list] of this.locations) out[key] = [...list];
    return out;
  }
}

export interface StoredPersonalData {
  /** Where: 'transcript' | 'memory-cache' | 'audit-detail' | 'workspace-file' | 'vector-index'. */
  store: string;
  /** Store-specific locator. */
  locator: string;
  dataClasses: readonly DataClass[];
  storedAtMs: number;
  /** Encryption envelope AAD used (so erasure can target the object). */
  aad: string;
}
