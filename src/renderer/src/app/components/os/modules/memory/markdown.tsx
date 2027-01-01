"use client";

/* ============================================================================
   MEMORY — Mini markdown renderer
   ----------------------------------------------------------------------------
   Doc content is plain markdown-lite: paragraphs, #/##/### headings, - and
   1. lists, pipe tables, indented code blocks, **bold** and `code` inline.
   No external library — a line parser over blocks plus one inline tokenizer.
   ========================================================================= */

import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/* ——— types ——— */

type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string; anchor: string }
  | { type: "para"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "code"; lines: string[] }
  | { type: "table"; header: string[]; rows: string[][] };

export interface HeadingRef {
  level: 1 | 2 | 3;
  text: string;
  anchor: string;
}

/* ——— helpers ——— */

function slug(text: string): string {
  return (
    "md-" +
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
  );
}

const isHeading = (l: string): l is `#` | `##` | `###` | `####` =>
  /^#{1,4}\s/.test(l);
const isUlItem = (l: string) => /^[-*]\s+/.test(l);
const isOlItem = (l: string) => /^\d+\.\s+/.test(l);
const isTableLine = (l: string) => l.trimStart().startsWith("|");
const isCodeLine = (l: string) =>
  /^(\s{2,}|\{|\})/.test(l) && !isHeading(l) && !isUlItem(l) && !isOlItem(l);
const isSeparatorRow = (l: string) => /^\|?\s*:?-{2,}/.test(l.trim());
const cellsOf = (l: string) =>
  l
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/* ——— block parser ——— */

function parse(content: string): Block[] {
  const lines = content.split("\n");
  const blocks: Block[] = [];
  /* two headings with the same text must not share one DOM id: the mini-toc
     would key two rows on it and both would scroll to the first heading */
  const anchorCounts = new Map<string, number>();
  const uniqueAnchor = (text: string): string => {
    const base = slug(text);
    const seen = anchorCounts.get(base) ?? 0;
    anchorCounts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    if (isHeading(line)) {
      const level = Math.min(3, line.match(/^#+/)![0]!.length) as 1 | 2 | 3;
      const text = line.replace(/^#+\s+/, "").trim();
      blocks.push({ type: "heading", level, text, anchor: uniqueAnchor(text) });
      i += 1;
    } else if (isTableLine(line)) {
      const rows: string[][] = [];
      while (i < lines.length && isTableLine(lines[i]!)) {
        if (!isSeparatorRow(lines[i]!)) rows.push(cellsOf(lines[i]!));
        i += 1;
      }
      blocks.push({ type: "table", header: rows.shift() ?? [], rows });
    } else if (isUlItem(line)) {
      const items: string[] = [];
      while (i < lines.length && isUlItem(lines[i]!)) {
        items.push(lines[i]!.replace(/^[-*]\s+/, "").trim());
        i += 1;
      }
      blocks.push({ type: "ul", items });
    } else if (isOlItem(line)) {
      const items: string[] = [];
      while (i < lines.length && isOlItem(lines[i]!)) {
        items.push(lines[i]!.replace(/^\d+\.\s+/, "").trim());
        i += 1;
      }
      blocks.push({ type: "ol", items });
    } else if (isCodeLine(line)) {
      const code: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && isCodeLine(lines[i]!)) {
        code.push(lines[i]!.trim());
        i += 1;
      }
      blocks.push({ type: "code", lines: code });
    } else {
      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        !isHeading(lines[i]!) &&
        !isUlItem(lines[i]!) &&
        !isOlItem(lines[i]!) &&
        !isTableLine(lines[i]!) &&
        !isCodeLine(lines[i]!)
      ) {
        para.push(lines[i]!.trim());
        i += 1;
      }
      blocks.push({ type: "para", text: para.join(" ") });
    }
  }
  return blocks;
}

/* ——— inline tokenizer: **bold** and `code` ——— */

function renderInline(text: string, keyBase: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith("**")) {
      nodes.push(
        <strong key={`${keyBase}-b${k}`} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      nodes.push(
        <code
          key={`${keyBase}-c${k}`}
          className="rounded-[5px] border border-border bg-secondary/70 px-1 py-px font-mono text-[length:var(--t-12)] text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    k += 1;
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/* ——— public API ——— */

/** Headings for the "In this doc" mini-toc. */
export function extractHeadings(content: string): HeadingRef[] {
  return parse(content)
    .filter((b): b is Extract<Block, { type: "heading" }> => b.type === "heading")
    .map(({ level, text, anchor }) => ({ level, text, anchor }));
}

const HEADING_CLASS: Record<1 | 2 | 3, string> = {
  1: "mt-2 text-[length:var(--t-18)] font-semibold tracking-tight text-foreground",
  2: "mt-7 text-[length:var(--t-15)] font-semibold tracking-tight text-foreground",
  3: "mt-5 text-[length:var(--t-13)] font-semibold text-foreground/80",
};

/** Renders doc content as clean monochrome prose. */
export function Markdown({ content, className }: { content: string; className?: string }) {
  const blocks = parse(content);
  return (
    <div className={cn("space-y-3.5 text-[length:var(--t-14)] leading-relaxed text-foreground/85", className)}>
      {blocks.map((block, bi) => {
        const key = `blk-${bi}`;
        switch (block.type) {
          case "heading": {
            const Tag = (block.level === 1 ? "h2" : block.level === 2 ? "h3" : "h4") as
              | "h2"
              | "h3"
              | "h4";
            return (
              <Tag
                key={key}
                id={block.anchor}
                className={cn(HEADING_CLASS[block.level], "scroll-mt-6")}
              >
                {block.text}
              </Tag>
            );
          }
          case "para":
            return <p key={key}>{renderInline(block.text, key)}</p>;
          case "ul":
            return (
              <ul key={key} className="space-y-1.5">
                {block.items.map((item, ii) => (
                  <li key={`${key}-${ii}`} className="flex gap-2.5">
                    <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-foreground/35" />
                    <span>{renderInline(item, `${key}-${ii}`)}</span>
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key} className="space-y-1.5">
                {block.items.map((item, ii) => (
                  <li key={`${key}-${ii}`} className="flex gap-2.5">
                    <span className="mt-px w-4 shrink-0 text-right font-mono text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                      {ii + 1}.
                    </span>
                    <span>{renderInline(item, `${key}-${ii}`)}</span>
                  </li>
                ))}
              </ol>
            );
          case "code":
            return (
              <pre
                key={key}
                className="overflow-x-auto rounded-xl border border-border bg-secondary/40 px-3.5 py-3 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90"
              >
                {block.lines.join("\n")}
              </pre>
            );
          case "table":
            return (
              <div key={key} className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full border-collapse text-[length:var(--t-12)]">
                  <thead>
                    <tr className="bg-secondary/50">
                      {block.header.map((cell, ci) => (
                        <th
                          key={ci}
                          className="border-b border-border px-3 py-2 text-left text-[length:var(--t-11)] font-semibold text-muted-foreground"
                        >
                          {cell}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="odd:bg-secondary/20">
                        {row.map((cell, ci) => (
                          <td
                            key={ci}
                            className={cn(
                              "border-b border-border/60 px-3 py-2 align-top",
                              ci === 0 && "font-medium text-foreground",
                            )}
                          >
                            {renderInline(cell, `${key}-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return <Fragment key={key} />;
        }
      })}
    </div>
  );
}
