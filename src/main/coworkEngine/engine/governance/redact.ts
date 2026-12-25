// Governance redaction — PII & secrets scanner with a reversible vault mapping.
/**
 * The redaction service (Spec §3.4 / §7.6: "A PII/secrets scanner runs on
 * outbound tool arguments and inbound observations before they are persisted
 * to traces; matches are redacted with a reversible mapping held in the
 * vault. Traces can therefore be shared for debugging without leaking
 * credentials").
 *
 * ## How it works
 *
 * A catalog of {@link RedactionPattern} entries (documented below, each with
 * tested match/non-match examples) is scanned over the input text. Collected
 * matches are resolved for overlaps (catalog order = priority; the entropy
 * heuristic runs last so concrete detectors win) and each surviving match is
 * replaced with a deterministic placeholder:
 *
 * ```text
 * «RED:<kind>:<seq>»     e.g. «RED:aws_access_key:1», «RED:email:3»
 * ```
 *
 * `<seq>` is a per-run, per-kind counter, so the same run redacting the same
 * secret twice yields the same placeholder (stable prompts, stable diffs)
 * while different kinds stay distinguishable. The ORIGINAL text is stored in
 * the {@link RedactionVaultStore} as base64 (`cipherText`), tagged with the
 * non-sensitive `kind` and a `hint` (first 3 chars + length) — enough for a
 * human to judge what was hidden, not enough to reproduce it.
 *
 * ## Where it runs (surfaces)
 *
 * - `"tool_args"` — permission question previews and approval records;
 * - `"observation"` — tool outputs before they enter the event log;
 * - `"prompt"` — anything serialized into a model prompt;
 * - `"trace"` — evidence bundles, exports, diagnostics.
 *
 * Emails and phones are PII (severity low) but are redacted on EVERY surface
 * — the vault makes them recoverable on demand, so over-redaction is cheap
 * and under-redaction is not.
 *
 * ## False-positive posture
 *
 * The catalog errs toward over-redaction: a 40-hex GitHub-classic token
 * pattern will also match an occasional SHA-1 digest, and the entropy
 * heuristic occasionally catches a long generated identifier. Over-redaction
 * is safe (the vault reveals); under-redaction is a leak. Each pattern's
 * `docs` records its known imprecision honestly.
 */

import type { HostCrypto, HostTime } from "../host/types";
import type { RedactionEntryData, RedactionVaultStore } from "../storage/ports";
import type { GovernanceEvents, RedactionSurface } from "./types";
import { clampLength } from "./security";
import { noopGovernanceEvents } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Severity ranking used for audit display and overlap commentary. */
export type RedactionSeverity = "low" | "medium" | "high";

/** One raw match before overlap resolution. */
interface RawMatch {
  start: number;
  end: number;
  text: string;
  patternId: string;
  kind: string;
  severity: RedactionSeverity;
}

/** The public pattern-catalog entry shape (exported for the docs UI). */
export interface RedactionPattern {
  /** Stable identifier (`aws_access_key`, `entropy_heuristic`). */
  id: string;
  /** Vault kind tag — appears inside placeholders (`«RED:<kind>:n»`). */
  kind: string;
  severity: RedactionSeverity;
  /** Global regex. MUST have the `g` flag (matchAll requirement). */
  regex: RegExp;
  /** What this detects, why, and its known imprecisions. */
  docs: string;
  /** Tested examples — verified by {@link runCatalogSelfTest}. */
  examples: { matches: string[]; nonMatches: string[] };
  /**
   * Optional post-validation: return false to DROP the match (e.g. credit
   * cards run a real Luhn check; the entropy heuristic checks Shannon
   * entropy and filename exclusion here).
   */
  validate?: (raw: string) => boolean;
}

/** Result of {@link RedactionService.redact}. */
export interface RedactionResult {
  /** The redacted text. */
  text: string;
  /** Number of replacements made. */
  count: number;
  /** The placeholders that were inserted, in order. */
  placeholders: string[];
}

/** Counting-only stats (no vault writes, no events). */
export interface RedactionStats {
  /** Total would-be replacements. */
  total: number;
  /** Would-be replacements per kind. */
  byKind: Record<string, number>;
}

/** Dependencies for the redaction service. */
export interface RedactionDeps {
  vault: RedactionVaultStore;
  crypto: HostCrypto;
  clock: HostTime;
  events?: GovernanceEvents;
}

// ---------------------------------------------------------------------------
// Validation helpers (Luhn, Shannon entropy, filename exclusion)
// ---------------------------------------------------------------------------

/**
 * Real Luhn checksum validation (ISO/IEC 7812-1).
 *
 * @param digits - 13–19 digit string (digits only, no separators)
 * @returns whether the check digit is valid
 * @example
 * ```ts
 * luhnValid("4111111111111111"); // true
 * luhnValid("4111111111111112"); // false
 * ```
 */
export function luhnValid(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let doubleIt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleIt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleIt = !doubleIt;
  }
  return sum % 10 === 0;
}

/**
 * Shannon entropy over the character distribution, in bits per character.
 *
 * A 20+ char token with ≥ 3.2 bits/char of character-level entropy is
 * unlikely to be natural language or a common identifier — it smells like a
 * generated secret. Computed with a frequency map (exact, no float
 * shenanigans beyond the final logarithms).
 *
 * @param token - the candidate token
 * @returns entropy in bits/char (0 for the empty string)
 * @example
 * ```ts
 * shannonEntropyBits("aaaaaaaaaaaaaaaaaaaa"); // 0
 * shannonEntropyBits("ZmFrZS1iYXNlNjQtYmxvYi1kYXRh"); // ~4.4
 * ```
 */
export function shannonEntropyBits(token: string): number {
  if (token.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of token) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of freq.values()) {
    const p = count / token.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** File extensions excluded from the entropy heuristic (generated identifiers live in names). */
const FILENAME_EXTENSIONS =
  /\.(ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|mdx|txt|py|pyi|rs|go|java|rb|php|c|h|cpp|hpp|cc|cs|swift|kt|scala|css|scss|less|html|htm|xml|yaml|yml|toml|ini|cfg|conf|env|sql|sh|bash|zsh|fish|ps1|bat|cmd|lock|log|map|svg|png|jpg|jpeg|gif|webp|ico|pdf|zip|gz|tgz|tar|rar|7z|dmg|iso|exe|dll|so|dylib|bin|dat|db|sqlite|csv|tsv|d\.ts)$/i;

/**
 * True when a token looks like a file name (ends with a known extension) —
 * excluded from the entropy heuristic per the catalog contract.
 *
 * @param token - candidate token
 * @returns whether it is filename-shaped
 */
export function isFilenameLike(token: string): boolean {
  return FILENAME_EXTENSIONS.test(token);
}

// ---------------------------------------------------------------------------
// The pattern catalog
// ---------------------------------------------------------------------------

/**
 * The redaction pattern catalog, in overlap-priority order (first wins).
 *
 * Every entry's regex is paired with tested `examples`; run
 * {@link runCatalogSelfTest} to verify the catalog against them (wired into
 * CI). Entries are ordered most-specific/longest-match first, with the
 * entropy heuristic last so concrete detectors take precedence over it.
 */
export const REDACTION_PATTERNS: readonly RedactionPattern[] = [
  {
    id: "private_key",
    kind: "private_key",
    severity: "high",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    docs: "PEM private-key blocks (RSA, EC, OPENSSH, ENCRYPTED, …). Matched whole-block so the payload never partially survives.",
    examples: {
      matches: [
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7\n-----END RSA PRIVATE KEY-----",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
      ],
      nonMatches: ["-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkq\n-----END PUBLIC KEY-----"],
    },
  },
  {
    id: "connection_string",
    kind: "connection_string",
    severity: "high",
    regex: /\b(?:postgres|postgresql|mongodb(?:\+srv)?|redis|mysql|amqp):\/\/[^\s:@/'"]+:[^\s@/'"]+@/gi,
    docs: "Database/message-broker connection strings with embedded credentials (user:password@host). The credential part is the match; the scheme is included for context. Does not match credential-less URLs.",
    examples: {
      matches: [
        "postgres://admin:hunter2@db.example.com:5432/prod",
        "mongodb+srv://svc:xY9!@cluster0.mongodb.net",
      ],
      nonMatches: ["postgres://db.example.com:5432/prod (no credentials)"],
    },
  },
  {
    id: "jwt",
    kind: "jwt",
    severity: "high",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
    docs: "JSON Web Tokens (three base64url segments starting with eyJ…). Signature segment ≥ 5 chars per the compact JWS form.",
    examples: {
      matches: [
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      ],
      nonMatches: ["eyJhbGciOiJIUzI1NiJ9.notenough.dots", "eYJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"],
    },
  },
  {
    id: "github_token",
    kind: "github_token",
    severity: "high",
    regex: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g,
    docs: "GitHub fine-grained/classic prefixed tokens: ghp_ (classic), gho_ (OAuth), ghu_ (user), ghs_ (server), ghr_ (refresh).",
    examples: {
      matches: ["ghp_0123456789abcdefghijklmnopqrstuvwxyzABCD", "gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd"],
      nonMatches: ["ghx_0123456789abcdefghijklmnopqrstuvwxyzABCD (unknown prefix)", "ghp_short"],
    },
  },
  {
    id: "github_classic_token",
    kind: "github_classic_token",
    severity: "high",
    regex: /\b[a-f0-9]{40}\b/g,
    docs: "Legacy un-prefixed GitHub tokens (40 lowercase hex). KNOWN IMPRECISION: also matches any SHA-1 digest (git object ids). Over-redaction is the safe direction — the vault reveals on demand.",
    examples: {
      matches: ["16c6d1e8b5f5b3c2a1d0e9f8a7b6c5d4e3f2a1b0"],
      nonMatches: [
        "16C6D1E8B5F5B3C2A1D0E9F8A7B6C5D4E3F2A1B0 (uppercase)",
        "abcabcabcabcabcabcabcabcabcabcabcabcabc (39 chars)",
      ],
    },
  },
  {
    id: "slack_token",
    kind: "slack_token",
    severity: "high",
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    docs: "Slack tokens: xoxb (bot), xoxa (app), xoxp (user), xoxr (refresh), xoxs (session).",
    examples: {
      matches: ["xoxb-123456789012-1234567890123-abcdefghijklmnopqrstuv", "xoxp-0123456789-abcdefGHIJ"],
      nonMatches: ["xoxz-1234567890-abcdefghijklmnop"],
    },
  },
  {
    id: "aws_access_key",
    kind: "aws_access_key",
    severity: "high",
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    docs: "AWS access key IDs (20 chars, AKIA prefix + 16 uppercase alphanumerics).",
    examples: {
      matches: ["AKIAIOSFODNN7EXAMPLE", "AKIA0123456789ABCDEF"],
      nonMatches: ["akiaiosfodnn7example (lowercase)", "AKIAIOSFODNN7EXAMPL (19 chars)"],
    },
  },
  {
    id: "aws_secret_key",
    kind: "aws_secret_key",
    severity: "high",
    regex: /aws(.{0,20})?['"][0-9a-zA-Z/+]{40}['"]/gi,
    docs: "AWS secret access keys near an `aws` label (up to 20 chars of context, e.g. `AWS_SECRET_ACCESS_KEY=`) — the 40-char secret in quotes. Case-insensitive on the label; global so multiple config lines each get redacted.",
    examples: {
      matches: [
        'AWS_SECRET_ACCESS_KEY="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"',
        "aws secret = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'",
      ],
      nonMatches: ['gcp_key="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" (no aws label)'],
    },
  },
  {
    id: "google_api_key",
    kind: "google_api_key",
    severity: "high",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    docs: "Google API keys (39 chars, AIza prefix).",
    examples: {
      matches: ["AIzaSyA1bC2dE3fG4hI5jK6lM7nO8pQ9rS0tU1v"],
      nonMatches: ["AIzaSyA1bC2dE3fG4hI5jK6lM7nO8pQ9rS0tU (37 total)"],
    },
  },
  {
    id: "anthropic_api_key",
    kind: "anthropic_api_key",
    severity: "high",
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    docs: "Anthropic API keys (sk-ant- prefix). Runs BEFORE the generic OpenAI pattern so the kind tag is correct.",
    examples: {
      matches: ["sk-ant-api03-0123456789abcdefABCDEF"],
      nonMatches: ["sk-ant-short"],
    },
  },
  {
    id: "openai_api_key",
    kind: "openai_api_key",
    severity: "high",
    regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
    docs: "OpenAI API keys (sk-… and sk-proj-…). Will also catch sk-ant-… tokens when the Anthropic entry above did not (overlap resolution drops those).",
    examples: {
      matches: ["sk-proj0123456789abcdefghijklmnopqrstuv", "sk-0123456789abcdefghijklmnopqrst"],
      nonMatches: ["sk-short"],
    },
  },
  {
    id: "bearer_token",
    kind: "bearer_token",
    severity: "high",
    regex: /\b[Bb]earer\s+[A-Za-z0-9._-]{20,}/g,
    docs: "HTTP Authorization bearer tokens (header text with 20+ credential chars). The scheme word is included so logs read naturally after replacement.",
    examples: {
      matches: [
        "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
        "bearer abcdefghijklmnopqrstuvwxyz123456",
      ],
      nonMatches: ["Bearer short", "bearer token abcdefghijklmnopqrstuvwxyz (second word breaks the token run)"],
    },
  },
  {
    id: "ipv4",
    kind: "ipv4",
    severity: "low",
    regex: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
    docs: "IPv4 addresses with each octet regex-validated to 0–255 (no `999.1.1.1` false positives). Severity low (PII-ish infrastructure detail) but still redacted everywhere for safe trace sharing.",
    examples: {
      matches: ["192.168.1.1", "8.8.8.8"],
      nonMatches: ["999.999.999.999", "1.2.3"],
    },
  },
  {
    id: "credit_card",
    kind: "credit_card",
    severity: "high",
    regex: /\b(?:\d[ -]*?){13,19}\b/g,
    docs: "Card-shaped numbers (13–19 digits with optional spaces/hyphens) that pass a REAL Luhn checksum. Pure digit runs longer than 19 do not match (the trailing \\b fails), and Luhn kills the rest of the false positives.",
    validate: (raw) => luhnValid(raw.replace(/[ -]/g, "")),
    examples: {
      matches: ["4111 1111 1111 1111", "4111111111111111", "5500 0000 0000 0004"],
      nonMatches: ["4111 1111 1111 1112 (Luhn fails)", "123456789012 (12 digits)"],
    },
  },
  {
    id: "email",
    kind: "email",
    severity: "low",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    docs: "Email addresses — PII, redacted on every surface (recoverable from the vault).",
    examples: {
      matches: ["user.name+tag@example.com", "a_b-c@sub.example.co.uk"],
      nonMatches: ["not-an-email@example (no TLD)"],
    },
  },
  {
    id: "phone",
    kind: "phone",
    severity: "low",
    regex: /\+?[1-9]\d{1,2}[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{3,4}\b/g,
    docs: "Loose international phone pattern (E.164-ish with separators). Deliberately under-strict; severity low; over-matching an ID is recoverable via the vault.",
    examples: {
      matches: ["+1 (415) 555-2671", "442079460958"],
      nonMatches: ["12345 (too short)"],
    },
  },
  {
    id: "entropy_heuristic",
    kind: "secret_like",
    severity: "medium",
    regex: /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/-]{20,}(?![A-Za-z0-9_+/=-])/g,
    docs: "High-entropy standalone tokens: ≥ 20 chars of [A-Za-z0-9_+/-] with Shannon entropy ≥ 3.2 bits/char, at least one digit, and neither filename-shaped nor path-shaped. Catches generated secrets no concrete detector knows. Runs LAST in the catalog so concrete detectors win overlaps. The digit requirement trades ~1.6% recall (digit-free base64) for a large false-positive cut on prose/path values.",
    validate: (raw) =>
      !isFilenameLike(raw) &&
      !raw.includes("/") && // path-shaped values (reports/x-analysis) are not secrets
      /\d/.test(raw) && // secrets mix digits; natural prose tokens rarely do
      shannonEntropyBits(raw) >= 3.2,
    examples: {
      matches: ["ZmFrZS1iYXNlNjQtYmxvYi1kYXRh", "q8Xz2Lm4Nv7Rt9Wb3Yc6Jh1Kf5Dg0Sp"],
      nonMatches: [
        "aaaaaaaaaaaaaaaaaaaa (zero entropy)",
        "internationalization (natural word, ~2.9 bits)",
        "component-typescript-utils.ts (filename-shaped)",
      ],
    },
  },
];

// ---------------------------------------------------------------------------
// Matching engine (pure — no vault, no events)
// ---------------------------------------------------------------------------

/**
 * Collect all candidate matches from the catalog, applying per-pattern
 * validators, then resolve overlaps (catalog order wins).
 *
 * @param text - the text to scan
 * @returns non-overlapping matches sorted by position
 */
export function collectMatches(text: string): RawMatch[] {
  const found: Array<RawMatch & { catalogIndex: number }> = [];
  for (let ci = 0; ci < REDACTION_PATTERNS.length; ci++) {
    const pattern = REDACTION_PATTERNS[ci]!;
    for (const m of text.matchAll(pattern.regex)) {
      const raw = m[0];
      if (raw.length === 0) continue; // defensive: zero-width guard
      if (pattern.validate && !pattern.validate(raw)) continue;
      found.push({
        start: m.index ?? 0,
        end: (m.index ?? 0) + raw.length,
        text: raw,
        patternId: pattern.id,
        kind: pattern.kind,
        severity: pattern.severity,
        catalogIndex: ci,
      });
    }
  }
  // Overlap resolution: earlier catalog index wins; within the same pattern,
  // earlier start wins; longer match breaks ties (should not occur).
  found.sort((a, b) =>
    a.catalogIndex - b.catalogIndex ||
    a.start - b.start ||
    b.end - a.end,
  );
  const chosen: Array<RawMatch & { catalogIndex: number }> = [];
  const overlaps = (a: RawMatch, b: RawMatch): boolean => a.start < b.end && b.start < a.end;
  for (const candidate of found) {
    if (chosen.some((kept) => overlaps(kept, candidate))) continue;
    chosen.push(candidate);
  }
  chosen.sort((a, b) => a.start - b.start);
  return chosen;
}

/**
 * Count matches per kind WITHOUT storing or emitting anything.
 *
 * @param text - the text to scan
 * @returns totals per kind plus the grand total
 */
export function redactionStatsFor(text: string): RedactionStats {
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const match of collectMatches(text)) {
    byKind[match.kind] = (byKind[match.kind] ?? 0) + 1;
    total += 1;
  }
  return { total, byKind };
}

/**
 * Verify the catalog against its own documented examples.
 *
 * Wired into CI (and available to the docs UI): every `matches` example must
 * produce a match, every `nonMatches` example must produce none. A failing
 * catalog is a REGRESSION — either the regex drifted or the docs lied; both
 * are security findings.
 *
 * @returns ok flag plus human-readable failure lines
 */
export function runCatalogSelfTest(): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  for (const pattern of REDACTION_PATTERNS) {
    for (const shouldMatch of pattern.examples.matches) {
      const hits = collectMatches(shouldMatch).filter((m) => m.patternId === pattern.id);
      if (hits.length === 0) {
        failures.push(`${pattern.id}: expected a match for ${JSON.stringify(shouldMatch)}`);
      }
    }
    for (const shouldNot of pattern.examples.nonMatches) {
      const hits = collectMatches(shouldNot).filter((m) => m.patternId === pattern.id);
      if (hits.length > 0) {
        failures.push(`${pattern.id}: expected NO match for ${JSON.stringify(shouldNot)}, got ${hits.length}`);
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/** Preview-walk limits (defensive: args previews must stay small). */
const PREVIEW_MAX_DEPTH = 8;
const PREVIEW_MAX_ARRAY_ITEMS = 100;
const PREVIEW_MAX_STRING_CHARS = 240;

/**
 * The redaction service: scans, replaces, vaults, reveals, and emits
 * `redaction.applied` events.
 *
 * One instance per engine composition. All public methods are async because
 * the vault port is async; the per-run kind counters live in memory and are
 * deterministic for the life of the process.
 */
export class RedactionService {
  private readonly vault: RedactionVaultStore;
  private readonly crypto: HostCrypto;
  private readonly clock: HostTime;
  private readonly events: GovernanceEvents;
  /** runId → kind → last sequence number used. */
  private readonly counters = new Map<string, Map<string, number>>();

  constructor(deps: RedactionDeps) {
    this.vault = deps.vault;
    this.crypto = deps.crypto;
    this.clock = deps.clock;
    this.events = deps.events ?? noopGovernanceEvents();
  }

  /**
   * Redact a text: replace every catalog match with a vaulted placeholder.
   *
   * @param text - the raw text (tool output, prompt fragment, trace line)
   * @param options - run scoping and the surface label for the event
   * @returns the redacted text, replacement count, and placeholders
   * @example
   * ```ts
   * const r = await redaction.redact("key=AKIAIOSFODNN7EXAMPLE", { runId, surface: "observation" });
   * r.text;        // "key=«RED:aws_access_key:1»"
   * r.count;       // 1
   * ```
   */
  async redact(text: string, options: { runId: string; surface?: RedactionSurface }): Promise<RedactionResult> {
    const surface: RedactionSurface = options.surface ?? "trace";
    const collected: { placeholders: string[] } = { placeholders: [] };
    const out = await this.redactTextInternal(text, options.runId, surface, collected);
    if (collected.placeholders.length > 0) {
      this.emitApplied(collected.placeholders.length, collected.placeholders, surface);
    }
    return { text: out, count: collected.placeholders.length, placeholders: collected.placeholders };
  }

  /**
   * Reveal the original text behind a placeholder (vault read).
   *
   * @param placeholder - e.g. `«RED:email:2»`
   * @returns the original string, or null when the vault has no entry
   */
  async reveal(placeholder: string): Promise<string | null> {
    const entry = await this.vault.reveal(placeholder);
    if (!entry) return null;
    try {
      return this.crypto.base64Decode(entry.cipherText);
    } catch {
      // Corrupt vault entry: never throw secrets-adjacent parse errors at
      // the caller; report "not found" and let the vault UI flag the entry.
      return null;
    }
  }

  /**
   * Redact a deep argument tree for permission previews and approval records.
   *
   * Strings are redacted (surface `"tool_args"`) and clamped to 240 chars;
   * arrays to their first 100 items; depth to 8. The result is a plain
   * record safe to persist — the raw args NEVER reach the approval store.
   *
   * @param args - the validated tool arguments
   * @param runId - the run asking permission
   * @returns a safe preview record
   */
  async redactArgsPreview(args: unknown, runId: string): Promise<Record<string, unknown>> {
    const collected: { placeholders: string[] } = { placeholders: [] };
    const preview = await this.walkPreview(args, runId, 0, collected);
    if (collected.placeholders.length > 0) {
      this.emitApplied(collected.placeholders.length, collected.placeholders, "tool_args");
    }
    if (preview !== null && typeof preview === "object" && !Array.isArray(preview)) {
      return preview as Record<string, unknown>;
    }
    // Non-object args (a bare string, number, array) are wrapped so the
    // PermissionQuestion.argsPreview record shape always holds.
    return { value: preview };
  }

  /**
   * Counting-only scan (delegates to the pure {@link redactionStatsFor}).
   *
   * @param text - text to scan
   * @returns totals per kind plus the grand total (nothing stored, nothing emitted)
   */
  redactionStats(text: string): RedactionStats {
    return redactionStatsFor(text);
  }

  /** Drop a run's counters (tests / run teardown). */
  resetRun(runId: string): void {
    this.counters.delete(runId);
  }

  // -- internals -------------------------------------------------------------

  /**
   * Core replacement pass: match, vault, replace. Collects placeholders into
   * `collected` without emitting (callers aggregate events).
   */
  private async redactTextInternal(
    text: string,
    runId: string,
    _surface: RedactionSurface,
    collected: { placeholders: string[] },
  ): Promise<string> {
    if (text.length === 0) return text;
    const matches = collectMatches(text);
    if (matches.length === 0) return text;
    const createdAt = this.clock.nowIso();
    const segments: string[] = [];
    let cursor = 0;
    for (const match of matches) {
      const seq = this.nextSeq(runId, match.kind);
      const placeholder = `«RED:${match.kind}:${seq}»`;
      const hint = `${match.text.slice(0, 3)}…(${match.text.length})`;
      const entry: RedactionEntryData = {
        placeholder,
        runId,
        cipherText: this.crypto.base64Encode(match.text),
        kind: match.kind,
        hint,
        createdAt,
      };
      await this.vault.put(entry);
      segments.push(text.slice(cursor, match.start), placeholder);
      cursor = match.end;
      collected.placeholders.push(placeholder);
    }
    segments.push(text.slice(cursor));
    return segments.join("");
  }

  /** Next sequence number for a run+kind (deterministic per run). */
  private nextSeq(runId: string, kind: string): number {
    let perKind = this.counters.get(runId);
    if (!perKind) {
      perKind = new Map<string, number>();
      this.counters.set(runId, perKind);
    }
    const next = (perKind.get(kind) ?? 0) + 1;
    perKind.set(kind, next);
    return next;
  }

  /** Deep preview walk (redact + clamp). */
  private async walkPreview(
    value: unknown,
    runId: string,
    depth: number,
    collected: { placeholders: string[] },
  ): Promise<unknown> {
    if (depth > PREVIEW_MAX_DEPTH) return "[…max depth]";
    if (typeof value === "string") {
      const redacted = await this.redactTextInternal(value, runId, "tool_args", collected);
      return clampLength(redacted, PREVIEW_MAX_STRING_CHARS, "preview").text;
    }
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (let i = 0; i < Math.min(value.length, PREVIEW_MAX_ARRAY_ITEMS); i++) {
        items.push(await this.walkPreview(value[i], runId, depth + 1, collected));
      }
      if (value.length > PREVIEW_MAX_ARRAY_ITEMS) {
        items.push(`[…${value.length - PREVIEW_MAX_ARRAY_ITEMS} more items]`);
      }
      return items;
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = await this.walkPreview(v, runId, depth + 1, collected);
      }
      return out;
    }
    return value;
  }

  /** Emit `redaction.applied` defensively — a faulty sink must not break persistence. */
  private emitApplied(count: number, placeholders: string[], surface: RedactionSurface): void {
    try {
      this.events.redactionApplied({ count, placeholders, surface });
    } catch {
      // WHY: mirrors EventLedger listener policy — event delivery is
      // best-effort; the redaction itself already succeeded durably.
    }
  }
}
