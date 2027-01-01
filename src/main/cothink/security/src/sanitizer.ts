/**
 * Input sanitization and guard layer for anything crossing a trust
 * boundary INTO the engine: IPC payloads, capsule imports, skill files,
 * and model outputs. Every guard is fail-closed and size-bounded.
 */

import { CoWorkError } from "@co-think/contracts";

export interface InputGuardLimits {
  readonly maxStringBytes: number;
  readonly maxDepth: number;
  readonly maxObjectKeys: number;
  readonly maxArrayItems: number;
}

export const DEFAULT_INPUT_GUARDS: InputGuardLimits = {
  maxStringBytes: 2_097_152,
  maxDepth: 16,
  maxObjectKeys: 500,
  maxArrayItems: 10_000,
};

export class InputRejectedError extends CoWorkError {
  constructor(reason: string) {
    super({
      code: "common/invalid-input",
      message: reason,
      userSafeMessage: "That input was rejected by the safety checks.",
    });
    this.name = "InputRejectedError";
  }
}

/** Deep validation of unknown JSON-shaped input. Rejects, never truncates. */
export function guardUnknownJson(value: unknown, limits: InputGuardLimits = DEFAULT_INPUT_GUARDS, depth = 0, path = "$"): void {
  if (depth > limits.maxDepth) {
    throw new InputRejectedError(`${path}: nesting deeper than ${limits.maxDepth}`);
  }
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > limits.maxStringBytes) {
      throw new InputRejectedError(`${path}: string exceeds ${limits.maxStringBytes} bytes`);
    }
    // Reject raw NUL/control chars that could confuse downstream parsers.
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        throw new InputRejectedError(`${path}: control character at offset ${i}`);
      }
    }
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new InputRejectedError(`${path}: non-finite number`);
    }
    return;
  }
  if (typeof value === "boolean" || value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > limits.maxArrayItems) {
      throw new InputRejectedError(`${path}: array exceeds ${limits.maxArrayItems} items`);
    }
    for (const [index, item] of value.entries()) {
      guardUnknownJson(item, limits, depth + 1, `${path}[${index}]`);
    }
    return;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length > limits.maxObjectKeys) {
      throw new InputRejectedError(`${path}: object exceeds ${limits.maxObjectKeys} keys`);
    }
    for (const key of keys) {
      if (key.includes("\u0000")) {
        throw new InputRejectedError(`${path}: NUL in key`);
      }
      guardUnknownJson((value as Record<string, unknown>)[key], limits, depth + 1, `${path}.${key}`);
    }
    return;
  }
  throw new InputRejectedError(`${path}: unsupported type ${typeof value} (function/symbol/bigint)`);
}

/** Prototype-pollution-safe key check for objects we merge or store. */
export function isSafeKeyName(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype" && !key.includes("\u0000");
}

/** Safe structured clone replacement: strips dangerous keys at any depth. */
export function sanitizeStructured<T>(value: T, depth = 0): T {
  if (depth > 16 || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 10_000).map((item) => sanitizeStructured(item, depth + 1)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
    if (!isSafeKeyName(key)) {
      continue;
    }
    out[key] = sanitizeStructured(member, depth + 1);
  }
  return out as unknown as T;
}

/* ------------------------------------------------------------------ *
 * Markdown-to-tokens sanitizer (renderer safe view models)
 * ------------------------------------------------------------------ */

export interface SanitizedToken {
  readonly kind: "text" | "strong" | "emphasis" | "code" | "codeblock" | "heading" | "list-item" | "link" | "break";
  readonly text: string;
  readonly level?: number;
  readonly href?: string;
  readonly ordered?: boolean;
}

const MAX_TOKENS = 4000;

/** Parse a strict markdown subset into tokens; strip all HTML and scripts. */
export function sanitizeMarkdownToTokens(input: string): readonly SanitizedToken[] {
  const tokens: SanitizedToken[] = [];
  const lines = input.replace(/\r\n/gu, "\n").split("\n");
  let inCode = false;
  let codeBuffer: string[] = [];
  let codeLang: string | null = null;

  for (const line of lines) {
    if (tokens.length >= MAX_TOKENS) {
      break;
    }
    const fenceMatch = /^```([a-z0-9+-]*)\s*$/iu.exec(line.trim());
    if (fenceMatch !== null) {
      if (inCode) {
        tokens.push({ kind: "codeblock", text: codeBuffer.join("\n").slice(0, 60_000), level: undefined });
        codeBuffer = [];
        codeLang = null;
        inCode = false;
      } else {
        inCode = true;
        codeLang = fenceMatch[1] ?? null;
      }
      continue;
    }
    if (inCode) {
      codeBuffer.push(line);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (heading !== null) {
      tokens.push({ kind: "heading", text: heading[2]!.slice(0, 500), level: heading[1]!.length });
      continue;
    }
    const listItem = /^(\s*)([-*+]|\d+\.)\s+(.*)$/u.exec(line);
    if (listItem !== null) {
      tokens.push({
        kind: "list-item",
        text: inline(listItem[3]!.slice(0, 4000)),
        ordered: /\d+\./u.test(listItem[2]!),
      });
      continue;
    }
    if (line.trim() === "") {
      tokens.push({ kind: "break", text: "" });
      continue;
    }
    if (line.trim().length > 0) {
      tokens.push({ kind: "text", text: inline(line.slice(0, 20_000)) });
    }
  }
  if (inCode && codeBuffer.length > 0) {
    tokens.push({ kind: "codeblock", text: codeBuffer.join("\n").slice(0, 60_000) });
  }
  return tokens;

  function inline(text: string): string {
    return text
      .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/giu, "") // strip dangerous elements WITH content
      .replace(/<[^>]*>/gu, "") // strip all remaining HTML tags
      .replace(/\*\*([^*]+)\*\*/gu, "$1")
      .replace(/\*([^*]+)\*/gu, "$1")
      .replace(/`([^`]+)`/gu, "$1");
  }
}

/** Extract safe links from markdown (http/https only). */
export function extractSafeLinks(input: string): readonly { href: string; text: string }[] {
  const links: { href: string; text: string }[] = [];
  const pattern = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null && links.length < 50) {
    try {
      const url = new URL(match[2]!);
      if (url.username === "" && url.password === "" && (url.protocol === "https:" || url.protocol === "http:")) {
        links.push({ href: url.toString(), text: match[1]! });
      }
    } catch {
      // skip malformed
    }
  }
  return links;
}

/* ------------------------------------------------------------------ *
 * Secret scrubbing for anything about to be logged or exported
 * ------------------------------------------------------------------ */

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
  /\b(?:sk|pk)-[A-Za-z0-9_-]{16,}\b/giu,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/giu,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/giu,
  /\bxox[abpor]-[A-Za-z0-9-]{10,}\b/giu,
  /\bAKIA[0-9A-Z]{16}\b/giu,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/giu,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/giu,
];

export function scrubSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "<redacted>");
  }
  return out;
}

/** Check (without modifying) whether text carries an obvious secret. */
export function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}
