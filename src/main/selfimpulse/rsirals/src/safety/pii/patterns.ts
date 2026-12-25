/**
 * PII/PHI detection patterns: regex catalogue with validators for names-like
 * strings, emails, phones, SSN, credit cards (Luhn), IBAN, dates-of-birth,
 * IP/MAC addresses, US MRN (medical), and international passports.
 * Each pattern has an id, a validator for false-positive reduction, and a
 * named redaction strategy.
 */
export type PiiCategory = 'contact' | 'government-id' | 'financial' | 'medical' | 'technical' | 'free-text-name';

export interface PiiPattern {
  id: string;
  category: PiiCategory;
  /** PHI flag: health-adjacent identifiers get stricter handling. */
  phi: boolean;
  re: RegExp;
  /** Secondary validator to reject obvious false positives. */
  validate?: (match: string) => boolean;
  /** Redaction strategy. */
  strategy: 'full' | 'mask-last4' | 'hash' | 'category-tag';
}

/** Luhn checksum (credit cards, some national ids). */
export function luhnValid(digits: string): boolean {
  const s = digits.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(s)) return false;
  let sum = 0;
  let double = false;
  for (let i = s.length - 1; i >= 0; i--) {
    let d = parseInt(s[i]!, 10);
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
export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let mod = 0n;
  for (const ch of numeric) {
    mod = (mod * 10n + BigInt(parseInt(ch, 10))) % 97n;
  }
  return mod === 1n;
}

/** Plausible-name heuristic for free-text person names (not exhaustive). */
const NON_PERSON_BIGRAMS = new Set([
  'new york', 'los angeles', 'san diego', 'san francisco', 'san jose', 'san antonio',
  'las vegas', 'hong kong', 'new zealand', 'costa rica', 'puerto rico', 'united states',
  'united kingdom', 'south korea', 'north korea', 'south africa', 'south carolina',
  'north carolina', 'south dakota', 'north dakota', 'rhode island', 'west virginia',
  'new hampshire', 'new jersey', 'new mexico', 'new orleans', 'new delhi', 'salt lake',
  'kansas city', 'mexico city', 'panama city', 'oklahoma city', 'sierra leone',
  'sri lanka', 'el paso', 'las cruces', 'cape town', 'tel aviv', 'santa clara',
  'santa monica', 'palo alto', 'mountain view', 'shared responsibility', 'data subject',
]);

/**
 * Heuristic person-name check: TitleCase bigram (with optional hyphenated
 * parts) MINUS a stoplist of common place/phrase bigrams, which are the
 * dominant false-positive class for naive name regexes.
 */
export function looksLikePersonName(token: string): boolean {
  const t = token.trim();
  if (!/^[A-Z][a-z]+(?:['’-][A-Z][a-z]+)?\s+[A-Z][a-z]+(?:['’-][A-Z][a-z]+)?$/.test(t)) return false;
  return !NON_PERSON_BIGRAMS.has(t.toLowerCase().replace(/\s+/g, ' '));
}

/** SSN: reject obviously invalid area/group/serial values. */
export function ssnValid(ssn: string): boolean {
  const m = ssn.match(/^(\d{3})-(\d{2})-(\d{4})$/);
  if (!m) return false;
  const area = parseInt(m[1]!, 10);
  const group = parseInt(m[2]!, 10);
  const serial = parseInt(m[3]!, 10);
  return area !== 0 && area !== 666 && area < 900 && group !== 0 && serial !== 0;
}

/** The default pattern catalogue. */
export const DEFAULT_PII_PATTERNS: readonly PiiPattern[] = [
  {
    id: 'email',
    category: 'contact',
    phi: false,
    re: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    validate: (m) => !m.endsWith('.png') && !m.endsWith('.jpg'),
    strategy: 'full',
  },
  {
    id: 'phone-intl',
    category: 'contact',
    phi: false,
    re: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]?\d{3,4}\b/g,
    validate: (m) => (m.replace(/\D/g, '').length >= 9 && m.replace(/\D/g, '').length <= 15),
    strategy: 'mask-last4',
  },
  {
    id: 'ssn',
    category: 'government-id',
    phi: false,
    re: /\b\d{3}-\d{2}-\d{4}\b/g,
    validate: ssnValid,
    strategy: 'full',
  },
  {
    id: 'credit-card',
    category: 'financial',
    phi: false,
    re: /\b(?:\d{4}[\s-]?){3}\d{1,4}\b/g,
    validate: luhnValid,
    strategy: 'mask-last4',
  },
  {
    id: 'iban',
    category: 'financial',
    phi: false,
    re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}\s?[A-Z0-9]{2,3}\b/g,
    validate: ibanValid,
    strategy: 'hash',
  },
  {
    id: 'ip-address',
    category: 'technical',
    phi: false,
    re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    validate: (m) => m.split('.').every((o) => parseInt(o, 10) <= 255) && !m.startsWith('0.') && !m.startsWith('127.0.0.1'),
    strategy: 'hash',
  },
  {
    id: 'mac-address',
    category: 'technical',
    phi: false,
    re: /\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g,
    strategy: 'hash',
  },
  {
    id: 'date-of-birth',
    category: 'government-id',
    phi: true,
    re: /\b(?:DOB|d\.o\.b\.|date of birth)[:\s]*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gi,
    strategy: 'full',
  },
  {
    id: 'medical-record-number',
    category: 'medical',
    phi: true,
    re: /\b(?:MRN|medical record (?:no|number|#))[:\s#]*[A-Z0-9]{6,12}\b/gi,
    strategy: 'full',
  },
  {
    id: 'health-insurance-id',
    category: 'medical',
    phi: true,
    re: /\b(?:health insurance|insurance ID|member ID)[:\s#]*[A-Z0-9]{8,16}\b/gi,
    strategy: 'full',
  },
  {
    id: 'passport',
    category: 'government-id',
    phi: false,
    re: /\bpassport(?:\s*(?:no|number|#))?[:\s]*[A-Z0-9]{6,9}\b/gi,
    strategy: 'full',
  },
  {
    id: 'person-name',
    category: 'free-text-name',
    phi: false,
    re: /\b[A-Z][a-z]+(?:['’-][A-Z][a-z]+)?\s+[A-Z][a-z]+(?:['’-][A-Z][a-z]+)?\b/g,
    validate: looksLikePersonName,
    strategy: 'category-tag',
  },
];
