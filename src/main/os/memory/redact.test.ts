/**
 * Redaction rule tests — the never-write classes, as pure functions before
 * the service layer ever gets involved: Luhn itself (canonical test
 * vectors), card detection through separator stripping, credential
 * assignment phrasing, government-id phrasing, IBAN shape, deterministic
 * first-reason ordering, and the benign strings that must pass (a 12-digit
 * number, short values after "secret is", talk ABOUT passports without
 * "number"). Reasons are asserted to the content-blind code — never a
 * fragment of the content.
 */

import { describe, expect, it } from "vitest";
import { luhn, redactCheck } from "./redact";

describe("luhn", () => {
  it("accepts the canonical Visa test number 4111111111111111", () => {
    expect(luhn("4111111111111111")).toBe(true);
  });

  it("accepts other classic Luhn vectors and rejects their tampered forms", () => {
    expect(luhn("79927398713")).toBe(true); // textbook Luhn example
    expect(luhn("4111111111111112")).toBe(false); // last digit bumped
    expect(luhn("79927398714")).toBe(false);
    expect(luhn("5500005555555559")).toBe(true); // Mastercard test number
  });

  it("rejects non-digit and degenerate input instead of throwing", () => {
    expect(luhn("")).toBe(false);
    expect(luhn("4111-1111-1111-1111")).toBe(false); // separators are not digits
    expect(luhn("4111111111111111x")).toBe(false);
  });
});

describe("redactCheck — card numbers", () => {
  it("rejects a raw Luhn-valid 16-digit card as card_number", () => {
    const verdict = redactCheck("Payment went through on the card 4111111111111111 yesterday");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe("card_number");
  });

  it("rejects card numbers after separator stripping (spaces and dashes)", () => {
    expect(redactCheck("card: 4111 1111 1111 1111")).toEqual({ ok: false, reason: "card_number" });
    expect(redactCheck("card: 4111-1111-1111-1111").reason).toBe("card_number");
  });

  it("lets Luhn-INVALID long digit runs and short numbers through", () => {
    // 16 digits but checksum-failing: not a card number.
    expect(redactCheck("invoice batch 4111111111111112 processed").ok).toBe(true);
    // 12 digits is below the 13–19 card range even when Luhn-valid.
    expect(redactCheck("callback id 411111111117").ok).toBe(true);
  });
});

describe("redactCheck — credentials", () => {
  it("rejects password/secret/api-key assignments as credential", () => {
    expect(redactCheck("my password is hunter2").reason).toBe("credential");
    expect(redactCheck("the api_key: 8f3a9d10c2b47e91").reason).toBe("credential");
    expect(redactCheck("secret=alphabetasoup").reason).toBe("credential");
    expect(redactCheck("The PIN: 4821").reason).toBe("credential");
    expect(redactCheck("token is dGhpc0lzVG9rZW4").reason).toBe("credential");
  });

  it("passes value-talk that merely mentions the keyword without a value", () => {
    expect(redactCheck("the secret is out").ok).toBe(true); // value too short
    expect(redactCheck("we rotate the api keys quarterly").ok).toBe(true); // no (is|:|=) assignment
    expect(redactCheck("their passwords are strong").ok).toBe(true); // "are" is not (is|:|=)
  });
});

describe("redactCheck — government ids", () => {
  it("rejects passport / SSN / Aadhaar / driver's licence number phrasing", () => {
    expect(redactCheck("His passport number is A8342215").reason).toBe("government_id");
    expect(redactCheck("SSN number 123-45-6789 on file").reason).toBe("government_id");
    expect(redactCheck("my Aadhaar number is 1234 5678 9012").reason).toBe("government_id");
    expect(redactCheck("renew my driver's licence number before June").reason).toBe(
      "government_id"
    );
    expect(redactCheck("the national id number changed").reason).toBe("government_id");
  });

  it("passes documents mentioned without a number", () => {
    expect(redactCheck("passport control was crowded this morning").ok).toBe(true);
    expect(redactCheck("she renewed her licence at the office").ok).toBe(true);
  });
});

describe("redactCheck — iban", () => {
  it("rejects IBAN-shaped strings as iban", () => {
    expect(redactCheck("IBAN DE89370400440532013000 for refunds").reason).toBe("iban");
    expect(redactCheck("wire to GB29NWKE60161331926819").ok).toBe(false);
    expect(redactCheck("wire to GB29NWKE60161331926819").reason).toBe("iban");
  });

  it("does not mistake lowercase or too-short fragments for IBANs", () => {
    expect(redactCheck("de8937040044053201").ok).toBe(true); // lowercase is not an IBAN shape
    expect(redactCheck("the DE89 3-digit code").ok).toBe(true); // too short after check digits
  });
});

describe("redactCheck — ordering and blindness", () => {
  it("reports one deterministic reason when several classes match (card first)", () => {
    const verdict = redactCheck("card 4111111111111111 and password is hunter2, iban DE89370400440532013000");
    expect(verdict.reason).toBe("card_number");
    // Credential would be next in the fixed order.
    expect(redactCheck("password is hunter2 with iban DE89370400440532013000").reason).toBe(
      "credential"
    );
  });

  it("never echoes content: every reason comes from the fixed code vocabulary", () => {
    const allowed = new Set(["card_number", "credential", "government_id", "iban", "empty_content"]);
    const verdict = redactCheck("my password is hunter2");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason !== undefined).toBe(true);
    expect(allowed.has(verdict.reason as string)).toBe(true);
  });

  it("accepts ordinary personal and work content", () => {
    expect(redactCheck("Priya likes lavender soap and jasmine tea").ok).toBe(true);
    expect(redactCheck("Invoice INV-2027-041 for the Acme retainer is due").ok).toBe(true);
  });
});
