/**
 * Format detection and shared text helpers.
 *
 * Each adapter declares signatures. Detection scores them with a noisy-OR
 * combination and dispatches the winner to its parser. All functions are
 * pure string analysis: no fetching, no clock, no side effects.
 */

import {
  classifyActionSafety,
  clamp01,
  err,
  stageFailure,
  tryParseJson,
  ImportErrorCode,
  ImportPipelineStage,
} from "./types.js";
import type {
  FieldTypeValue,
  FormatAdapter,
  FormatCandidate,
  FormatDetection,
  FormatSignature,
  FetchedArtifact,
  ParsedSkill,
  ParsedStep,
  SafetyClassValue,
  SignatureMatch,
  StageResult,
} from "./types.js";

export const DETECT_MIN_CONFIDENCE = 0.45;
export const DETECT_MIN_LEAD = 0.15;

// ---------------------------------------------------------------------------
// Line-level utilities
// ---------------------------------------------------------------------------

export function splitLines(text: string): readonly string[] {
  return text.split(/\r?\n/);
}

export function trimmedNonEmpty(lines: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
}

export function firstNonEmptyLine(text: string): string | null {
  for (const line of splitLines(text)) {
    if (line.trim().length > 0) return line.trim();
  }
  return null;
}

export function headingLevel(line: string): number {
  const match = /^(#{1,6})\s+\S/.exec(line);
  return match ? match[1].length : 0;
}

export function firstHeading(lines: readonly string[], level: number): string | null {
  for (const line of lines) {
    if (headingLevel(line) === level) {
      return line.replace(/^#{1,6}\s+/, "").trim();
    }
  }
  for (const line of lines) {
    const found = headingLevel(line);
    if (found > 0 && found <= level) {
      return line.replace(/^#{1,6}\s+/, "").trim();
    }
  }
  return null;
}

export function sectionUnder(lines: readonly string[], headingPattern: RegExp): readonly string[] {
  const out: string[] = [];
  let captureLevel = 0;
  let capturing = false;
  for (const line of lines) {
    const level = headingLevel(line);
    if (level > 0) {
      if (capturing && level <= captureLevel) break;
      if (!capturing && headingPattern.test(line.replace(/^#{1,6}\s+/, ""))) {
        captureLevel = level;
        capturing = true;
        continue;
      }
    }
    if (capturing) out.push(line);
  }
  return out;
}

export function isListItem(line: string): boolean {
  return /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line);
}

export function listItems(lines: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (!isListItem(line)) continue;
    out.push(line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, "").trim());
  }
  return out;
}

export function firstParagraph(lines: readonly string[]): string {
  const out: string[] = [];
  let started = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (started) break;
      continue;
    }
    if (
      headingLevel(trimmed) > 0 ||
      isListItem(trimmed) ||
      trimmed.startsWith("|") ||
      trimmed.startsWith("```")
    ) {
      if (started) break;
      continue;
    }
    started = true;
    out.push(trimmed);
  }
  return out.join(" ");
}

export function stripMarkdownEmphasis(raw: string): string {
  return raw.replace(/\*\*/g, "").replace(/__/g, "").replace(/`/g, "").replace(/^_+|_+$/g, "").trim();
}

export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return text;
  const lines = splitLines(trimmed);
  if (lines.length < 2) return text;
  const inner = lines.slice(1);
  const last = inner[inner.length - 1].trim();
  if (last === "```" || last.startsWith("```")) {
    inner.pop();
  }
  return inner.join("\n");
}

// ---------------------------------------------------------------------------
// Naming and classification utilities
// ---------------------------------------------------------------------------

export function slugifyKey(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : "skill";
}

export function titleCaseWords(raw: string): string {
  const words = raw
    .replace(/[-_]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return words.length > 0 ? words.join(" ") : "Skill";
}

export function verbFromTitle(title: string): string {
  const first = title.trim().split(/\s+/)[0] ?? "";
  return first.toLowerCase().replace(/[^a-z]/g, "");
}

export function targetFromTitle(title: string): string {
  const parts = title.trim().split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(" ") : title.trim();
}

export function dedupeStrings(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function countOccurrences(text: string, pattern: RegExp): number {
  const global = pattern.global ? pattern : new RegExp(pattern.source, pattern.flags + "g");
  let count = 0;
  let lastIndex = -1;
  while (count < 500) {
    const match = global.exec(text);
    if (match === null) break;
    count++;
    if (match[0].length === 0) {
      if (global.lastIndex === lastIndex) break;
      lastIndex = global.lastIndex;
      global.lastIndex++;
    }
  }
  return count;
}

export function looksLikeUrl(raw: string): boolean {
  return /^https?:\/\/\S+$/i.test(raw.trim());
}

export function hostOf(url: string): string {
  const match = /^https?:\/\/([^/?#\s]+)/i.exec(url.trim());
  return match ? match[1] : "";
}

export function parseKeyValueLine(line: string): { key: string; value: string } | null {
  const trimmed = line.trim();
  const colon = trimmed.indexOf(":");
  const equals = trimmed.indexOf("=");
  let split = -1;
  if (colon > 0 && (equals === -1 || colon < equals)) split = colon;
  else if (equals > 0) split = equals;
  if (split <= 0) return null;
  const key = trimmed.slice(0, split).trim();
  const value = trimmed.slice(split + 1).trim();
  if (key.length === 0) return null;
  return { key, value };
}

export function splitCsvLine(line: string): readonly string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function coerceFieldType(raw: string): FieldTypeValue {
  const word = raw.trim().toLowerCase().replace(/[^a-z]/g, "");
  switch (word) {
    case "string":
    case "str":
    case "text":
    case "path":
    case "url":
    case "date":
      return "string";
    case "number":
    case "num":
    case "int":
    case "integer":
    case "float":
    case "double":
      return "number";
    case "boolean":
    case "bool":
    case "flag":
      return "boolean";
    case "enum":
    case "option":
    case "choice":
    case "oneof":
      return "enum";
    case "list":
    case "array":
    case "items":
    case "rows":
      return "list";
    case "object":
    case "map":
    case "dict":
    case "record":
    case "json":
      return "object";
    default:
      return "string";
  }
}

export function jsonShapeHint(value: unknown): FieldTypeValue {
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "list";
  if (value !== null && typeof value === "object") return "object";
  return "string";
}

export function stepFromLine(
  index: number,
  title: string,
  detail = "",
  conditional = false,
  safety?: SafetyClassValue,
): ParsedStep {
  const cleanTitle = stripMarkdownEmphasis(title);
  const action = verbFromTitle(cleanTitle);
  const target = targetFromTitle(cleanTitle);
  return {
    index,
    title: cleanTitle,
    detail,
    action,
    target,
    conditional,
    safety: safety ?? classifyActionSafety(action),
  };
}

// ---------------------------------------------------------------------------
// Signature evaluation
// ---------------------------------------------------------------------------

export function evaluateSignature(signature: FormatSignature, text: string): SignatureMatch | null {
  let re: RegExp;
  try {
    re = new RegExp(signature.pattern, signature.flags ?? "");
  } catch {
    return null;
  }
  switch (signature.scope) {
    case "anywhere": {
      if (!re.test(text)) return null;
      return { label: signature.label, count: Math.max(1, countOccurrences(text, re)) };
    }
    case "start": {
      const head = text.slice(0, 400);
      return re.test(head) ? { label: signature.label, count: 1 } : null;
    }
    case "first-line": {
      const line = firstNonEmptyLine(text);
      return line !== null && re.test(line) ? { label: signature.label, count: 1 } : null;
    }
    case "per-line": {
      let count = 0;
      for (const line of splitLines(text)) {
        if (re.test(line)) count++;
      }
      return count > 0 ? { label: signature.label, count } : null;
    }
    case "json-shape": {
      return tryParseJson(text) !== null ? { label: signature.label, count: 1 } : null;
    }
    default:
      return null;
  }
}

export function scoreAdapter(adapter: FormatAdapter, text: string): FormatCandidate {
  const matched: SignatureMatch[] = [];
  const missed: string[] = [];
  let survive = 1;
  for (const signature of adapter.signatures) {
    const match = evaluateSignature(signature, text);
    if (match === null) {
      missed.push(signature.label);
      continue;
    }
    matched.push(match);
    survive *= 1 - clamp01(signature.weight);
  }
  const confidence = matched.length === 0 ? 0 : clamp01(1 - survive);
  return { formatId: adapter.id, confidence, matched, missed };
}

export interface DetectOptions {
  readonly minConfidence?: number;
  readonly minLead?: number;
}

export function detectFormat(
  artifact: FetchedArtifact,
  adapters: readonly FormatAdapter[],
  options: DetectOptions = {},
): FormatDetection {
  const minConfidence = options.minConfidence ?? DETECT_MIN_CONFIDENCE;
  const minLead = options.minLead ?? DETECT_MIN_LEAD;
  const text = artifact.text;
  if (text.trim().length === 0) {
    return { artifactId: artifact.id, candidates: [], winner: null, decidedBy: "the artifact is empty" };
  }
  const candidates = adapters
    .map((adapter) => scoreAdapter(adapter, text))
    .sort((a, b) => b.confidence - a.confidence || b.matched.length - a.matched.length);
  const top = candidates.length > 0 ? candidates[0] : null;
  if (top === null || top.confidence < minConfidence) {
    return {
      artifactId: artifact.id,
      candidates,
      winner: null,
      decidedBy:
        candidates.length === 0
          ? "no format adapters were supplied"
          : `no format reached the confidence floor of ${minConfidence} (best: ${candidates[0].formatId} at ${candidates[0].confidence.toFixed(2)})`,
    };
  }
  const second = candidates.length > 1 ? candidates[1] : null;
  if (second !== null && top.confidence - second.confidence < minLead) {
    return {
      artifactId: artifact.id,
      candidates,
      winner: null,
      decidedBy: `ambiguous: ${top.formatId} (${top.confidence.toFixed(2)}) and ${second.formatId} (${second.confidence.toFixed(2)}) are within the ${minLead} decision lead`,
    };
  }
  return {
    artifactId: artifact.id,
    candidates,
    winner: top,
    decidedBy: `${top.formatId} won with ${top.confidence.toFixed(2)} confidence on: ${top.matched
      .map((m) => m.label)
      .join(", ")}`,
  };
}

export function parseWithAdapter(adapter: FormatAdapter, artifact: FetchedArtifact): StageResult<ParsedSkill> {
  if (artifact.text.trim().length === 0) {
    return err(
      stageFailure(
        ImportPipelineStage.Parse,
        ImportErrorCode.EmptyArtifact,
        `the artifact for ${adapter.displayName} is empty`,
        "paste the skill text again; the fetched body came back blank",
      ),
    );
  }
  return adapter.parse(artifact);
}
