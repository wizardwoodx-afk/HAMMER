/**
 * SelfImpulse OS — memory/redact
 *
 * The hard write rule: some classes of content NEVER enter memory, whatever
 * the model proposes and whatever the space is. This module is pure — it takes
 * the raw proposed content and answers one question: may it be written?
 *
 * Rejected classes (reasons are content-blind category codes — the answer
 * never echoes the offending content into logs, bus events or errors):
 *
 *   - "card_number"    13–19 digit runs (after stripping separators) that
 *                      pass the Luhn checksum — i.e. real-looking cards.
 *   - "credential"    passwords / PINs / API keys / tokens assigned to
 *                      something ("password is …", "api_key: …", "pin=…").
 *   - "government_id"  passport / Aadhaar / SSN / national ID / driver's
 *                      licence … "number" phrasing.
 *   - "iban"          IBAN-shaped strings (two letters, two check digits,
 *                      10–30 alphanumeric).
 *
 * False positives are tolerated by design (the user can rephrase); false
 * negatives are not (a stored card number is a compliance incident).
 */

/* ---------------------------------------------------------------- */
/* Luhn checksum                                                     */
/* ---------------------------------------------------------------- */

/**
 * Luhn checksum over a string of digits: from the rightmost digit, double
 * every second digit (subtract 9 when the doubling carries), sum, valid when
 * the total is a multiple of 10. Non-digit input or fewer than two digits is
 * never valid. Canonical test vector: 4111111111111111 → true.
 */
export function luhn(digits: string): boolean {
  if (typeof digits !== "string" || digits.length < 2) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const code = digits.charCodeAt(i) - 48;
    if (code < 0 || code > 9) return false;
    let value = double ? code * 2 : code;
    if (value > 9) value -= 9;
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/* ---------------------------------------------------------------- */
/* Detectors                                                         */
/* ---------------------------------------------------------------- */

/**
 * Card-number detector: strip separator characters (spaces, dashes, dots),
 * then look for 13–19 digit runs that survive Luhn. Stripping first is what
 * catches "4111 1111 1111 1111"-style formatting; Luhn is what keeps
 * arbitrary long numbers (timestamps, phone numbers) out of the net.
 */
function containsCardNumber(content: string): boolean {
  const squished = content.replace(/[\s.\-]+/g, "");
  const runs = squished.match(/\d{13,19}/g) ?? [];
  return runs.some((run) => luhn(run));
}

/** Credential assignment: "<keyword> (is|:|=) <4+ non-space chars>". */
const CREDENTIAL_RE =
  /\b(?:password|passwd|pwd|pin|passcode|secret|api[_-]?key|token)\s*(?:is|:|=)\s*\S{4,}/i;

/**
 * Government-id phrasing: the document word followed (within one sentence
 * fragment) by "number". The `[^.!?]{0,64}?` window tolerates forms like
 * "his passport, issued in Rome, number …" without matching across sentences.
 */
const GOVERNMENT_ID_RE =
  /\b(?:passport|aadhaar|ssn|national\s+id|driver'?s?\s+licen[cs]es?)\b[^.!?]{0,64}?\bnumber\b/i;

/** IBAN shape: two country letters, two check digits, 10–30 alphanumerics. */
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/;

/* ---------------------------------------------------------------- */
/* redactCheck                                                       */
/* ---------------------------------------------------------------- */

/** Content-blind rejection reasons (the full vocabulary). */
export type RedactRejectionReason =
  | "card_number"
  | "credential"
  | "government_id"
  | "iban"
  | "empty_content";

/** The verdict shape returned by `redactCheck` (and `MemoryService.redactCheck`). */
export interface RedactCheckResult {
  ok: boolean;
  reason?: RedactRejectionReason;
}

/**
 * May this content be written to memory at all? Order is fixed and
 * deliberate: card → credential → government id → IBAN, so a content with
 * several violations reports one deterministic reason. The reason is a
 * category code only — never a fragment of the content itself.
 */
export function redactCheck(content: string): { ok: boolean; reason?: string } {
  if (typeof content !== "string" || content.length === 0) {
    return { ok: false, reason: "empty_content" };
  }
  if (containsCardNumber(content)) return { ok: false, reason: "card_number" };
  if (CREDENTIAL_RE.test(content)) return { ok: false, reason: "credential" };
  if (GOVERNMENT_ID_RE.test(content)) return { ok: false, reason: "government_id" };
  if (IBAN_RE.test(content)) return { ok: false, reason: "iban" };
  return { ok: true };
}
