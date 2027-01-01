/**
 * Document intelligence engine: content-type detection, structural
 * extraction, and format-aware conversion used by tools, the context
 * builder, and verification. Pure transforms — no filesystem access here.
 */

export type DetectedFormat =
  | "text/markdown"
  | "text/plain"
  | "application/json"
  | "application/x-ndjson"
  | "text/csv"
  | "text/tab-separated-values"
  | "text/html"
  | "application/yaml"
  | "application/xml"
  | "image/svg+xml"
  | "application/pdf"
  | "binary";

export interface FormatDetection {
  readonly format: DetectedFormat;
  readonly confidence: "extension" | "content" | "fallback";
  readonly detail: string;
}

const EXTENSION_MAP: Readonly<Record<string, DetectedFormat>> = {
  md: "text/markdown", markdown: "text/markdown",
  txt: "text/plain", log: "text/plain",
  json: "application/json", jsonl: "application/x-ndjson", ndjson: "application/x-ndjson",
  csv: "text/csv", tsv: "text/tab-separated-values",
  html: "text/html", htm: "text/html",
  yaml: "application/yaml", yml: "application/yaml",
  xml: "application/xml",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

export function detectByExtension(name: string): DetectedFormat | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return EXTENSION_MAP[ext] ?? null;
}

/** Content sniffing for extensionless or mislabeled files. */
export function detectByContent(head: string): FormatDetection {
  const trimmed = head.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    // Could be JSON or NDJSON: check multi-line object separation.
    const lines = trimmed.split("\n");
    if (lines.length > 1 && lines.every((line) => line.trim().length === 0 || line.trim().startsWith("{") || line.trim().endsWith("}"))) {
      const jsonCandidate = lines.find((line) => line.trim().length > 0) ?? "";
      try {
        JSON.parse(jsonCandidate);
        return { format: "application/x-ndjson", confidence: "content", detail: "newline-delimited JSON objects" };
      } catch {
        // fall through
      }
    }
    try {
      JSON.parse(trimmed);
      return { format: "application/json", confidence: "content", detail: "parses as JSON" };
    } catch {
      // fall through
    }
  }
  if (/^<!doctype html/iu.test(trimmed) || /^<html[\s>]/iu.test(trimmed)) {
    return { format: "text/html", confidence: "content", detail: "html document root" };
  }
  if (trimmed.startsWith("<?xml") || /^<[\w:.-]+\s/u.test(trimmed)) {
    return { format: "application/xml", confidence: "content", detail: "xml prolog or root element" };
  }
  if (/^---\s*$/mu.test(head) && head.includes("\n---")) {
    return { format: "text/markdown", confidence: "content", detail: "yaml frontmatter detected" };
  }
  if (trimmed.startsWith("%PDF")) {
    return { format: "application/pdf", confidence: "content", detail: "pdf header" };
  }
  if (trimmed.startsWith("<svg") || /^<\?xml[\s\S]*?<svg/u.test(trimmed)) {
    return { format: "image/svg+xml", confidence: "content", detail: "svg root" };
  }
  // CSV heuristic: multiple lines, consistent comma count, no long prose.
  const lines = head.split("\n").filter((line) => line.trim().length > 0).slice(0, 5);
  if (lines.length >= 2) {
    const commaCounts = lines.map((line) => (line.match(/,/gu) ?? []).length);
    const consistent = commaCounts.every((count) => count === commaCounts[0] && count >= 1);
    const tabCounts = lines.map((line) => (line.match(/\t/gu) ?? []).length);
    const tabConsistent = tabCounts.every((count) => count === tabCounts[0] && count >= 1);
    if (tabConsistent && (tabCounts[0] ?? 0) >= 1) {
      return { format: "text/tab-separated-values", confidence: "content", detail: "consistent tab separators" };
    }
    if (consistent && lines.every((line) => line.length < 2000) && !/[.!?]\s+[A-Z]/u.test(lines[0] ?? "")) {
      return { format: "text/csv", confidence: "content", detail: "consistent comma separators" };
    }
  }
  // Markdown heuristics: headings, emphasis, links, lists.
  let mdScore = 0;
  if (/^#{1,6}\s+\S/mu.test(head)) mdScore += 2;
  if (/\*\*[^*\n]+\*\*/u.test(head)) mdScore += 1;
  if (/^[-*+]\s+\S/mu.test(head)) mdScore += 1;
  if (/\[[^\]]+\]\([^)]+\)/u.test(head)) mdScore += 2;
  if (/^>\s+\S/mu.test(head)) mdScore += 1;
  if (/^```/mu.test(head)) mdScore += 2;
  if (mdScore >= 3) {
    return { format: "text/markdown", confidence: "content", detail: `markdown markers (score ${mdScore})` };
  }
  if (head.includes("\u0000") || /[\u0000-\u0008\u000e-\u001f]/u.test(head.slice(0, 512))) {
    return { format: "binary", confidence: "content", detail: "control bytes present" };
  }
  return { format: "text/plain", confidence: "fallback", detail: "no structural markers" };
}

/** Combined detection: extension first, content confirms/overrides. */
export function detectFormat(name: string, head: string): FormatDetection {
  const byExt = detectByExtension(name);
  const byContent = detectByContent(head);
  if (byExt !== null && byExt === byContent.format) {
    return { format: byExt, confidence: "extension", detail: `extension and content agree (${byContent.detail})` };
  }
  if (byExt !== null && (byContent.confidence === "fallback" || byContent.format === "text/plain")) {
    return { format: byExt, confidence: "extension", detail: "extension trusted; content is plain text" };
  }
  if (byContent.confidence === "content") {
    return byContent;
  }
  return byExt !== null ? { format: byExt, confidence: "extension", detail: "extension with unhelpful content" } : byContent;
}

/* ------------------------------------------------------------------ *
 * Outline extraction: structural map of a document without full content.
 * ------------------------------------------------------------------ */

export interface OutlineEntry {
  readonly level: number;
  readonly text: string;
  readonly lineNo: number;
}

export function markdownOutline(text: string, maxEntries = 200): readonly OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length && entries.length < maxEntries; i += 1) {
    const line = lines[i]!;
    if (/^```/u.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (match !== null) {
      entries.push({ level: match[1]!.length, text: match[2]!.trim().slice(0, 200), lineNo: i + 1 });
    }
  }
  return entries;
}

export interface JsonOutline {
  readonly kind: "object" | "array" | "scalar";
  readonly keys: readonly string[];
  readonly length: number | null;
  readonly depth: number;
  readonly preview: string;
}

export function jsonOutline(text: string): JsonOutline | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return describeJson(parsed, 0);
}

function describeJson(value: unknown, depth: number): JsonOutline {
  if (Array.isArray(value)) {
    return {
      kind: "array",
      keys: value.length > 0 && value[0] !== null && typeof value[0] === "object" && !Array.isArray(value[0])
        ? Object.keys(value[0] as Record<string, unknown>).slice(0, 30)
        : [],
      length: value.length,
      depth: depth + 1,
      preview: `[${value.length} item${value.length === 1 ? "" : "s"}]`,
    };
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return {
      kind: "object",
      keys: keys.slice(0, 30),
      length: keys.length,
      depth: depth + 1,
      preview: `{${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ", …" : ""}}`,
    };
  }
  return { kind: "scalar", keys: [], length: null, depth, preview: String(value).slice(0, 80) };
}

/* ------------------------------------------------------------------ *
 * Plain-text conversion for context embedding.
 * ------------------------------------------------------------------ */

export interface ToPlainTextOptions {
  readonly maxChars: number;
  readonly includeLinks: boolean;
}

export function htmlToPlainText(html: string, options: ToPlainTextOptions = { maxChars: 50_000, includeLinks: true }): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/giu, "")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/giu, "\n")
    .replace(/<li[^>]*>/giu, "- ")
    .replace(/<[^>]+>/gu, "");
  if (options.includeLinks) {
    // Restore link targets that were stripped with the tags.
    const links: string[] = [];
    html.replace(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu, (_match, href: string, label: string) => {
      links.push(`${label.replace(/<[^>]+>/gu, "").trim()} <${href}>`);
      return "";
    });
    if (links.length > 0) {
      text = `${text}\n\n[links]\n${links.slice(0, 30).map((link) => `- ${link}`).join("\n")}`;
    }
  }
  text = text
    .replace(/&nbsp;/gu, " ")
    .replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return text.slice(0, options.maxChars);
}

export function markdownToPlainText(markdown: string, maxChars = 60_000): string {
  return markdown
    .replace(/```[\s\S]*?```/gu, (block) => block.slice(0, 2000))
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\*([^*]+)\*/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/gu, "$1 ($2)")
    .replace(/^>\s+/gmu, "")
    .slice(0, maxChars);
}

/* ------------------------------------------------------------------ *
 * Chunking: bounded segments for embedding/search/review.
 * ------------------------------------------------------------------ */

export interface TextChunk {
  readonly index: number;
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
}

export function chunkByLines(text: string, linesPerChunk = 80, overlap = 0): readonly TextChunk[] {
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  const chunks: TextChunk[] = [];
  const step = Math.max(1, linesPerChunk - overlap);
  for (let start = 0; start < lines.length; start += step) {
    const slice = lines.slice(start, start + linesPerChunk);
    if (slice.length === 0) {
      break;
    }
    chunks.push({
      index: chunks.length,
      text: slice.join("\n"),
      startLine: start + 1,
      endLine: start + slice.length,
    });
    if (start + linesPerChunk >= lines.length) {
      break;
    }
  }
  return chunks;
}

export function chunkMarkdownBySections(markdown: string, maxChunkChars = 8000): readonly TextChunk[] {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  const boundaries: number[] = [0];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^```/u.test(lines[i]!.trim())) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^#{1,3}\s+/u.test(lines[i]!)) {
      boundaries.push(i);
    }
  }
  boundaries.push(lines.length);
  const chunks: TextChunk[] = [];
  for (let b = 0; b + 1 < boundaries.length; b += 1) {
    const start = boundaries[b]!;
    const end = boundaries[b + 1]!;
    let currentStart = start;
    let currentLength = 0;
    for (let i = start; i < end; i += 1) {
      const lineLength = lines[i]!.length + 1;
      if (currentLength + lineLength > maxChunkChars && i > currentStart) {
        chunks.push({
          index: chunks.length,
          text: lines.slice(currentStart, i).join("\n"),
          startLine: currentStart + 1,
          endLine: i,
        });
        currentStart = i;
        currentLength = 0;
      }
      currentLength += lineLength;
    }
    if (end > currentStart) {
      chunks.push({
        index: chunks.length,
        text: lines.slice(currentStart, end).join("\n"),
        startLine: currentStart + 1,
        endLine: end,
      });
    }
  }
  return chunks.filter((chunk) => chunk.text.trim().length > 0);
}

/** Summary stats used by the context builder to budget embeddings. */
export function textStats(text: string): { chars: number; words: number; lines: number; paragraphs: number } {
  const lines = text.length === 0 ? 0 : text.replace(/\r\n/gu, "\n").split("\n").length;
  const words = text.split(/\s+/u).filter((word) => word.length > 0).length;
  const paragraphs = text.split(/\n\s*\n/u).filter((block) => block.trim().length > 0).length;
  return { chars: text.length, words, lines, paragraphs };
}
