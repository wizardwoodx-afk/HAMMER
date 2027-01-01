/**
 * Classifier module — secret & crypto detectors (the credential family).
 *
 * Each detector pairs a strict regex with a validator that kills the classic
 * false positives (documentation examples, template placeholders, invalid
 * checksums). Every match is built through {@link maskedMatchAt} — masked
 * excerpts only, never raw secret material (CONVENTIONS §6).
 */

import { allBip39Words } from "./bip39Words";
import {
  base64UrlDecode,
  isPlaceholderValue,
  looksLikeJwtParts,
  maskedMatchAt,
  parseJsonSafe,
  shannonEntropy,
  type Detector,
  type ScanContext,
} from "./sensitivityCore";
import type { SensitivityMatch } from "./types";

// ---------------------------------------------------------------------------
// Shared collector
// ---------------------------------------------------------------------------

/**
 * Run a global regex, validate each match through `extract` (return the
 * value to record, or null to reject), and build masked matches up to the
 * context cap. `extract` receives the exec array; the returned string is the
 * material being masked.
 */
function collect(
  ctx: ScanContext,
  re: RegExp,
  extract: (m: RegExpExecArray) => string | null,
): SensitivityMatch[] {
  const out: SensitivityMatch[] = [];
  re.lastIndex = 0; // defensive: module-level /g regexes must start clean
  let m: RegExpExecArray | null;
  while ((m = re.exec(ctx.text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++; // zero-width guard
      continue;
    }
    const value = extract(m);
    if (value !== null && value.length > 0) {
      out.push(maskedMatchAt(ctx, m.index, value));
      if (out.length >= ctx.maxMatches) break;
    }
  }
  re.lastIndex = 0;
  return out;
}

/** Standard bearer-token / key charset used by several validators. */
const BASE64ISH = /^[A-Za-z0-9+/=_-]+$/;

// ---------------------------------------------------------------------------
// Cloud provider credentials
// ---------------------------------------------------------------------------

/** AWS Access Key IDs — `AKIA`/`ASIA`/`ABIA`/`ACCA` + 16 chars (20 total). */
const AWS_ACCESS_KEY_ID: Detector = {
  id: "aws-access-key-id",
  label: "AWS Access Key ID",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(ctx, /\b(A(?:KIA|SIA|BIA|CCA)[0-9A-Z]{16})\b/g, (m) => m[1] ?? null),
};

/** AWS Secret Access Key assignments (40-char base64-ish value). */
const AWS_SECRET_KEY: Detector = {
  id: "aws-secret-access-key",
  label: "AWS Secret Access Key",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\baws[_-]?secret[_-]?access[_-]?key\b\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
      (m) => m[1] ?? null,
    ),
};

/** GitHub classic tokens (ghp_/gho_/ghu_/ghs_/ghr_ + 36 chars). */
const GITHUB_TOKEN: Detector = {
  id: "github-token",
  label: "GitHub token",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) => collect(ctx, /\b(gh[pousr]_[A-Za-z0-9]{36})\b/g, (m) => m[1] ?? null),
};

/** GitHub fine-grained PATs (`github_pat_…`). */
const GITHUB_FINE_GRAINED: Detector = {
  id: "github-fine-grained-pat",
  label: "GitHub fine-grained PAT",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) => collect(ctx, /\b(github_pat_[A-Za-z0-9_]{22,})\b/g, (m) => m[1] ?? null),
};

/** GitLab personal access tokens. */
const GITLAB_PAT: Detector = {
  id: "gitlab-pat",
  label: "GitLab personal access token",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) => collect(ctx, /\b(glpat-[A-Za-z0-9_-]{20,})\b/g, (m) => m[1] ?? null),
};

/** Slack tokens (xoxb-/xoxa-/xoxp-/xoxr-/xapp- families). */
const SLACK_TOKEN: Detector = {
  id: "slack-token",
  label: "Slack token",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) =>
    collect(ctx, /\b(xox[baprce]-[0-9]{10,13}(?:-[0-9]{10,13})?-[A-Za-z0-9]{24,})\b/g, (m) => m[1] ?? null),
};

/** Stripe LIVE secret/restricted keys. */
const STRIPE_SECRET_KEY: Detector = {
  id: "stripe-secret-key",
  label: "Stripe live secret key",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) => collect(ctx, /\b([sr]k_live_[A-Za-z0-9]{20,})\b/g, (m) => m[1] ?? null),
};

/** Stripe live publishable keys (client-visible, lower severity). */
const STRIPE_PUBLISHABLE_KEY: Detector = {
  id: "stripe-publishable-key",
  label: "Stripe live publishable key",
  kind: "secret",
  severity: "low",
  scan: (_text, ctx) => collect(ctx, /\b(pk_live_[A-Za-z0-9]{20,})\b/g, (m) => m[1] ?? null),
};

/** Google API keys (`AIza…`, 39 chars). */
const GOOGLE_API_KEY: Detector = {
  id: "google-api-key",
  label: "Google API key",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) => collect(ctx, /\b(AIza[0-9A-Za-z_-]{35})\b/g, (m) => m[1] ?? null),
};

/** OpenAI API keys (`sk-proj-…` and classic `sk…`), excluding Anthropic. */
const OPENAI_API_KEY: Detector = {
  id: "openai-api-key",
  label: "OpenAI API key",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(ctx, /\b(sk-proj-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{32,})\b/g, (m) => {
      const value = m[1] ?? "";
      // `sk-ant-…` belongs to Anthropic, not OpenAI.
      if (value.startsWith("sk-ant-")) return null;
      return value;
    }),
};

/** Anthropic API keys (`sk-ant-…`). */
const ANTHROPIC_API_KEY: Detector = {
  id: "anthropic-api-key",
  label: "Anthropic API key",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) => collect(ctx, /\b(sk-ant-[A-Za-z0-9_-]{24,})\b/g, (m) => m[1] ?? null),
};

/** Azure service-bus / IoT connection strings with a SharedAccessKey. */
const AZURE_CONNECTION_STRING: Detector = {
  id: "azure-connection-string",
  label: "Azure connection string",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\b(Endpoint=[^;\s"']+;[^;]*SharedAccessKey=[^;\s"']{16,})/gi,
      (m) => (isPlaceholderValue(m[1] ?? "") ? null : m[1] ?? null),
    ),
};

/** Azure storage account keys (`AccountKey=` + 88-char base64). */
const AZURE_STORAGE_KEY: Detector = {
  id: "azure-storage-key",
  label: "Azure storage account key",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(ctx, /\b(AccountKey=([A-Za-z0-9+/=]{86,90}))/gi, (m) => m[2] ?? null),
};

// ---------------------------------------------------------------------------
// Key material & tokens
// ---------------------------------------------------------------------------

/** PEM private key blocks (RSA/EC/DSA/OpenSSH/PGP/encrypted). */
const PRIVATE_KEY_BLOCK: Detector = {
  id: "private-key-block",
  label: "Private key block",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(ctx, /-----BEGIN ((?:RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED)\s+)?PRIVATE KEY-----/g, (m) => m[0]),
};

/** PEM certificate blocks (public material — crypto kind, medium). */
const CERTIFICATE_BLOCK: Detector = {
  id: "certificate-block",
  label: "Certificate block",
  kind: "crypto",
  severity: "medium",
  scan: (_text, ctx) => collect(ctx, /-----BEGIN CERTIFICATE-----/g, (m) => m[0]),
};

/** JWTs with structural validation (header+payload decode to claim objects). */
const JWT_TOKEN: Detector = {
  id: "jwt",
  label: "JSON Web Token",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) =>
    collect(ctx, /\b(eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, (m) => {
      const token = m[1] ?? "";
      const parts = token.split(".");
      const header = base64UrlDecode(parts[0] ?? "");
      const payload = base64UrlDecode(parts[1] ?? "");
      if (header === null || payload === null) return null;
      const headerJson = parseJsonSafe(header);
      const payloadJson = parseJsonSafe(payload);
      return looksLikeJwtParts(headerJson, payloadJson) ? token : null;
    }),
};

/** SSH public key lines (`ssh-rsa AAAA…`, `ecdsa-sha2-… AAAA…`). */
const SSH_PUBLIC_KEY: Detector = {
  id: "ssh-public-key",
  label: "SSH public key",
  kind: "crypto",
  severity: "medium",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\b(ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-[a-z0-9-]+) (AAAA[A-Za-z0-9+/=]{20,})/g,
      (m) => (m[2] ?? null),
    ),
};

/** Database URLs with embedded credentials, placeholder-checked. */
const DB_URL_CREDENTIALS: Detector = {
  id: "db-url-credentials",
  label: "Database URL with credentials",
  kind: "secret",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|jdbc:[a-z0-9]+):\/\/[^\s:@/"']+:[^\s@/"']+@[^\s"'<>)]+)/gi,
      (m) => {
        const url = m[1] ?? "";
        const schemeEnd = url.indexOf("://");
        const credPart = url.slice(schemeEnd + 3).split("@")[0] ?? "";
        const sep = credPart.indexOf(":");
        if (sep <= 0) return null;
        const user = credPart.slice(0, sep).toLowerCase();
        const pass = credPart.slice(sep + 1).toLowerCase();
        const placeholders = new Set([
          "user", "username", "root", "admin", "db", "database", "postgres", "mysql",
        ]);
        const passPlaceholders = new Set(["pass", "password", "secret", "1234", "12345"]);
        if ((placeholders.has(user) && passPlaceholders.has(pass)) || pass === user) return null;
        if (isPlaceholderValue(credPart)) return null;
        return url;
      },
    ),
};

/** Basic-auth URLs (`https://user:pass@host`), placeholder-checked. */
const URL_BASIC_AUTH: Detector = {
  id: "url-basic-auth",
  label: "URL with basic-auth credentials",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) =>
    collect(ctx, /\b(https?:\/\/[^\s:@/"']+:[^\s@/"']+@[^\s"'<>)]+)/g, (m) => {
      const url = m[1] ?? "";
      const after = url.slice(url.indexOf("://") + 3);
      const credPart = after.split("@")[0] ?? "";
      if (isPlaceholderValue(credPart)) return null;
      const [user, pass] = credPart.split(":");
      if ((user ?? "").toLowerCase() === "user" && (pass ?? "").toLowerCase() === "pass") return null;
      return url;
    }),
};

/** Bearer tokens in Authorization headers/assignments. */
const BEARER_TOKEN: Detector = {
  id: "bearer-token",
  label: "Bearer token",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\bauthorization["']?\s*[:=]\s*["']?bearer\s+([A-Za-z0-9._+/=-]{16,})/gi,
      (m) => {
        const token = m[1] ?? "";
        if (isPlaceholderValue(token)) return null;
        return token;
      },
    ),
};

/** Generic secret-looking assignments, entropy- and placeholder-checked. */
const GENERIC_SECRET_ASSIGNMENT: Detector = {
  id: "generic-secret-assignment",
  label: "Hardcoded credential assignment",
  kind: "secret",
  severity: "high",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /\b(api[_-]?key|apikey|secret|secret[_-]?key|token|auth[_-]?token|access[_-]?token|client[_-]?secret|passwd|password|credentials?)\b\s*[:=]\s*["']([^"']{12,})["']/gi,
      (m) => {
        const value = m[2] ?? "";
        if (isPlaceholderValue(value)) return null;
        // Entropy gate: random material or long committed strings only.
        if (value.length < 20 && shannonEntropy(value) < 3.5) return null;
        if (!BASE64ISH.test(value)) return null;
        return value;
      },
    ),
};

/** Standalone high-entropy base64/hex runs (weak signal, hard-capped at 5). */
const HIGH_ENTROPY_BLOB: Detector = {
  id: "high-entropy-blob",
  label: "High-entropy string",
  kind: "secret",
  severity: "low",
  scan: (_text, ctx) => {
    const capped: ScanContext = { ...ctx, maxMatches: Math.min(ctx.maxMatches, 5) };
    return collect(capped, /\b(?:[A-Za-z0-9+/]{32,}={0,2}|[0-9a-fA-F]{32,})\b/g, (m) => {
      const value = m[0];
      if (value.length < 32 || shannonEntropy(value) < 4.5) return null;
      return value;
    });
  },
};

// ---------------------------------------------------------------------------
// Crypto material
// ---------------------------------------------------------------------------

/**
 * BIP-39 mnemonic seed phrases: runs of 12/15/18/21/24 lowercase words all
 * from the canonical English list. The most valuable wallet-leak signal.
 */
const MNEMONIC_SEED_PHRASE: Detector = {
  id: "mnemonic-seed-phrase",
  label: "BIP-39 mnemonic seed phrase",
  kind: "crypto",
  severity: "critical",
  scan: (text, ctx) => {
    const out: SensitivityMatch[] = [];
    const wordRe = /[a-z]{2,}/g;
    const words: Array<{ word: string; start: number; end: number }> = [];
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(text)) !== null) {
      words.push({ word: wm[0], start: wm.index, end: wm.index + wm[0].length });
    }
    let runStart = 0;
    const flush = (runEndExclusive: number): void => {
      const length = runEndExclusive - runStart;
      if (length >= 12 && allBip39Words(words.slice(runStart, runEndExclusive).map((w) => w.word))) {
        const validSizes = [24, 21, 18, 15, 12].filter((n) => n <= length);
        for (const size of validSizes.slice(0, 1)) {
          const slice = words.slice(runStart, runStart + size);
          const phrase = slice.map((w) => w.word).join(" ");
          out.push(maskedMatchAt(ctx, slice[0]?.start ?? 0, phrase));
          if (out.length >= ctx.maxMatches) break;
        }
      }
    };
    for (let i = 1; i <= words.length; i++) {
      if (i === words.length) {
        flush(i);
        break;
      }
      const prev = words[i - 1]!;
      const cur = words[i]!;
      const gap = text.slice(prev.end, cur.start);
      // Runs break on punctuation or any non-whitespace separator.
      if (!/^\s+$/.test(gap)) {
        flush(i);
        runStart = i;
      }
    }
    return out.slice(0, ctx.maxMatches);
  },
};

/** Bech32 charset for bc1… addresses. */
const BECH32_CHARSET = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l0-9]+$/;
/** Base58 charset (Bitcoin legacy addresses). */
const BASE58_CHARSET = /^[a-km-zA-HJ-NP-Z1-9]+$/;

/** Bitcoin addresses (bech32 + legacy base58; checksum skipped → medium). */
const BITCOIN_ADDRESS: Detector = {
  id: "bitcoin-address",
  label: "Bitcoin address",
  kind: "crypto",
  severity: "medium",
  scan: (_text, ctx) =>
    collect(ctx, /\b((?:bc1[a-z0-9]{11,71})|(?:[13][a-km-zA-HJ-NP-Z1-9]{25,34}))\b/g, (m) => {
      const value = m[1] ?? "";
      if (value.startsWith("bc1")) return BECH32_CHARSET.test(value.slice(3)) ? value : null;
      return BASE58_CHARSET.test(value) ? value : null;
    }),
};

/** Ethereum addresses (`0x` + 40 hex). */
const ETHEREUM_ADDRESS: Detector = {
  id: "ethereum-address",
  label: "Ethereum address",
  kind: "crypto",
  severity: "low",
  scan: (_text, ctx) => collect(ctx, /\b(0x[a-fA-F0-9]{40})\b/g, (m) => m[1] ?? null),
};

// ---------------------------------------------------------------------------
// Registry slice
// ---------------------------------------------------------------------------

/** All secret/crypto detectors in deterministic registry order. */
export const SECRET_DETECTORS: readonly Detector[] = [
  AWS_ACCESS_KEY_ID,
  AWS_SECRET_KEY,
  GITHUB_TOKEN,
  GITHUB_FINE_GRAINED,
  GITLAB_PAT,
  SLACK_TOKEN,
  STRIPE_SECRET_KEY,
  STRIPE_PUBLISHABLE_KEY,
  GOOGLE_API_KEY,
  OPENAI_API_KEY,
  ANTHROPIC_API_KEY,
  AZURE_CONNECTION_STRING,
  AZURE_STORAGE_KEY,
  PRIVATE_KEY_BLOCK,
  CERTIFICATE_BLOCK,
  JWT_TOKEN,
  SSH_PUBLIC_KEY,
  DB_URL_CREDENTIALS,
  URL_BASIC_AUTH,
  BEARER_TOKEN,
  GENERIC_SECRET_ASSIGNMENT,
  HIGH_ENTROPY_BLOB,
  MNEMONIC_SEED_PHRASE,
  BITCOIN_ADDRESS,
  ETHEREUM_ADDRESS,
];
