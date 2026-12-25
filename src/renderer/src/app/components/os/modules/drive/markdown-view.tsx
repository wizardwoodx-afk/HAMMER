"use client";

import { Fragment, type ReactNode } from "react";
import { Check } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { externalAnchorOnClick } from "@/lib/open-external";
import { CodeBlock } from "./code-view";

/* ============================================================================
   SELFIMPULSE DRIVE — markdown view
   ----------------------------------------------------------------------------
   A small, deliberate markdown renderer for the drive's documents: headings,
   lists (with task checkboxes), bold / italic / inline code / links,
   blockquotes, tables, rules, and fenced code blocks (which go through the
   viewer's CodeBlock — gutter + copy). No library, no AST — lines in,
   elements out.
   ========================================================================= */

/* ————————————————————————————————————————————————————————
   Block model
   ———————————————————————————————————————————————————————— */

type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { t: "para"; text: string }
  | { t: "list"; ordered: boolean; items: ListItem[] }
  | { t: "quote"; lines: string[] }
  | { t: "code"; code: string; lang?: string }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "hr" };

interface ListItem {
  depth: number;
  text: string;
  /** [x] / [ ] checkbox — null when the item is not a task */
  task: { done: boolean } | null;
}

const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const LIST_RE = /^(\s*)(?:([-*])|(\d{1,3})[.)])\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s*(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```(\S*)\s*$/;

function isTableLine(line: string): boolean {
  return line.trim().startsWith("|") && line.includes("|", 1);
}

function isSeparatorRow(line: string): boolean {
  return /^\|?\s*:?-{2,}.*\|/.test(line) && /-{2,}/.test(line);
}

function splitRow(line: string): string[] {
  return line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    // fenced code
    const fence = line.match(FENCE_RE);
    if (fence) {
      const lang = fence[1] || undefined;
      const buf: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // swallow the closing fence (or EOF)
      blocks.push({ t: "code", code: buf.join("\n"), lang });
      continue;
    }

    // heading
    const h = line.match(HEADING_RE);
    if (h) {
      blocks.push({
        t: "heading",
        level: h[1].length as 1 | 2 | 3 | 4,
        text: h[2].trim(),
      });
      i++;
      continue;
    }

    // horizontal rule
    if (HR_RE.test(line.trim())) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }

    // table — first row + a separator second row
    if (isTableLine(line) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableLine(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ t: "table", head, rows });
      continue;
    }

    // blockquote
    const q = line.match(QUOTE_RE);
    if (q) {
      const buf: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(QUOTE_RE);
        if (!m) break;
        buf.push(m[1]);
        i++;
      }
      blocks.push({ t: "quote", lines: buf });
      continue;
    }

    // list (ordered / unordered, tasks included)
    const li = line.match(LIST_RE);
    if (li) {
      const ordered = li[3] !== undefined;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_RE);
        if (!m) {
          // continuation lines (wrapped text) belong to the previous item
          if (
            items.length > 0 &&
            lines[i].trim() !== "" &&
            !HEADING_RE.test(lines[i]) &&
            !HR_RE.test(lines[i].trim()) &&
            !isTableLine(lines[i]) &&
            !FENCE_RE.test(lines[i])
          ) {
            items[items.length - 1].text += ` ${lines[i].trim()}`;
            i++;
            continue;
          }
          break;
        }
        const depth = Math.floor(m[1].length / 2);
        const task = m[4].match(TASK_RE);
        items.push({
          depth,
          text: task ? task[2] : m[4],
          task: task ? { done: task[1].toLowerCase() === "x" } : null,
        });
        i++;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }

    // paragraph — consecutive plain lines
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !HEADING_RE.test(lines[i]) &&
      !HR_RE.test(lines[i].trim()) &&
      !isTableLine(lines[i]) &&
      !LIST_RE.test(lines[i]) &&
      !QUOTE_RE.test(lines[i]) &&
      !FENCE_RE.test(lines[i])
    ) {
      buf.push(lines[i].trim());
      i++;
    }
    if (buf.length === 0) {
      // guarantee progress on anything unmatched
      buf.push(line.trim());
      i++;
    }
    blocks.push({ t: "para", text: buf.join(" ") });
  }

  return blocks;
}

/* ————————————————————————————————————————————————————————
   Inline — code, bold, italic, links (single-pass alternation)
   ———————————————————————————————————————————————————————— */

const INLINE_RE =
  /(`[^`]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;

export function renderInline(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(<Fragment key={key++}>{text.slice(last, idx)}</Fragment>);
    const tok = m[0];
    if (tok.startsWith("`")) {
      out.push(
        <code
          key={key++}
          className="rounded-md border border-border bg-secondary/60 px-1 py-px font-mono text-[length:var(--t-12)] text-foreground"
        >
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      out.push(
        <strong key={key++} className="font-semibold text-foreground">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else if (tok.startsWith("*")) {
      out.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    } else {
      const link = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      /* only real web/mail targets become anchors: `javascript:`, `file:`
         and friends would execute in the renderer's origin */
      const href = link && /^(https?:|mailto:)/i.test(link[2].trim()) ? link[2].trim() : null;
      if (link && href) {
        out.push(
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => externalAnchorOnClick(event, href)}
            className="text-ring underline decoration-ring/40 underline-offset-2 hover:decoration-ring"
          >
            {link[1]}
          </a>,
        );
      } else {
        out.push(<Fragment key={key++}>{tok}</Fragment>);
      }
    }
    last = idx + tok.length;
  }
  if (last < text.length) out.push(<Fragment key={key}>{text.slice(last)}</Fragment>);
  return out;
}

/* ————————————————————————————————————————————————————————
   Blocks
   ———————————————————————————————————————————————————————— */

function Heading({ level, text }: { level: 1 | 2 | 3 | 4; text: string }) {
  const cls = {
    1: "mt-2 mb-3 border-b border-border pb-2 text-[length:var(--t-20)] font-semibold tracking-tight text-foreground",
    2: "mt-6 mb-2 text-[length:var(--t-15)] font-semibold tracking-tight text-foreground",
    3: "mt-5 mb-1.5 text-[length:var(--t-14)] font-semibold text-foreground",
    4: "mt-4 mb-1 text-[length:var(--t-13)] font-semibold text-muted-foreground",
  }[level];
  const Tag = (`h${Math.min(level + 1, 6)}` as unknown) as "h2";
  return <Tag className={cls}>{renderInline(text)}</Tag>;
}

function ListBlock({ ordered, items }: { ordered: boolean; items: ListItem[] }) {
  return (
    <ul className="my-2.5 space-y-1">
      {items.map((item, i) => (
        <li
          key={i}
          className="flex items-start gap-2 text-[length:var(--t-13)] leading-relaxed text-foreground/90"
          style={{ paddingLeft: `${item.depth * 16}px` }}
        >
          {item.task ? (
            <span
              className={cn(
                "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border",
                item.task.done
                  ? "border-success/40 bg-success/15 text-success"
                  : "border-border bg-secondary/40",
              )}
              aria-label={item.task.done ? "done" : "not done"}
            >
              {item.task.done && <Check className="size-2.5" strokeWidth={3} aria-hidden />}
            </span>
          ) : ordered ? (
            <span
              aria-hidden
              className="mt-px w-4 shrink-0 text-right font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground"
            >
              {i + 1}.
            </span>
          ) : (
            <span
              aria-hidden
              className="mt-[7px] size-1 shrink-0 rounded-full bg-muted-foreground/50"
            />
          )}
          <span className={cn("min-w-0", item.task?.done && "text-muted-foreground")}>
            {renderInline(item.text)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function TableBlock({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="my-3 overflow-x-auto rounded-xl border border-border">
      <table className="w-full border-collapse text-[length:var(--t-12)]">
        <thead>
          <tr className="bg-secondary/60">
            {head.map((cell, i) => (
              <th
                key={i}
                scope="col"
                className="border-b border-border px-2.5 py-1.5 text-left text-[length:var(--t-11)] font-semibold text-muted-foreground"
              >
                {renderInline(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className="transition-colors hover:bg-accent/40">
              {row.map((cell, c) => (
                <td
                  key={c}
                  className="border-b border-border/60 px-2.5 py-1.5 align-top text-foreground/90"
                >
                  {renderInline(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The view
   ———————————————————————————————————————————————————————— */

export function MarkdownView({
  source,
  filename,
}: {
  source: string;
  filename?: string;
}) {
  const blocks = parseBlocks(source);
  return (
    <div className="markdown-view">
      {blocks.map((block, i) => {
        switch (block.t) {
          case "heading":
            return <Heading key={i} level={block.level} text={block.text} />;
          case "para":
            return (
              <p key={i} className="my-2.5 text-[length:var(--t-13)] leading-relaxed text-foreground/90">
                {renderInline(block.text)}
              </p>
            );
          case "list":
            return <ListBlock key={i} ordered={block.ordered} items={block.items} />;
          case "quote":
            return (
              <blockquote
                key={i}
                className="my-3 border-l-2 border-border pl-3 text-[length:var(--t-13)] italic leading-relaxed text-muted-foreground"
              >
                {block.lines.map((line, j) => (
                  <p key={j}>{renderInline(line)}</p>
                ))}
              </blockquote>
            );
          case "code":
            return (
              <CodeBlock key={i} code={block.code} language={block.lang} filename={filename} />
            );
          case "table":
            return <TableBlock key={i} head={block.head} rows={block.rows} />;
          case "hr":
            return <hr key={i} className="my-5 border-border" />;
          default:
            return null;
        }
      })}
    </div>
  );
}
