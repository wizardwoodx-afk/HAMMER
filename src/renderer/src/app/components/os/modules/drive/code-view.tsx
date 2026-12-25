"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE DRIVE — code view
   ----------------------------------------------------------------------------
   The viewer's structured-text surface: yaml/json files, plus fenced code
   blocks inside markdown. A line-numbered gutter, a header with the language
   tag and a copy button, and a syntax-lite tokenizer (keys muted, strings
   foreground, numbers in the single blue accent, comments faded).
   ========================================================================= */

/* ————————————————————————————————————————————————————————
   Syntax-lite tokenizer — yaml + json on one regex budget
   ———————————————————————————————————————————————————————— */

interface Token {
  text: string;
  /** tailwind text-color class; "" renders plain */
  cls: string;
}

const NUM_RE = /^-?\d+(?:\.\d+)?$/;

/** Split a yaml/json line into colored tokens. Falls back to one plain token. */
function tokenizeLine(line: string, mode: "yaml" | "json"): Token[] {
  // comment first — yaml only; json has no comments
  if (mode === "yaml") {
    const hash = line.indexOf("#");
    if (hash >= 0) {
      const head = tokenizeLine(line.slice(0, hash), mode);
      return [
        ...head,
        { text: line.slice(hash), cls: "text-muted-foreground italic" },
      ];
    }
  }

  if (mode === "json") return tokenizeJson(line);

  // yaml: "indent[- ]key: value"
  const m = line.match(/^(\s*(?:-\s+)?)([^:#]+)(:)(.*)$/);
  if (!m) return [{ text: line, cls: "" }];
  const [, indent, key, colon, rest] = m;
  return [
    { text: indent, cls: "" },
    { text: key, cls: "text-muted-foreground" },
    { text: colon, cls: "text-muted-foreground" },
    ...tokenizeValue(rest),
  ];
}

function tokenizeJson(line: string): Token[] {
  const out: Token[] = [];
  // walk the line, alternating structure vs string literals
  const parts = line.split(/("(?:[^"\\]|\\.)*")/g);
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!part) continue;
    if (part.startsWith('"')) {
      // key ("…":) or value — look ahead past this string for a colon
      const after = parts.slice(p + 1).join("");
      out.push({
        text: part,
        cls: after.trimStart().startsWith(":") ? "text-muted-foreground" : "",
      });
      continue;
    }
    // non-string segments: punctuation, numbers, booleans
    const segs = part.split(/([{}[\],:]|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/g);
    for (const seg of segs) {
      if (!seg) continue;
      if (/^[{}[\],:]$/.test(seg)) out.push({ text: seg, cls: "text-muted-foreground" });
      else if (seg === "true" || seg === "false" || seg === "null")
        out.push({ text: seg, cls: "text-warning" });
      else if (NUM_RE.test(seg)) out.push({ text: seg, cls: "text-ring" });
      else out.push({ text: seg, cls: "" });
    }
  }
  return out;
}

/** The part of a yaml line after "key:" — lists, scalars, quotes. */
function tokenizeValue(rest: string): Token[] {
  const value = rest.trim();
  if (!value) return rest.length ? [{ text: rest, cls: "" }] : [];

  const out: Token[] = [];
  const lead = rest.slice(0, rest.length - rest.trimStart().length);
  if (lead) out.push({ text: lead, cls: "" });

  const segs = value.split(/("[^"]*"|'[^']*')/g);
  for (const seg of segs) {
    if (!seg) continue;
    if (/^["']/.test(seg)) out.push({ text: seg, cls: "" });
    else if (NUM_RE.test(seg)) out.push({ text: seg, cls: "text-ring" });
    else if (seg === "true" || seg === "false" || seg === "null")
      out.push({ text: seg, cls: "text-warning" });
    else out.push({ text: seg, cls: "" });
  }
  return out;
}

/* ————————————————————————————————————————————————————————
   Clipboard — with an execCommand fallback for sandboxed frames
   ———————————————————————————————————————————————————————— */

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

/* ————————————————————————————————————————————————————————
   CodeBlock — header + gutter + highlighted lines
   ———————————————————————————————————————————————————————— */

/** Lines rendered at once; the rest are cut with a stated notice so one
 *  enormous file cannot lock the renderer. */
const MAX_LINES = 3000;

export function CodeBlock({
  code,
  language,
  filename,
  className,
}: {
  code: string;
  /** "yaml" | "json" turn the tokenizer on; anything else renders plain */
  language?: string;
  filename?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const source = code.replace(/\n$/, "");
  const allLines = source.split("\n");
  const lines = allLines.slice(0, MAX_LINES);
  const cut = allLines.length - lines.length;
  const mode = language === "yaml" || language === "json" ? language : null;

  const handleCopy = async () => {
    const ok = await copyText(source);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card",
        className,
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-secondary/40 pl-2.5 pr-2">
        <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium text-muted-foreground">
          {language ?? "text"}
        </span>
        {filename && (
          <span
            className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
            title={filename}
          >
            {filename}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {allLines.length} {allLines.length === 1 ? "line" : "lines"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          title={copied ? "Copied" : "Copy code"}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            copied && "text-success",
          )}
        >
          {copied ? (
            <Check className="size-3.5" strokeWidth={2} aria-label="Copied" />
          ) : (
            <Copy className="size-3.5" strokeWidth={1.7} aria-label="Copy code" />
          )}
        </button>
      </div>

      <div className="overflow-x-auto">
        <div className="flex min-w-max">
          {/* gutter */}
          <div
            aria-hidden
            className="w-10 shrink-0 select-none border-r border-border/60 py-2.5 pr-2 text-right font-mono text-[length:var(--t-11)] leading-[1.7] text-muted-foreground/80"
          >
            {lines.map((_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          {/* code */}
          <pre className="flex-1 py-2.5 pl-3 pr-4 font-mono text-[length:var(--t-12)] leading-[1.7] text-foreground">
            {lines.map((line, i) => (
              <div key={i} className="whitespace-pre">
                {renderLine(line, mode)}
                {line === "" ? "\u00A0" : null}
              </div>
            ))}
            {cut > 0 && (
              <div className="mt-2 text-muted-foreground">
                … {cut} more {cut === 1 ? "line" : "lines"} not shown.
              </div>
            )}
          </pre>
        </div>
      </div>
    </div>
  );
}

function renderLine(line: string, mode: "yaml" | "json" | null): ReactNode {
  if (mode === null || line.trim() === "") return line || null;
  const tokens = tokenizeLine(line, mode);
  return tokens.map((tok, i) =>
    tok.cls ? (
      <span key={i} className={tok.cls}>
        {tok.text}
      </span>
    ) : (
      <span key={i}>{tok.text}</span>
    ),
  );
}
