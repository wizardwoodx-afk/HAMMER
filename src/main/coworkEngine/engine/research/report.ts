/**
 * Report compiler (pure rendering).
 *
 * Compiles a dossier into markdown with numeric, apa-lite or inline-link
 * references, renders a coverage snapshot and section bodies, and computes a
 * changelog between two revisions. No file or network IO happens here; the
 * caller persists or exports the returned string.
 */

import type {
  ChangelogEntry,
  Dossier,
  DossierSection,
  ReferenceEntry,
  ReferenceList,
  ReferenceStyle,
  SourceRecord,
} from "./types";
import { truncate } from "./textstats";

/** Compile a reference list in first-use document order. */
export function compileReferences(
  usedInOrder: readonly string[],
  sources: readonly SourceRecord[],
  style: ReferenceStyle,
): ReferenceList {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const entries: ReferenceEntry[] = [];
  const bySource: Record<string, number> = {};
  let index = 1;
  for (const sourceId of usedInOrder) {
    if (bySource[sourceId] !== undefined) continue;
    const source = byId.get(sourceId);
    if (source === undefined) continue;
    const year = source.publishedAt !== null ? new Date(source.publishedAt).getUTCFullYear() : "n.d.";
    const author = source.author ?? source.domain ?? source.title.slice(0, 12);
    const key = `${author.toLowerCase().replace(/[^a-z0-9]/g, "")}${year}`;
    const inline = style === "numeric"
      ? `[${index}]`
      : style === "apa-lite"
        ? `(${author}, ${year})`
        : `[${truncate(source.title, 40)}](${source.url ?? "#"})`;
    const footnote = style === "numeric"
      ? `[${index}] ${source.title}${source.url !== null ? ` — ${source.url}` : ""}`
      : `${author} (${year}). ${source.title}${source.url !== null ? `. ${source.url}` : ""}`;
    entries.push({ key, index, inline, footnote, sourceId, title: source.title, credibility: source.credibility.score });
    bySource[sourceId] = index;
    index += 1;
  }
  return { style, entries, bySource };
}

/** Apply inline citation markers to a sentence. */
export function applyInlineMarkers(
  sentence: string,
  citationIds: readonly string[],
  bySource: Readonly<Record<string, number>>,
  style: ReferenceStyle,
): string {
  if (style === "inline-link") return sentence;
  const markers = citationIds
    .map((id) => bySource[id])
    .filter((index): index is number => index !== undefined)
    .map((index) => (style === "numeric" ? `[${index}]` : `[${index}]`));
  if (markers.length === 0) return sentence;
  return `${sentence} ${markers.slice(0, 3).join(" ")}`;
}

function heading(level: number, title: string): string {
  return `${"#".repeat(level)} ${title}`;
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const head = `| ${headers.join(" | ")} |`;
  const divider = `| ${headers.map(() => "---").join(" | ")} |`;
  return [head, divider, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
}

function bulletList(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

/** Render the full report markdown. */
export function renderDossierMarkdown(
  dossier: Dossier,
  sources: readonly SourceRecord[],
  style: ReferenceStyle = "numeric",
): string {
  const parts: string[] = [];
  parts.push(`# Deep Research: ${truncate(dossier.question, 120)}`);
  parts.push(
    `_Compiled dossier · ${dossier.sections.length} sections · ${sources.length} sources · ` +
      `${dossier.claimCount} claims · overall confidence ${(dossier.overallConfidence * 100).toFixed(0)}% · ` +
      `coverage ${(dossier.coverage.overall * 100).toFixed(0)}%_`,
  );
  parts.push("");

  parts.push(heading(2, "Coverage Snapshot"));
  parts.push("");
  parts.push(table(
    ["aspect", "coverage", "sources covering", "status"],
    dossier.coverage.rows.map((row) => [
      row.aspect,
      `${(row.coverage * 100).toFixed(0)}%`,
      String(row.coveredBy.length),
      row.gap ? "GAP" : row.coverage >= 0.55 ? "covered" : "thin",
    ]),
  ));
  parts.push("");

  const usedInOrder: string[] = [];
  for (const section of dossier.sections) {
    for (const sourceId of section.citations) {
      if (!usedInOrder.includes(sourceId)) usedInOrder.push(sourceId);
    }
  }
  const references = compileReferences(usedInOrder, sources, style);

  for (const section of dossier.sections) {
    parts.push(heading(2, section.title));
    if (section.kind === "evidence" || section.kind === "background") {
      parts.push(`_confidence ${(section.confidence * 100).toFixed(0)}% · coverage ${(section.coverage * 100).toFixed(0)}%_`);
      parts.push("");
    }
    for (const sentence of section.body) {
      parts.push(applyInlineMarkers(sentence, section.citations.slice(0, 3), references.bySource, style));
    }
    for (const note of section.notes) parts.push(`> ${note}`);
    parts.push("");
  }

  if (dossier.openQuestions.length > 0 && !dossier.sections.some((section) => section.kind === "open_questions")) {
    parts.push(heading(2, "Open Questions"));
    parts.push("");
    parts.push(bulletList(dossier.openQuestions));
    parts.push("");
  }

  parts.push(heading(2, "Source Inventory"));
  parts.push("");
  parts.push(sources.length === 0
    ? "_No sources were registered._"
    : bulletList(sources.map((source) => `${source.title}${source.url !== null ? ` (${source.url})` : ""}`)));
  parts.push("");

  if (references.entries.length > 0) {
    parts.push("---");
    parts.push("");
    parts.push(heading(2, "References"));
    parts.push("");
    parts.push(references.entries.map((entry) => entry.footnote).join("\n"));
    parts.push("");
  }

  return parts.join("\n");
}

/** Minimal shape of a previous revision's metadata for changelog diffing. */
export interface PreviousRevisionMeta {
  readonly number: number;
  readonly meta: Readonly<Record<string, unknown>>;
}

/** Compute a changelog between a previous revision and a dossier. */
export function changelogBetween(
  previous: PreviousRevisionMeta,
  dossier: Dossier,
  sections: readonly DossierSection[],
  claimCount: number,
  sourceCount: number,
): readonly ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  const prevTitles = new Set(sectionTitlesOf(previous.meta));
  const currentTitles = new Set(sections.map((section) => section.title));

  for (const section of sections) {
    if (!prevTitles.has(section.title)) {
      entries.push({
        field: "section_added",
        from: "",
        to: section.title,
        detail: `${section.kind} section with ${section.body.length} sentence(s)`,
      });
    }
  }
  for (const title of prevTitles) {
    if (!currentTitles.has(title)) {
      entries.push({ field: "section_removed", from: title, to: "", detail: "dropped in this revision" });
    }
  }

  const previousNumber = numberFromMeta(previous.meta, "claimCount");
  if (previousNumber !== null && previousNumber !== claimCount) {
    entries.push({
      field: "claims",
      from: String(previousNumber),
      to: String(claimCount),
      detail: claimCount > previousNumber ? "corpus gained claims" : "claims dropped",
    });
  }
  const previousSources = numberFromMeta(previous.meta, "sourceCount");
  if (previousSources !== null && previousSources !== sourceCount) {
    entries.push({
      field: "sources",
      from: String(previousSources),
      to: String(sourceCount),
      detail: sourceCount > previousSources ? "new sources ingested" : "sources removed",
    });
  }
  const previousConfidence = numberFromMeta(previous.meta, "overallConfidence");
  if (previousConfidence !== null && Math.abs(previousConfidence - dossier.overallConfidence) >= 0.01) {
    entries.push({
      field: "confidence",
      from: `${(previousConfidence * 100).toFixed(0)}%`,
      to: `${(dossier.overallConfidence * 100).toFixed(0)}%`,
      detail: dossier.overallConfidence > previousConfidence ? "verification improved" : "verification weakened",
    });
  }

  if (entries.length === 0) {
    entries.push({
      field: "recompile",
      from: `v${previous.number}`,
      to: `v${previous.number + 1}`,
      detail: "no material change; recompiled",
    });
  }
  return entries;
}

function sectionTitlesOf(meta: Readonly<Record<string, unknown>>): readonly string[] {
  const raw = meta["sectionTitles"];
  if (!Array.isArray(raw)) return [];
  return raw.filter((title): title is string => typeof title === "string");
}

function numberFromMeta(meta: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = meta[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
