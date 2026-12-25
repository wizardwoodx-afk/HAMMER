"use client";

/* ============================================================================
   SPACES & DOCUMENTS — markdown preview
   ----------------------------------------------------------------------------
   A deliberately small renderer for page drafts: headings, paragraphs, lists,
   quotes, rules, fenced code, and inline code / bold / italic / http(s)
   links. Lines in, React elements out — no HTML injection, no new dependency.
   ========================================================================= */

import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { externalAnchorOnClick } from "@/lib/open-external";

type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { t: "para"; text: string }
  | { t: "list"; ordered: boolean; items: string[] }
  | { t: "quote"; text: string }
  | { t: "code"; lang: string; code: string }
  | { t: "hr" };

const FENCE_RE = /^```(\w*)\s*$/;
const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const QUOTE_RE = /^>\s?/;
const LIST_RE = /^\s*([-*]|\d{1,3}[.)])\s+(.*)$/;

function isBlockStart(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line.trim()) ||
    QUOTE_RE.test(line) ||
    LIST_RE.test(line)
  );
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      i += 1;
      const code: string[] = [];
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ t: "code", lang: fence[1] ?? "", code: code.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(4, Math.max(1, heading[1].length)) as 1 | 2 | 3 | 4;
      blocks.push({ t: "heading", level, text: heading[2] });
      i += 1;
      continue;
    }

    if (HR_RE.test(line.trim())) {
      blocks.push({ t: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoted.push(lines[i].replace(QUOTE_RE, ""));
        i += 1;
      }
      blocks.push({ t: "quote", text: quoted.join(" ") });
      continue;
    }

    const list = LIST_RE.exec(line);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const item = LIST_RE.exec(lines[i]);
        if (!item || /\d/.test(item[1]) !== ordered) break;
        items.push(item[2]);
        i += 1;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }

    const paragraph: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paragraph.push(lines[i]);
      i += 1;
    }
    blocks.push({ t: "para", text: paragraph.join(" ") });
  }

  return blocks;
}

const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const token = match[0];
    const key = `${keyPrefix}:${index}`;
    if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="rounded bg-secondary px-1 py-0.5 font-mono text-[0.9em] text-foreground">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (!link) {
        nodes.push(token);
      } else if (/^https?:\/\//i.test(link[2])) {
        nodes.push(
          <a
            key={key}
            href={link[2]}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(event) => externalAnchorOnClick(event, link[2])}
            className="text-ring underline decoration-ring/40 underline-offset-2 hover:decoration-ring"
          >
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(
          <Fragment key={key}>
            {link[1]} <span className="text-muted-foreground">({link[2]})</span>
          </Fragment>,
        );
      }
    }
    last = index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const HEADING_CLASS: Record<1 | 2 | 3 | 4, string> = {
  1: "mt-1 text-xl font-semibold tracking-tight text-foreground",
  2: "mt-1 text-lg font-semibold tracking-tight text-foreground",
  3: "mt-1 text-[length:var(--t-14)] font-semibold text-foreground",
  4: "mt-1 text-[length:var(--t-13)] font-semibold text-muted-foreground",
};

function Heading({ level, children }: { level: 1 | 2 | 3 | 4; children: ReactNode }) {
  const className = HEADING_CLASS[level];
  switch (level) {
    case 1:
      return <h1 className={className}>{children}</h1>;
    case 2:
      return <h2 className={className}>{children}</h2>;
    case 3:
      return <h3 className={className}>{children}</h3>;
    case 4:
      return <h4 className={className}>{children}</h4>;
    default:
      return null;
  }
}

export interface MarkdownPreviewProps {
  content: string;
  className?: string;
}

export function MarkdownPreview({ content, className }: MarkdownPreviewProps) {
  if (!content.trim()) {
    return (
      <p className={cn("text-[length:var(--t-13)] italic text-muted-foreground", className)}>
        Nothing to preview yet.
      </p>
    );
  }

  const blocks = parseBlocks(content);
  return (
    <article
      aria-label="Document preview"
      className={cn("space-y-3 text-[length:var(--t-13)] leading-relaxed text-foreground/90", className)}
    >
      {blocks.map((block, index) => {
        switch (block.t) {
          case "heading":
            return (
              <Heading key={index} level={block.level}>
                {renderInline(block.text, `h${index}`)}
              </Heading>
            );
          case "para":
            return (
              <p key={index} className="text-pretty">
                {renderInline(block.text, `p${index}`)}
              </p>
            );
          case "list": {
            const items = block.items.map((item, itemIndex) => (
              <li key={itemIndex} className="pl-0.5">
                {renderInline(item, `l${index}:${itemIndex}`)}
              </li>
            ));
            const listClass = cn(
              "space-y-1 pl-5 marker:text-muted-foreground",
              block.ordered ? "list-decimal" : "list-disc",
            );
            return block.ordered ? (
              <ol key={index} className={listClass}>
                {items}
              </ol>
            ) : (
              <ul key={index} className={listClass}>
                {items}
              </ul>
            );
          }
          case "quote":
            return (
              <blockquote
                key={index}
                className="border-l-2 border-border pl-3 text-muted-foreground italic"
              >
                {renderInline(block.text, `q${index}`)}
              </blockquote>
            );
          case "code":
            return (
              <pre
                key={index}
                className="overflow-x-auto rounded-lg border border-border bg-secondary/50 p-3 font-mono text-[length:var(--t-12)] leading-relaxed"
              >
                {block.lang && (
                  <span className="mb-1.5 block text-[length:var(--t-11)] text-muted-foreground">
                    {block.lang}
                  </span>
                )}
                <code>{block.code}</code>
              </pre>
            );
          case "hr":
            return <hr key={index} className="border-border" />;
        }
      })}
    </article>
  );
}
