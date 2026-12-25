"use client";

/* ============================================================================
   GUIDE — Manual markdown renderer
   ----------------------------------------------------------------------------
   Article bodies are markdown-lite written for the operating manual: ##/###/####
   headings, paragraphs, **bold**, `inline code`, > blockquotes, - and 1. lists,
   pipe tables, and ``` fenced code blocks with a language caption. A line
   parser over blocks plus one inline tokenizer — no external library.
   ========================================================================= */

import { Fragment, type ReactNode } from "react";
import { Check, Copy } from '@/components/ui/icons';
import { useState } from "react";
import { cn } from "@/lib/utils";

/* ——— types ——— */

type Block =
  | { type: "heading"; level: 2 | 3 | 4; text: string }
  | { type: "para"; text: string }
  | { type: "quote"; lines: string[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "code"; lang: string; lines: string[] }
  | { type: "table"; header: string[]; rows: string[][] };

/* ——— line classification ——— */

const isFence = (l: string) => l.trimStart().startsWith("```");
const isHeading = (l: string) => /^#{2,4}\s/.test(l);
const isQuote = (l: string) => /^>\s?/.test(l);
const isUlItem = (l: string) => /^[-*]\s+/.test(l);
const isOlItem = (l: string) => /^\d+\.\s+/.test(l);
const isTableLine = (l: string) => l.trimStart().startsWith("|");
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
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    if (isFence(line)) {
      const lang = line.trim().replace(/^```/, "").trim() || "text";
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !isFence(lines[i]!)) {
        code.push(lines[i]!);
        i += 1;
      }
      i += 1; // closing fence
      blocks.push({ type: "code", lang, lines: code });
    } else if (isHeading(line)) {
      const level = line.match(/^#+/)![0]!.length as 2 | 3 | 4;
      blocks.push({ type: "heading", level, text: line.replace(/^#+\s+/, "").trim() });
      i += 1;
    } else if (isQuote(line)) {
      const quote: string[] = [];
      while (i < lines.length && isQuote(lines[i]!)) {
        quote.push(lines[i]!.replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "quote", lines: quote });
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
    } else {
      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        !isFence(lines[i]!) &&
        !isHeading(lines[i]!) &&
        !isQuote(lines[i]!) &&
        !isTableLine(lines[i]!) &&
        !isUlItem(lines[i]!) &&
        !isOlItem(lines[i]!)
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
          className="rounded-full border border-border bg-secondary/70 px-1.5 py-px font-mono text-[length:var(--t-12)] text-foreground"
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

/* ——— code block with language caption + copy ——— */

function CodeBlock({ lang, lines }: { lang: string; lines: string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      ?.writeText(lines.join("\n"))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      })
      .catch(() => undefined);
  };
  return (
    <figure className="overflow-hidden rounded-xl border border-border bg-secondary/60">
      <figcaption className="flex items-center justify-between border-b border-border/70 px-3 py-1.5">
        <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
          {lang}
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy code"
          className="flex items-center gap-1 rounded-[var(--shape-control)] px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition duration-200 ease-out hover:bg-secondary hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {copied ? <Check className="size-3" strokeWidth={2} /> : <Copy className="size-3" strokeWidth={2} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </figcaption>
      <pre className="scrollbar-minimal overflow-x-auto px-3.5 py-3 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90">
        {lines.join("\n")}
      </pre>
    </figure>
  );
}

/* ——— heading treatment: h2 is the uppercase section label ——— */

const HEADING_CLASS: Record<2 | 3 | 4, string> = {
  2: "mt-8 text-[length:var(--t-11)] font-semibold text-muted-foreground",
  3: "mt-6 text-[length:var(--t-15)] font-semibold tracking-tight text-foreground",
  4: "mt-4 text-[length:var(--t-13)] font-medium text-foreground/85",
};

/* ——— public API ——— */

/** Renders a manual article body as calm 14px monochrome prose. */
export function ManualMarkdown({ content, className }: { content: string; className?: string }) {
  const blocks = parse(content);
  return (
    <div className={cn("space-y-4 text-[length:var(--t-14)] leading-7 text-foreground/85", className)}>
      {blocks.map((block, bi) => {
        const key = `gb-${bi}`;
        switch (block.type) {
          case "heading": {
            const Tag = (`h${block.level}` as "h2" | "h3" | "h4");
            return (
              <Tag key={key} className={cn(HEADING_CLASS[block.level], "scroll-mt-24")}>
                {block.text}
              </Tag>
            );
          }
          case "para":
            return <p key={key}>{renderInline(block.text, key)}</p>;
          case "quote":
            return (
              <blockquote
                key={key}
                className="rounded-r-md border-l-2 border-ring/50 bg-secondary/30 py-1.5 pl-4 pr-3 text-[length:var(--t-14)] italic text-foreground/75"
              >
                {block.lines.map((l, li) => (
                  <p key={li}>{renderInline(l, `${key}-${li}`) || "\u00A0"}</p>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={key} className="space-y-1.5">
                {block.items.map((item, ii) => (
                  <li key={`${key}-${ii}`} className="flex gap-2.5">
                    <span aria-hidden className="mt-[11px] size-1 shrink-0 rounded-full bg-foreground/35" />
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
                    <span className="mt-px w-4 shrink-0 text-right font-mono text-[length:var(--t-12)] tabular-nums leading-7 text-muted-foreground">
                      {ii + 1}.
                    </span>
                    <span>{renderInline(item, `${key}-${ii}`)}</span>
                  </li>
                ))}
              </ol>
            );
          case "code":
            return <CodeBlock key={key} lang={block.lang} lines={block.lines} />;
          case "table":
            return (
              <div key={key} className="scrollbar-minimal overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-[length:var(--t-13)]">
                  <thead>
                    <tr className="bg-secondary/50">
                      {block.header.map((cell, ci) => (
                        <th
                          key={ci}
                          className="border-b border-border px-3 py-2 text-left text-[length:var(--t-11)] font-semibold text-muted-foreground"
                        >
                          {renderInline(cell, `${key}-h-${ci}`)}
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
                              "border-b border-border/60 px-3 py-2 align-top leading-6",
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
