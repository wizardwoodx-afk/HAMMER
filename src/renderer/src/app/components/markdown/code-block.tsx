"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties } from "react";
import type { PrismLanguage, SyntaxHighlighterProps } from "react-syntax-highlighter";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Copy, WrapText } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

/* ============================================================================
   Grammar registry
   ----------------------------------------------------------------------------
   Only the NAMES live here: resolveLanguage decides from them alone, and the
   Prism grammars themselves are loaded on demand (loadPrism below) so a
   thread with no code blocks never pays for the highlighter.
   ========================================================================= */

/** every grammar this block can highlight, with the module that ships it */
const GRAMMAR_LOADERS: ReadonlyArray<
  readonly [string, () => Promise<{ default: unknown }>]
> = [
  ["tsx", () => import("react-syntax-highlighter/dist/esm/languages/prism/tsx")],
  ["typescript", () => import("react-syntax-highlighter/dist/esm/languages/prism/typescript")],
  ["javascript", () => import("react-syntax-highlighter/dist/esm/languages/prism/javascript")],
  ["jsx", () => import("react-syntax-highlighter/dist/esm/languages/prism/jsx")],
  ["json", () => import("react-syntax-highlighter/dist/esm/languages/prism/json")],
  ["bash", () => import("react-syntax-highlighter/dist/esm/languages/prism/bash")],
  ["css", () => import("react-syntax-highlighter/dist/esm/languages/prism/css")],
  ["markdown", () => import("react-syntax-highlighter/dist/esm/languages/prism/markdown")],
  ["python", () => import("react-syntax-highlighter/dist/esm/languages/prism/python")],
  ["sql", () => import("react-syntax-highlighter/dist/esm/languages/prism/sql")],
];

const GRAMMAR_NAMES: ReadonlySet<string> = new Set(
  GRAMMAR_LOADERS.map(([name]) => name),
);

const LANGUAGE_ALIASES: Record<string, string> = {
  mts: "typescript",
  ts: "typescript",
  mjs: "javascript",
  js: "javascript",
  cjs: "javascript",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  py: "python",
  md: "markdown",
};

/** Canonical registered name for a raw language tag — `undefined` means plain pre. */
function resolveLanguage(raw: string | undefined): string | undefined {
  const key = raw?.trim().toLowerCase() ?? "";
  if (key === "" || key === "text" || key === "txt" || key === "plain") return undefined;
  if (GRAMMAR_NAMES.has(key)) return key;
  const aliased = LANGUAGE_ALIASES[key];
  return aliased !== undefined && GRAMMAR_NAMES.has(aliased) ? aliased : undefined;
}

/* The highlighter chunk: Prism plus the grammars above, imported the first
   time a block actually needs a color and kept for the rest of the session.
   Nothing here runs while the text is still streaming — the plain pre below
   is the honest mid-flight view, and the block highlights once, on settle. */
let prismLoader: Promise<ComponentType<SyntaxHighlighterProps>> | null = null;

function loadPrism(): Promise<ComponentType<SyntaxHighlighterProps>> {
  prismLoader ??= Promise.all([
    import("react-syntax-highlighter"),
    ...GRAMMAR_LOADERS.map(([, load]) => load()),
  ]).then(([mod, ...grammars]) => {
    const Highlighter = mod.PrismLight;
    GRAMMAR_LOADERS.forEach(([name], i) => {
      Highlighter.registerLanguage(name, grammars[i]!.default as PrismLanguage);
    });
    return Highlighter as unknown as ComponentType<SyntaxHighlighterProps>;
  });
  return prismLoader;
}

/* ============================================================================
   Warm foundry prism theme — built from design tokens so it is theme-reactive.
   v15 format: selector keys + token keys, values are inline style objects.
   NOTE: no `whiteSpace` here — the wrapper owns it (wrap toggle depends on it).
   ========================================================================= */

const MUTED = "var(--muted-foreground)";
const AMBER = "var(--primary)";

const FOUNDRY_THEME: Record<string, CSSProperties> = {
  'code[class*="language-"]': {
    color: "var(--foreground)",
    background: "transparent",
    fontFamily: "var(--font-mono)",
    tabSize: 2,
  },
  'pre[class*="language-"]': {
    color: "var(--foreground)",
    background: "transparent",
    fontFamily: "var(--font-mono)",
    margin: 0,
    tabSize: 2,
  },

  comment: { color: MUTED, fontStyle: "italic" },
  prolog: { color: MUTED, fontStyle: "italic" },
  doctype: { color: MUTED, fontStyle: "italic" },
  cdata: { color: MUTED, fontStyle: "italic" },

  punctuation: { color: MUTED },

  property: { color: AMBER },
  tag: { color: AMBER },
  "attr-name": { color: AMBER },
  selector: { color: AMBER },

  string: { color: "var(--success)" },
  char: { color: "var(--success)" },

  number: { color: "var(--warning)" },
  boolean: { color: "var(--warning)" },
  constant: { color: "var(--warning)" },
  symbol: { color: "var(--warning)" },
  declaration: { color: "var(--warning)" },
  builtin: { color: "var(--warning)" },

  keyword: { color: AMBER, fontWeight: 500 },
  atrule: { color: AMBER, fontWeight: 500 },

  function: { color: "var(--info)" },
  "class-name": { color: "var(--info)" },

  operator: { color: MUTED },
  entity: { color: MUTED },
  url: { color: MUTED },

  regex: { color: "var(--destructive)" },
  important: { color: "var(--destructive)", fontWeight: 600 },
  deleted: { color: "var(--destructive)" },
  inserted: { color: "var(--success)" },

  variable: { color: "var(--foreground)" },
  "attr-value": { color: "var(--foreground)" },
};

/* ============================================================================
   Metrics — code and gutter must agree on the pixel height of a line.
   ========================================================================= */

const CODE_FONT_SIZE = 12.5;
const CODE_LINE_HEIGHT = 1.7;
const CODE_LINE_PX = `${CODE_FONT_SIZE * CODE_LINE_HEIGHT}px`;
const HEADER_HEIGHT = 36; // h-9
const GUTTER_MINIMUM_LINES = 6;
const DEFAULT_MAX_HEIGHT = 480;

const CODE_CUSTOM_STYLE: CSSProperties = {
  background: "transparent",
  margin: 0,
  padding: "16px",
  fontSize: `${CODE_FONT_SIZE}px`,
  lineHeight: CODE_LINE_HEIGHT,
  fontFamily: "var(--font-mono)",
};

/** The caret a streaming block carries after its last character. */
const INLINE_CARET_CLASSES =
  "inline-block h-[14px] w-[7px] rounded-[1px] align-baseline bg-[var(--caret)] animate-caret-blink";

export interface CodeBlockProps {
  code: string;
  /** "ts", "tsx", "bash", "json", "css", "markdown", "python", "sql", "text" — default "text". */
  language?: string;
  /** Optional header title, e.g. `src/agents/vulcan/core.ts`. */
  filename?: string;
  /** Default: auto (≥ 6 lines). */
  showLineNumbers?: boolean;
  /** Default 480 — beyond this the block collapses with an expand affordance. */
  maxHeight?: number;
  /** Streaming mode: no gutter, header actions hidden, caret appended to the last line. */
  streaming?: boolean;
}

export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers,
  maxHeight = DEFAULT_MAX_HEIGHT,
  streaming = false,
}: CodeBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  /** A single trailing newline would fabricate an empty last line in the gutter. */
  const source = useMemo(() => code.replace(/\n$/, ""), [code]);
  const lineCount = useMemo(() => source.split("\n").length, [source]);
  const resolved = useMemo(() => resolveLanguage(language), [language]);

  /* Highlight only settled code: a streaming block changes every chunk, and
     Prism would re-tokenize the whole thing each time. The highlighter chunk
     itself is loaded on first need, not on module import. */
  const wantsHighlight = !streaming && resolved !== undefined;
  const [Highlighter, setHighlighter] =
    useState<ComponentType<SyntaxHighlighterProps> | null>(null);
  useEffect(() => {
    if (!wantsHighlight || Highlighter) return;
    let alive = true;
    void loadPrism().then((loaded) => {
      if (alive) setHighlighter(() => loaded);
    });
    return () => {
      alive = false;
    };
  }, [wantsHighlight, Highlighter]);

  const showGutter = !streaming && (showLineNumbers ?? lineCount >= GUTTER_MINIMUM_LINES);

  const collapsible =
    lineCount * CODE_FONT_SIZE * CODE_LINE_HEIGHT + 32 > maxHeight;
  const collapsed = collapsible && !expanded;
  const collapsedHeight = Math.max(maxHeight - HEADER_HEIGHT, 128);

  const handleCopy = useCallback(() => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    /* the checkmark is a claim about the clipboard: only show it once the
       write actually landed */
    void navigator.clipboard
      ?.writeText(source)
      .then(() => {
        setCopied(true);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  }, [source]);

  const gutter = useMemo(
    () => (
      <div
        aria-hidden="true"
        className="w-8 shrink-0 select-none border-r border-border/40 pr-2 pt-4 text-right font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground/80"
      >
        {Array.from({ length: lineCount }, (_, index) => (
          <div key={index} style={{ height: CODE_LINE_PX, lineHeight: CODE_LINE_PX }}>
            {index + 1}
          </div>
        ))}
      </div>
    ),
    [lineCount],
  );

  /* The plain view: streaming text, an unknown language, or a language whose
     highlighter chunk has not arrived yet. Same metrics as the highlighter's
     custom style, so the swap to colored code never shifts the layout. */
  const plainCode = (
    <pre
      className="m-0 font-mono text-foreground"
      style={{
        ...CODE_CUSTOM_STYLE,
        whiteSpace: wrap ? "pre-wrap" : "pre",
        overflow: "visible",
      }}
    >
      {source}
      {streaming && <span className={INLINE_CARET_CLASSES} />}
    </pre>
  );

  const codeArea =
    wantsHighlight && Highlighter ? (
      <Highlighter
        language={resolved}
        style={FOUNDRY_THEME}
        customStyle={CODE_CUSTOM_STYLE}
        wrapLongLines={wrap}
      >
        {source}
      </Highlighter>
    ) : (
      plainCode
    );

  return (
    <div className="panel-inset my-4 overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3">
        {filename && (
          <>
            <span
              className="min-w-0 truncate font-mono text-[length:var(--t-12)] font-medium text-foreground/90"
              title={filename}
            >
              {filename}
            </span>
            <span aria-hidden className="shrink-0 text-muted-foreground/50">
              ·
            </span>
          </>
        )}
        <span className="shrink-0 text-[length:var(--t-11)] font-medium text-muted-foreground">
          {language?.trim() || "text"}
        </span>
        {!streaming && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <span className="mr-1 hidden text-[length:var(--t-11)] tabular-nums text-muted-foreground sm:inline">
              {lineCount} {lineCount === 1 ? "line" : "lines"}
            </span>
            {collapsible && (
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={expanded ? "Collapse code" : "Expand code"}
                title={expanded ? "Collapse code" : "Expand code"}
                onClick={() => setExpanded((value) => !value)}
                className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <ChevronDown
                  className={cn("h-[13px] w-[13px] transition-transform duration-150", !expanded && "rotate-180")}
                />
              </button>
            )}
            <button
              type="button"
              aria-pressed={wrap}
              aria-label={wrap ? "Disable line wrap" : "Enable line wrap"}
              title={wrap ? "Disable line wrap" : "Enable line wrap"}
              onClick={() => setWrap((value) => !value)}
              className={cn(
                "flex size-7 items-center justify-center rounded-md transition-colors",
                wrap
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <WrapText className="h-[13px] w-[13px]" />
            </button>
            <button
              type="button"
              aria-label={copied ? "Copied" : "Copy code"}
              title={copied ? "Copied" : "Copy code"}
              onClick={handleCopy}
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <AnimatePresence mode="wait" initial={false}>
                {copied ? (
                  <motion.span
                    key="copied"
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.4, opacity: 0 }}
                    transition={{ type: "spring", stiffness: 520, damping: 28 }}
                    className="flex items-center justify-center"
                  >
                    <Check className="h-[13px] w-[13px] text-success" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="copy"
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.4, opacity: 0 }}
                    transition={{ type: "spring", stiffness: 520, damping: 28 }}
                    className="flex items-center justify-center"
                  >
                    <Copy className="h-[13px] w-[13px]" />
                  </motion.span>
                )}
              </AnimatePresence>
            </button>
          </div>
        )}
        <span role="status" aria-live="polite" className="sr-only">
          {copied ? "Code copied to clipboard" : ""}
        </span>
      </div>

      <div
        className="relative overflow-hidden"
        style={collapsed ? { maxHeight: collapsedHeight } : undefined}
      >
        <div className="h-full overflow-auto">
          <div className="flex">
            {showGutter && gutter}
            <div className="flex-1">{codeArea}</div>
          </div>
        </div>

        {collapsed && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-[linear-gradient(to_bottom,transparent,color-mix(in_oklch,var(--background)_62%,var(--card)))]"
          />
        )}
      </div>
    </div>
  );
});
