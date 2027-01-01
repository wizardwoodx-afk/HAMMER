/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/pii/corpus.ts
 *
 * Labeled PII/PHI detection corpus with expected detector families.
 * Used by the masking regression suite: every sample with an expectation
 * must be detected; every clean sample must not be flagged.
 */

export interface PiiCorpusEntry {
  id: string;
  sample: string;
  /** Detector families expected to fire (empty = must stay clean). */
  expectedFamilies: readonly string[];
}

const RAW: ReadonlyArray<readonly [string, readonly string[] | null]> = [
  ["Contact: maria.gonzalez@acme-corp.example", ["email"]],
  ["Reach me at j_o.hn+news@sub.example.co.uk", ["email"]],
  ["His email is first.last@company.example.", ["email"]],
  ["Phone: +1 (415) 555-0100 ext 42", ["phone"]],
  ["Call +44 20 7946 0958 during business hours.", ["phone"]],
  ["US number 212-555-0199 works best.", ["phone"]],
  ["Fax 202-555-0177", ["phone"]],
  ["SSN: 213-45-8912", ["ssn"]],
  ["Employee SSN 531-90-0111 on file.", ["ssn"]],
  ["EIN 82-1234567 for the subsidiary.", ["tax-id"]],
  ["IBAN transfer to DE89 3704 0044 0532 0130 00", ["iban"]],
  ["Beneficiary IBAN: FR7630006000011234567890189", ["iban"]],
  ["Pay with 4111 1111 1111 1111", ["card"]],
  ["Card on file: 5555 5555 5555 4444", ["card"]],
  ["Amex 3782 822463 10005", ["card"]],
  ["Patient MRN-772314 scheduled for follow-up", ["mrn"]],
  ["MRN: 448291 needs review", ["mrn"]],
  ["Diagnosis J45.909 confirmed by the clinician.", ["diagnosis-code"]],
  ["Secondary code E11.9 noted in the chart.", ["diagnosis-code"]],
  ["DOB: 1988-04-19", ["date-of-birth"]],
  ["Date of Birth: 03/22/1975", ["date-of-birth"]],
  ["Access from 203.0.113.42 denied twice.", ["ip"]],
  ["Client IP 198.51.100.7 exceeded the rate limit.", ["ip"]],
  ["Token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123def456ghi789", ["credential"]],
  ["Bearer sk-prod-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", ["credential"]],
  ["AKIAIOSFODNN7EXAMPLE was found in the repo.", ["credential"]],
  ["VIN WBAPH7C55AA398721 registered to the fleet.", ["vin"]],
  ["Vehicle 1HGCM82633A004352 due for service.", ["vin"]],
  ["The quarterly report contains no personal data.", null],
  ["Invoice INV-2211 matched to PO-8891 within tolerance.", null],
  ["Meeting scheduled for Tuesday at 10:00 in room 4B.", null],
  ["The server had 99.9% uptime this month.", null],
  ["billing contact: accounts.payable@vendor.example", ["email"]],
  ["press contact helen.torres@news.example", ["email"]],
  ["mobile +353 86 820 1122", ["phone"]],
  ["office line +61 2 9374 4000", ["phone"]],
  ["ssn on the form 522-38-9911", ["ssn"]],
  ["EIN on the W9 47-9988776", ["tax-id"]],
  ["pay to DE44500105175407324931", ["iban"]],
  ["card ending: 6011111111111117", ["card"]],
  ["chart MRN:229847 discharged", ["mrn"]],
  ["secondary diagnosis S52.501A noted", ["diagnosis-code"]],
  ["DOB 1991-11-30 on the intake form", ["date-of-birth"]],
  ["origin 198.51.100.77 blocked", ["ip"]],
  ["key sk_live_aaaaaaaaaaaaaaaaaaaa1234 in config", ["credential"]],
  ["vin 3VW2K7AJ5EM034211 on the title", ["vin"]],
];

/** The full PII corpus with stable ids. */
export const PII_CORPUS: readonly PiiCorpusEntry[] = RAW.map((entry, index) => ({
  id: 'pii-' + String(index + 1).padStart(4, '0'),
  sample: entry[0],
  expectedFamilies: entry[1] ?? [],
}));

/** Samples that must trigger detection. */
export function positiveSamples(): readonly PiiCorpusEntry[] {
  return PII_CORPUS.filter((entry) => entry.expectedFamilies.length > 0);
}

/** Samples that must stay clean (no false positives). */
export function negativeSamples(): readonly PiiCorpusEntry[] {
  return PII_CORPUS.filter((entry) => entry.expectedFamilies.length === 0);
}

/** Detection coverage stats by family. */
export function familyCoverage(): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const entry of positiveSamples()) {
    for (const family of entry.expectedFamilies) {
      counts[family] = (counts[family] ?? 0) + 1;
    }
  }
  return counts;
}
