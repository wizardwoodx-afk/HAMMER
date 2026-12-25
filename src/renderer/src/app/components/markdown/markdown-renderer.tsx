"use client";

import { Suspense, isValidElement, lazy, memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { externalAnchorOnClick } from "@/lib/open-external";
import { TableBlock } from "./table-block";

/* CodeBlock (Prism, its grammars, the foundry theme) is the heaviest thing an
   answer can pull in and most answers never contain a code fence: the module
   loads on the first block, the plain fallback below renders meanwhile. */
const CodeBlock = lazy(() =>
  import("./code-block").then((mod) => ({ default: mod.CodeBlock })),
);

/** The code a lazy CodeBlock has not arrived for yet: same frame, no colors. */
function PlainCode({ code, language }: { code: string; language?: string }) {
  return (
    <div className="panel-inset my-4 overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3">
        <span className="shrink-0 text-[length:var(--t-11)] font-medium text-muted-foreground">
          {language?.trim() || "text"}
        </span>
      </div>
      <pre dir="ltr" className="overflow-auto p-4 font-mono text-[length:var(--t-11)] leading-[1.7]">
        {code}
      </pre>
    </div>
  );
}

/** Module-level so hundreds of stream re-renders never recreate the plugin list. */
const REMARK_PLUGINS = [remarkGfm];

/** Flatten a react-markdown code child back into raw text. */
function toText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) {
    return (node as ReactNode[]).map((child) => toText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return toText(node.props.children);
  }
  return "";
}

function extractLanguage(className: string | undefined): string | undefined {
  return /language-([\w-]+)/.exec(className ?? "")?.[1];
}

function buildComponents(compact: boolean): Components {
  return {
    p: ({ children }) => (
      <p
        className={cn(
          "mb-3.5 text-[length:var(--t-15)] leading-relaxed last:mb-0",
          compact && "mb-3 text-[length:var(--t-14)]",
        )}
      >
        {children}
      </p>
    ),

    h1: ({ children }) => (
      <h1 className="mb-3 mt-6 font-serif text-[length:var(--t-22)] leading-[26px] tracking-tight first:mt-0">
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mb-3 mt-6 font-serif text-[length:var(--t-22)] leading-[26px] tracking-tight first:mt-0">
        <span className="mr-2 text-primary">/</span>
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="text-micro-lg mb-2 mt-5 text-foreground/80">{children}</h3>
    ),
    h4: ({ children }) => (
      <h4 className="text-micro-lg mb-2 mt-5 text-foreground/80">{children}</h4>
    ),

    strong: ({ children }) => (
      <strong className="font-semibold text-foreground">{children}</strong>
    ),
    em: ({ children }) => (
      <em className="font-serif text-[1.05em] italic">{children}</em>
    ),

    a: ({ children, href }) => {
      const external =
        typeof href === "string" && /^(?:https?:\/\/|mailto:)/i.test(href);
      return (
        <a
          href={href}
          className="text-primary underline decoration-primary/30 underline-offset-[3px] transition-colors hover:decoration-primary"
          {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
          {...(external && typeof href === "string"
            ? { onClick: (event: { preventDefault: () => void }) => externalAnchorOnClick(event, href) }
            : {})}
        >
          {children}
        </a>
      );
    },

    ul: ({ children }) => (
      <ul className="my-3 list-none space-y-1.5 pl-4 [&_li]:before:mr-2 [&_li]:before:align-middle [&_li]:before:text-[length:var(--t-11)] [&_li]:before:text-primary/70 [&_li]:before:content-['▸'] [&_li:has(input)]:before:content-none">
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className="my-3 list-decimal space-y-1.5 pl-5 marker:font-mono marker:text-[length:var(--t-11)] marker:text-primary/70">
        {children}
      </ol>
    ),

    blockquote: ({ children }) => (
      <blockquote className="my-4 rounded-r-md border-l-2 border-primary/50 bg-primary/5 py-2.5 pr-3 pl-4 font-serif text-[length:var(--t-15)] text-muted-foreground italic">
        {children}
      </blockquote>
    ),

    hr: () => <div className="divider-pulse my-6" />,

    code: ({ className, children }) => {
      // Block code reaches us only through the `pre` fallback below — anything
      // carrying a language class passes through untouched; the rest is inline.
      if (className?.includes("language-")) {
        return <code className={className}>{children}</code>;
      }
      return (
        <code dir="ltr" className="rounded-[5px] border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-[length:var(--t-13)] text-primary/90">
          {children}
        </code>
      );
    },

    pre: ({ children }) => {
      // Strip react-markdown's <pre> wrapper and hand the payload to CodeBlock.
      const child = Array.isArray(children) ? children[0] : children;
      if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
        const code = toText(child.props.children);
        const language = extractLanguage(child.props.className);
        return (
          <Suspense fallback={<PlainCode code={code} language={language} />}>
            <CodeBlock code={code} language={language} />
          </Suspense>
        );
      }
      return (
        <pre dir="ltr" className="panel-inset my-4 overflow-auto p-3.5 font-mono text-[length:var(--t-13)] leading-[1.7]">
          {children}
        </pre>
      );
    },

    table: ({ children }) => <TableBlock>{children}</TableBlock>,

    img: ({ src, alt }) => {
      /* External http(s) images are never auto-loaded: the CSP blocks them
       * (and auto-loading model/attacker URLs would leak the reader's IP to
       * third parties). Render an honest chip instead of a broken-image icon;
       * local/data/blob/selfimpulse-file: images render normally under CSP. */
      if (typeof src === "string" && /^https?:\/\//i.test(src)) {
        return (
          <span className="my-4 flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[length:var(--t-12)] text-muted-foreground">
            <span className="min-w-0">
              External image{alt ? `: ${alt}` : ""} —{" "}
              <a href={src} target="_blank" rel="noreferrer" className="font-medium text-foreground underline underline-offset-2">
                open in browser
              </a>
            </span>
          </span>
        );
      }
      return (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          className="my-4 h-auto max-w-full rounded-lg border border-border"
        />
      );
    },

    // GFM task list checkboxes
    input: ({ type, checked, disabled }) => (
      <input
        type={type}
        checked={checked}
        disabled={disabled}
        readOnly
        /* the checkbox is the only label a task item has for AT: name it */
        aria-label={checked ? "Completed task" : "Incomplete task"}
        className="accent-[var(--primary)] mr-1.5 translate-y-[2px] disabled:opacity-60"
      />
    ),
  };
}

export interface MarkdownRendererProps {
  content: string;
  className?: string;
  /** Tighter spacing for dense contexts. */
  compact?: boolean;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className,
  compact = false,
}: MarkdownRendererProps) {
  const components = useMemo(() => buildComponents(compact), [compact]);

  return (
    <div dir="auto" className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

/* ============================================================================
   Streaming markdown
   ========================================================================= */

/**
 * Where the settled prefix ends: the offset just past the last blank line
 * that is not inside an open ``` fence. Everything before it parses as
 * complete markdown blocks; everything after is the block still being
 * written. 0 means nothing has settled yet.
 */
function settledPrefixLength(source: string): number {
  let fenceOpen = false;
  let offset = 0;
  let boundary = 0;
  for (const line of source.split("\n")) {
    if (line.trimStart().startsWith("```")) fenceOpen = !fenceOpen;
    offset += line.length + 1;
    if (!fenceOpen && line.trim() === "" && offset <= source.length) boundary = offset;
  }
  return boundary;
}

/** Words that can still be moving; everything older is one plain string. */
const LIVE_WORDS = 48;

/** One arriving word. Its delay is fixed at birth: changing it later would
    restart the entrance. */
function ArrivingWord({ text, order }: { text: string; order: number }) {
  const [delay] = useState(() => Math.min(order, 14) * 24);
  return (
    <span className="si-word" style={{ animationDelay: `${delay}ms` }}>
      {text}
    </span>
  );
}

/**
 * The block being written. Text reaches the app in bursts; each new word of a
 * burst comes into focus a beat after the one before, so the reply reads as
 * one steady hand. A code fence stays one string.
 */
function ArrivingWords({ text }: { text: string }) {
  const parts = useMemo(() => text.split(/(\s+)/), [text]);
  const shown = useRef(0);
  const known = shown.current;
  useEffect(() => {
    shown.current = parts.length;
  }, [parts.length]);
  if (text.includes("```")) return text;
  const start = Math.max(0, parts.length - LIVE_WORDS * 2);
  return (
    <>
      {parts.slice(0, start).join("")}
      {parts.slice(start).map((part, i) => {
        const index = start + i;
        return part.trim() === "" ? (
          part
        ) : (
          <ArrivingWord key={index} text={part} order={Math.max(0, index - known) / 2} />
        );
      })}
    </>
  );
}

export interface IncrementalMarkdownProps {
  /** Partial markdown — grows chunk by chunk while an answer streams. */
  content: string;
  className?: string;
}

/**
 * Streaming-safe markdown that costs what it shows: the settled prefix is
 * parsed once per completed block (the memoized MarkdownRenderer bails while
 * the boundary has not moved) and the block still being written renders as
 * plain text. Re-parsing the whole growing answer on every stream chunk was
 * the thread's measured hot path; an open fence keeps its lines in the plain
 * tail until it closes, so Prism never re-tokenizes a half-written block.
 */
export const IncrementalMarkdown = memo(function IncrementalMarkdown({
  content,
  className,
}: IncrementalMarkdownProps) {
  const boundary = useMemo(() => settledPrefixLength(content), [content]);
  const settled = boundary > 0 ? content.slice(0, boundary) : "";
  const tail = content.slice(boundary);

  return (
    <div dir="auto" className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>
      {settled && <MarkdownRenderer content={settled} />}
      {tail && (
        <span className="whitespace-pre-wrap break-words">
          <ArrivingWords key={boundary} text={tail} />
        </span>
      )}
    </div>
  );
});
