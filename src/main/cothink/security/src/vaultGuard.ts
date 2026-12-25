/**
 * Vault guards: value-shape detection for secret material crossing the
 * outbound boundary of the engine.
 *
 * `sanitizer.scrubSecrets` knows a handful of provider key formats and
 * `redact` masks values that sit under a sensitive key name. This module is
 * the third layer: it classifies sixteen categories of secret-bearing text by
 * the shape of the VALUE itself - credentials embedded in database URLs,
 * private-key envelopes, session cookies, payment tokens, environment dumps,
 * PII that must not leave in a log line - and it decides per category whether
 * the material is redacted, held, or merely recorded.
 *
 * Everything here is pure and deterministic: no clock reads, no environment,
 * no network. The `at` stamp is supplied by the caller. Findings never carry
 * the matched secret: excerpts mask the match and scrub their own context.
 */

import { CoWorkError } from "@co-think/contracts";
import { scrubSecrets } from "./sanitizer.js";

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** Secret categories a vault guard protects. */
export type VaultCategory =
  | "api-key"
  | "bearer-token"
  | "private-key"
  | "database-url"
  | "cloud-credential"
  | "oauth-secret"
  | "session-cookie"
  | "webhook-secret"
  | "ssh-passphrase"
  | "payment-token"
  | "env-dump"
  | "config-file"
  | "log-pii"
  | "chat-pii"
  | "export-archive"
  | "backup-snapshot";

/** Severity a leak report carries. */
export type LeakSeverity = "none" | "minor" | "serious" | "severe";

/** Rotation policy for one secret category. */
export interface RotationPolicy {
  readonly category: VaultCategory;
  readonly cadenceDays: number;
  readonly graceDays: number;
}

/** One structural shape a guard watches for inside text. */
export interface VaultShape {
  /** Short stable label; never the secret itself. */
  readonly label: string;
  /** Non-global pattern; callers must not rely on `lastIndex`. */
  readonly pattern: RegExp;
  /** Weight added to the risk score when the shape matches. */
  readonly weight: number;
  /** Optional extra check on the matched text (Luhn for card numbers). */
  readonly refine?: (match: string) => boolean;
}

/** A guard: one category, its shapes, and its rotation policy. */
export interface VaultGuardSpec {
  readonly id: VaultCategory;
  readonly category: VaultCategory;
  readonly label: string;
  readonly purpose: string;
  readonly shapes: readonly VaultShape[];
  readonly rotation: RotationPolicy;
}

/** One secret-shaped finding inside scanned text. Never contains the secret. */
export interface LeakFinding {
  readonly guardId: VaultCategory;
  readonly label: string;
  readonly weight: number;
  /** Masked context around the match; the match itself is replaced. */
  readonly excerpt: string;
}

/** The result of scanning one text block with one guard. */
export interface LeakReport {
  readonly guardId: VaultCategory;
  readonly category: VaultCategory;
  readonly severity: LeakSeverity;
  readonly riskScore: number;
  readonly findings: readonly LeakFinding[];
  /** This guard's redaction of the input, independent of other guards. */
  readonly redactedText: string;
  readonly at: number;
}

/** Typed failure raised when a vault guard is used with invalid facts. */
export class VaultGuardError extends CoWorkError {
  constructor(message: string) {
    super({
      code: "common/invalid-input",
      message,
      userSafeMessage: "The secret-hygiene check could not run on that input.",
    });
    this.name = "VaultGuardError";
  }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Severity band for a risk score. */
export function leakBand(score: number): LeakSeverity {
  if (score >= 0.8) return "severe";
  if (score >= 0.5) return "serious";
  if (score > 0) return "minor";
  return "none";
}

/** Whether a shape matches, with the optional refinement applied. */
function shapeMatches(shape: VaultShape, text: string): boolean {
  const match = shape.pattern.exec(text);
  if (match === null) return false;
  return shape.refine === undefined ? true : shape.refine(match[0]);
}

/**
 * Masked excerpt: the match is replaced, and the surrounding context is
 * scrubbed again so a neighbouring secret cannot ride along.
 */
function maskedExcerpt(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  if (match === null) return "";
  const before = text.slice(Math.max(0, match.index - 16), match.index);
  const after = text.slice(match.index + match[0].length, Math.min(text.length, match.index + match[0].length + 16));
  const prefix = match.index > 16 ? "…" : "";
  const suffix = match.index + match[0].length + 16 < text.length ? "…" : "";
  return `${prefix}${scrubSecrets(before)}[masked]${scrubSecrets(after)}${suffix}`;
}

/** Replace every occurrence of a pattern, without mutating the stored regex. */
function replaceAll(text: string, pattern: RegExp, replacement: string): string {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return text.replace(new RegExp(pattern.source, flags), replacement);
}

/** Luhn check used to tell a card number from an arbitrary digit run. */
export function luhnValid(digits: string): boolean {
  const clean = digits.replace(/[^0-9]/gu, "");
  if (clean.length < 13 || clean.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let index = clean.length - 1; index >= 0; index -= 1) {
    let value = Number(clean[index]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/* ------------------------------------------------------------------ *
 * The sixteen guards
 * ------------------------------------------------------------------ */

const PEM_PRIVATE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/u;

export const VAULT_GUARDS: readonly VaultGuardSpec[] = [
  {
    id: "api-key",
    category: "api-key",
    label: "API key guard",
    purpose: "Spots raw service API keys before they leave the engine.",
    shapes: [
      { label: "provider sk prefix", pattern: /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}\b/u, weight: 0.9 },
      { label: "aws access key id", pattern: /\bAKIA[0-9A-Z]{16}\b/u, weight: 0.85 },
      { label: "google api key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/u, weight: 0.85 },
      { label: "github token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/u, weight: 0.85 },
      { label: "chat platform token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/u, weight: 0.85 },
    ],
    rotation: { category: "api-key", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "bearer-token",
    category: "bearer-token",
    label: "Bearer token guard",
    purpose: "Catches bearer material and signed JWTs in outbound text.",
    shapes: [
      { label: "bearer header", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/u, weight: 0.8 },
      { label: "signed jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u, weight: 0.85 },
      { label: "basic auth header", pattern: /\bBasic\s+[A-Za-z0-9+/=]{16,}/u, weight: 0.6 },
    ],
    rotation: { category: "bearer-token", cadenceDays: 30, graceDays: 3 },
  },
  {
    id: "private-key",
    category: "private-key",
    label: "Private key guard",
    purpose: "Refuses private-key envelopes and raw key bodies.",
    shapes: [
      { label: "pem private key", pattern: PEM_PRIVATE, weight: 1 },
      { label: "openssh private key", pattern: /-----BEGIN OPENSSH PRIVATE KEY-----/u, weight: 1 },
      { label: "pgp private block", pattern: /-----BEGIN PGP PRIVATE KEY BLOCK-----/u, weight: 1 },
    ],
    rotation: { category: "private-key", cadenceDays: 365, graceDays: 14 },
  },
  {
    id: "database-url",
    category: "database-url",
    label: "Database URL guard",
    purpose: "Finds connection strings that embed a password.",
    shapes: [
      {
        label: "credentialed database url",
        pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|mssql|amqp|clickhouse):\/\/[^\s/:@]+:[^\s@/]+@/iu,
        weight: 0.9,
      },
      { label: "database password field", pattern: /\b(?:PGPASSWORD|MYSQL_PWD|DB_PASSWORD|DATABASE_PASSWORD)\s*=\s*\S+/u, weight: 0.8 },
      { label: "sqlite file path", pattern: /\b(?:sqlite|file):[^\s]*\.(?:db|sqlite|sqlite3)\b/u, weight: 0.3 },
    ],
    rotation: { category: "database-url", cadenceDays: 180, graceDays: 7 },
  },
  {
    id: "cloud-credential",
    category: "cloud-credential",
    label: "Cloud credential guard",
    purpose: "Catches cloud provider secrets and service-account material.",
    shapes: [
      { label: "aws secret key name", pattern: /\baws_secret_access_key\b/iu, weight: 0.8 },
      { label: "aws session token name", pattern: /\baws_session_token\b/iu, weight: 0.8 },
      { label: "service account json", pattern: /"type"\s*:\s*"service_account"/u, weight: 0.9 },
      { label: "azure account key", pattern: /\bAccountKey=[A-Za-z0-9+/=]{20,}/u, weight: 0.9 },
    ],
    rotation: { category: "cloud-credential", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "oauth-secret",
    category: "oauth-secret",
    label: "OAuth secret guard",
    purpose: "Finds client secrets, refresh tokens, and short-lived access tokens.",
    shapes: [
      { label: "client secret assignment", pattern: /\bclient_secret["'\s:=]+[A-Za-z0-9._-]{10,}/iu, weight: 0.9 },
      { label: "refresh token assignment", pattern: /\brefresh_token["'\s:=]+[A-Za-z0-9._-]{10,}/iu, weight: 0.85 },
      { label: "google access token", pattern: /\bya29\.[A-Za-z0-9_-]{20,}/u, weight: 0.85 },
    ],
    rotation: { category: "oauth-secret", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "session-cookie",
    category: "session-cookie",
    label: "Session cookie guard",
    purpose: "Catches cookie headers and session identifiers.",
    shapes: [
      { label: "cookie header", pattern: /\b(?:Set-)?Cookie:\s*[^\n]{0,200}\b(?:session|sess|sid|auth|token)=[^;\s]{8,}/iu, weight: 0.8 },
      { label: "php session id", pattern: /\bPHPSESSID=[A-Za-z0-9._-]{8,}/u, weight: 0.8 },
      { label: "java session id", pattern: /\bJSESSIONID=[A-Za-z0-9._-]{8,}/u, weight: 0.8 },
      { label: "connect session id", pattern: /\bconnect\.sid=[A-Za-z0-9._-]{8,}/u, weight: 0.8 },
    ],
    rotation: { category: "session-cookie", cadenceDays: 1, graceDays: 0 },
  },
  {
    id: "webhook-secret",
    category: "webhook-secret",
    label: "Webhook secret guard",
    purpose: "Finds live webhook URLs and signing secrets.",
    shapes: [
      { label: "slack webhook", pattern: /\bhttps?:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/u, weight: 0.9 },
      { label: "discord webhook", pattern: /\bhttps?:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/u, weight: 0.9 },
      { label: "webhook signing secret", pattern: /\bwhsec_[A-Za-z0-9]{16,}/u, weight: 0.85 },
    ],
    rotation: { category: "webhook-secret", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "ssh-passphrase",
    category: "ssh-passphrase",
    label: "SSH passphrase guard",
    purpose: "Catches SSH key material and passphrase hand-offs.",
    shapes: [
      { label: "sshpass hand-off", pattern: /\bsshpass\s+-p\s+\S+/u, weight: 0.9 },
      { label: "ssh passphrase env", pattern: /\bSSH_(?:PASS|PASSPHRASE|KEY_PASSPHRASE)\s*=\s*\S+/iu, weight: 0.9 },
      { label: "openssh envelope", pattern: /-----BEGIN OPENSSH PRIVATE KEY-----/u, weight: 1 },
    ],
    rotation: { category: "ssh-passphrase", cadenceDays: 365, graceDays: 14 },
  },
  {
    id: "payment-token",
    category: "payment-token",
    label: "Payment token guard",
    purpose: "Catches payment processor secrets and card numbers.",
    shapes: [
      { label: "live payment key", pattern: /\b(?:sk|pk|rk)_live_[A-Za-z0-9]{16,}/u, weight: 1 },
      { label: "card number", pattern: /\b(?:\d[ -]?){13,19}\b/u, weight: 0.8, refine: (match) => luhnValid(match) },
      { label: "card field", pattern: /\b(?:card[_-]?(?:number|no|cvc|cvv)|security[_-]?code)\b/iu, weight: 0.5 },
    ],
    rotation: { category: "payment-token", cadenceDays: 180, graceDays: 7 },
  },
  {
    id: "env-dump",
    category: "env-dump",
    label: "Environment dump guard",
    purpose: "Recognizes pasted environment blocks with secret names.",
    shapes: [
      {
        label: "multi-line env block",
        pattern: /(?:^|\n)[A-Z][A-Z0-9_]{2,}=\S+(?:\n[A-Z][A-Z0-9_]{2,}=\S+){2,}/u,
        weight: 0.7,
      },
      {
        label: "named secret variable",
        pattern: /(?:^|\n)\s*(?:AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|DATABASE_URL|STRIPE_SECRET_KEY|GITHUB_TOKEN|SLACK_BOT_TOKEN)\s*=\s*\S+/u,
        weight: 0.85,
      },
      { label: "environment listing command", pattern: /\b(?:printenv|env\s*\|\s*(?:sort|grep))\b/u, weight: 0.4 },
    ],
    rotation: { category: "env-dump", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "config-file",
    category: "config-file",
    label: "Config file guard",
    purpose: "Finds secret assignments inside pasted config files.",
    shapes: [
      { label: "aws credentials ini", pattern: /\[(?:default|profile [^\]]+)\][^\n]*\n\s*aws_access_key_id/u, weight: 0.9 },
      { label: "secret assignment", pattern: /(?:^|\n)\s*(?:client_secret|api[_-]?key|password|passwd|private[_-]?key)\s*[:=]\s*\S+/iu, weight: 0.75 },
      { label: "dotenv marker", pattern: /(?:^|\n)\s*#\s*\.env\b/u, weight: 0.4 },
    ],
    rotation: { category: "config-file", cadenceDays: 180, graceDays: 7 },
  },
  {
    id: "log-pii",
    category: "log-pii",
    label: "Log PII guard",
    purpose: "Keeps personal identifiers out of log lines.",
    shapes: [
      { label: "email address", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u, weight: 0.5 },
      { label: "social security number", pattern: /\b\d{3}-\d{2}-\d{4}\b/u, weight: 0.9 },
      { label: "phone number", pattern: /\b\+?\d{1,3}[ .-]?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/u, weight: 0.5 },
    ],
    rotation: { category: "log-pii", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "chat-pii",
    category: "chat-pii",
    label: "Chat PII guard",
    purpose: "Catches personal details shared in conversation text.",
    shapes: [
      { label: "home address phrase", pattern: /\bmy (?:home )?address is\b/iu, weight: 0.6 },
      { label: "identity detail phrase", pattern: /\bmy (?:phone|social security|ssn|passport|driver'?s license)\b/iu, weight: 0.7 },
      { label: "email address", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u, weight: 0.4 },
    ],
    rotation: { category: "chat-pii", cadenceDays: 90, graceDays: 7 },
  },
  {
    id: "export-archive",
    category: "export-archive",
    label: "Export archive guard",
    purpose: "Flags bulk exports that concentrate private data.",
    shapes: [
      { label: "sensitive archive name", pattern: /\b(?:users|messages|memories|contacts|credentials)\.(?:csv|json|jsonl|zip|tar|tgz)\b/iu, weight: 0.8 },
      { label: "attachment disposition", pattern: /\bContent-Disposition:\s*attachment/iu, weight: 0.5 },
      { label: "export envelope", pattern: /"export"\s*:/u, weight: 0.4 },
    ],
    rotation: { category: "export-archive", cadenceDays: 30, graceDays: 3 },
  },
  {
    id: "backup-snapshot",
    category: "backup-snapshot",
    label: "Backup snapshot guard",
    purpose: "Catches database dumps and backup artifacts moving outbound.",
    shapes: [
      { label: "dump file name", pattern: /\.(?:bak|backup|snapshot|dump|sqlite|sql|db)\b/iu, weight: 0.5 },
      { label: "dump completion marker", pattern: /-- Dump completed/u, weight: 0.7 },
      { label: "sqlite header", pattern: /SQLite format 3/u, weight: 0.7 },
      { label: "dump command", pattern: /\b(?:pg_dump|mysqldump)\b/iu, weight: 0.5 },
    ],
    rotation: { category: "backup-snapshot", cadenceDays: 30, graceDays: 3 },
  },
];

const GUARD_BY_ID = new Map<VaultCategory, VaultGuardSpec>(VAULT_GUARDS.map((guard) => [guard.id, guard]));

/** Guards whose material is a credential (used by the fence secret check). */
const CREDENTIAL_GUARDS: readonly VaultCategory[] = [
  "api-key",
  "bearer-token",
  "private-key",
  "database-url",
  "cloud-credential",
  "oauth-secret",
  "webhook-secret",
  "payment-token",
  "ssh-passphrase",
];

/**
 * Whether text carries credential-shaped material (not merely PII or a file
 * extension). Used by capability fences and inbound screening so the secret
 * catalog has exactly one definition.
 */
export function containsSecretMaterial(text: string): boolean {
  for (const id of CREDENTIAL_GUARDS) {
    const guard = GUARD_BY_ID.get(id);
    if (guard === undefined) continue;
    if (guard.shapes.some((shape) => shapeMatches(shape, text))) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * Scanning
 * ------------------------------------------------------------------ */

/** Scan one text block with one guard. */
export function scanVaultGuard(guard: VaultGuardSpec, text: string, at: number): LeakReport {
  const findings: LeakFinding[] = [];
  let score = 0;
  for (const shape of guard.shapes) {
    if (!shapeMatches(shape, text)) continue;
    score += shape.weight;
    findings.push({
      guardId: guard.id,
      label: shape.label,
      weight: shape.weight,
      excerpt: maskedExcerpt(text, shape.pattern),
    });
  }
  const bounded = Math.min(1, round2(score));
  let redactedText = text;
  for (const shape of guard.shapes) {
    redactedText = replaceAll(redactedText, shape.pattern, `[REDACTED:${guard.category.toUpperCase()}]`);
  }
  redactedText = scrubSecrets(redactedText);
  return {
    guardId: guard.id,
    category: guard.category,
    severity: leakBand(bounded),
    riskScore: bounded,
    findings,
    redactedText,
    at,
  };
}

/** Scan text with one guard by category. Throws on an unknown category. */
export function scanByCategory(category: string, text: string, at: number): LeakReport {
  const guard = VAULT_GUARDS.find((entry) => entry.category === category);
  if (guard === undefined) {
    throw new VaultGuardError(`unknown vault category: ${category}`);
  }
  return scanVaultGuard(guard, text, at);
}

/** Scan outbound text across every guard. */
export function sweepOutbound(text: string, at: number): readonly LeakReport[] {
  return VAULT_GUARDS.map((guard) => scanVaultGuard(guard, text, at));
}

/** The worst report in a sweep, or null when nothing matched. */
export function worstLeak(reports: readonly LeakReport[]): LeakReport | null {
  const order: Readonly<Record<LeakSeverity, number>> = { none: 0, minor: 1, serious: 2, severe: 3 };
  let worst: LeakReport | null = null;
  for (const report of reports) {
    if (report.severity === "none") continue;
    if (worst === null || order[report.severity] > order[worst.severity]) worst = report;
  }
  return worst;
}

/**
 * Apply every guard's redaction, in catalog order, to the working text.
 * Unlike a naive loop over per-guard reports, each pass sees the previous
 * pass's output, so two overlapping secrets are both removed.
 */
export function redactOutbound(text: string, at: number): { text: string; reports: readonly LeakReport[] } {
  const reports = sweepOutbound(text, at);
  let output = text;
  for (const guard of VAULT_GUARDS) {
    for (const shape of guard.shapes) {
      output = replaceAll(output, shape.pattern, `[REDACTED:${guard.category.toUpperCase()}]`);
    }
  }
  return { text: scrubSecrets(output), reports };
}

/** Whether any report in a sweep is severe enough to hold the text. */
export function shouldHoldOutbound(reports: readonly LeakReport[]): boolean {
  return reports.some((report) => report.severity === "severe");
}

/* ------------------------------------------------------------------ *
 * Rotation and vault hygiene
 * ------------------------------------------------------------------ */

/** Days left before a category's rotation is due (negative when overdue). */
export function rotationDaysLeft(category: VaultCategory, lastRotatedAt: number, now: number): number {
  const guard = GUARD_BY_ID.get(category);
  if (guard === undefined) {
    throw new VaultGuardError(`unknown vault category: ${category}`);
  }
  const due = lastRotatedAt + guard.rotation.cadenceDays * 86_400_000;
  return Math.ceil((due - now) / 86_400_000);
}

/** Whether a category is overdue including its grace window. */
export function rotationOverdue(category: VaultCategory, lastRotatedAt: number, now: number): boolean {
  const guard = GUARD_BY_ID.get(category);
  if (guard === undefined) {
    throw new VaultGuardError(`unknown vault category: ${category}`);
  }
  return rotationDaysLeft(category, lastRotatedAt, now) < -guard.rotation.graceDays;
}

export type RotationState = "ok" | "due-soon" | "overdue" | "never-rotated";

export interface RotationStatus {
  readonly category: VaultCategory;
  readonly lastRotatedAt: number | null;
  readonly daysLeft: number | null;
  readonly state: RotationState;
}

/** Tracks last-rotation times per category and reports what is due. */
export class VaultRotationLedger {
  private readonly lastRotated = new Map<VaultCategory, number>();

  register(category: VaultCategory, at: number): void {
    if (!GUARD_BY_ID.has(category)) {
      throw new VaultGuardError(`unknown vault category: ${category}`);
    }
    if (!Number.isFinite(at) || at < 0) {
      throw new VaultGuardError("rotation timestamp must be a non-negative epoch millisecond value");
    }
    this.lastRotated.set(category, at);
  }

  lastRotatedAt(category: VaultCategory): number | null {
    return this.lastRotated.get(category) ?? null;
  }

  status(category: VaultCategory, now: number, dueSoonDays = 7): RotationStatus {
    const last = this.lastRotated.get(category) ?? null;
    if (last === null) {
      return { category, lastRotatedAt: null, daysLeft: null, state: "never-rotated" };
    }
    const daysLeft = rotationDaysLeft(category, last, now);
    const state: RotationState = rotationOverdue(category, last, now) ? "overdue" : daysLeft <= dueSoonDays ? "due-soon" : "ok";
    return { category, lastRotatedAt: last, daysLeft, state };
  }

  overdue(now: number): readonly VaultCategory[] {
    return VAULT_GUARDS.map((guard) => guard.category).filter((category) => {
      const last = this.lastRotated.get(category);
      return last !== undefined && rotationOverdue(category, last, now);
    });
  }

  neverRotated(): readonly VaultCategory[] {
    return VAULT_GUARDS.map((guard) => guard.category).filter((category) => !this.lastRotated.has(category));
  }

  report(now: number): readonly RotationStatus[] {
    return VAULT_GUARDS.map((guard) => this.status(guard.category, now));
  }
}

/** Facts about one stored vault entry; never includes the secret value. */
export interface VaultEntryFacts {
  readonly ref: string;
  readonly category: VaultCategory;
  readonly lastRotatedAt: number | null;
  readonly backend: "os-vault" | "memory";
}

export type VaultHygieneCode = "rotation-overdue" | "never-rotated" | "memory-backend" | "unknown-category";

export interface VaultHygieneIssue {
  readonly ref: string;
  readonly code: VaultHygieneCode;
  readonly detail: string;
}

/** Static hygiene checks over vault entry metadata. Values are never read. */
export function checkVaultHygiene(entries: readonly VaultEntryFacts[], now: number): readonly VaultHygieneIssue[] {
  const issues: VaultHygieneIssue[] = [];
  for (const entry of entries) {
    if (!GUARD_BY_ID.has(entry.category)) {
      issues.push({ ref: entry.ref, code: "unknown-category", detail: `category ${entry.category} has no vault guard` });
      continue;
    }
    if (entry.backend !== "os-vault") {
      issues.push({ ref: entry.ref, code: "memory-backend", detail: "secret is held by the memory backend, not the OS vault" });
    }
    if (entry.lastRotatedAt === null) {
      issues.push({ ref: entry.ref, code: "never-rotated", detail: "no rotation on record" });
      continue;
    }
    if (rotationOverdue(entry.category, entry.lastRotatedAt, now)) {
      issues.push({ ref: entry.ref, code: "rotation-overdue", detail: `${entry.category} is past its rotation cadence and grace window` });
    }
  }
  return issues;
}

/* ------------------------------------------------------------------ *
 * Stateful sweep and diagnostics
 * ------------------------------------------------------------------ */

/** Stateful sweep wrapper with counters for the posture report. */
export class OutboundSweep {
  private sweeps = 0;
  private leaks = 0;
  private severe = 0;

  inspect(text: string, at: number): { text: string; reports: readonly LeakReport[]; held: boolean } {
    const result = redactOutbound(text, at);
    this.sweeps += 1;
    const worst = worstLeak(result.reports);
    if (worst !== null && worst.severity !== "none") this.leaks += 1;
    if (worst !== null && worst.severity === "severe") this.severe += 1;
    return { text: result.text, reports: result.reports, held: shouldHoldOutbound(result.reports) };
  }

  stats(): { sweeps: number; leaks: number; severe: number; leakRate: number } {
    return {
      sweeps: this.sweeps,
      leaks: this.leaks,
      severe: this.severe,
      leakRate: this.sweeps === 0 ? 0 : Math.round((this.leaks / this.sweeps) * 1000) / 1000,
    };
  }

  reset(): void {
    this.sweeps = 0;
    this.leaks = 0;
    this.severe = 0;
  }
}

export interface VaultGuardDiagnostics {
  readonly guard: VaultCategory;
  readonly category: VaultCategory;
  readonly shapes: number;
  readonly cadenceDays: number;
  readonly ready: boolean;
}

/** Deterministic diagnostics snapshot, one entry per guard. */
export function vaultGuardDiagnostics(): readonly VaultGuardDiagnostics[] {
  return VAULT_GUARDS.map((guard) => ({
    guard: guard.id,
    category: guard.category,
    shapes: guard.shapes.length,
    cadenceDays: guard.rotation.cadenceDays,
    ready:
      guard.shapes.length > 0 &&
      guard.rotation.cadenceDays > 0 &&
      guard.shapes.every((shape) => shape.pattern.source.length > 0 && shape.weight > 0),
  }));
}
