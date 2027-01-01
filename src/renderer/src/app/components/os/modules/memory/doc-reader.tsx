"use client";

/* ============================================================================
   MEMORY — Doc reader
   ----------------------------------------------------------------------------
   The reading view: title and meta, tags, the rendered markdown body, an
   "In this doc" mini-toc when the doc carries 3+ headings, a Copy + Ask
   footer, and prev/next navigation along the filtered list order.
   ========================================================================= */

import { useMemo } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  FileText,
  MessageSquareQuote,
} from '@/components/ui/icons';
import {
  AgentAvatar,
  formatDate,
  PageScroll,
  PageBody,
  TagChip,
  timeAgo,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { useSelfImpulse, OS_EVENTS } from "@/lib/stores/os-store";
import type { OsMemoryDoc } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { extractHeadings, Markdown } from "./markdown";
import { KindBadge } from "./doc-row";
import { type ResolvedAuthor } from "./people";

/* ——— meta fragment — the uppercase 10.5px vocabulary ——— */

function MetaItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
        {label}
      </span>
      <span className="text-[length:var(--t-12)] font-medium tabular-nums text-foreground/85">{children}</span>
    </span>
  );
}

/* ——— mini table of contents ——— */

function MiniToc({ doc }: { doc: OsMemoryDoc }) {
  const headings = useMemo(() => extractHeadings(doc.content), [doc.content]);
  if (headings.length < 3) return null;
  return (
    <nav aria-label="In this doc" className="hidden lg:block">
      <div className="sticky top-0 space-y-3">
        <p className="text-[length:var(--t-11)] font-semibold text-muted-foreground">
          In this doc
        </p>
        <ul className="space-y-1 border-l border-border">
          {headings.map((h) => (
            <li key={h.anchor}>
              <button
                type="button"
                onClick={() => {
                  document
                    .getElementById(h.anchor)
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className={cn(
                  "-ml-px block w-full border-l border-transparent py-0.5 pr-2 text-left text-[length:var(--t-12)] leading-snug text-muted-foreground transition-colors",
                  "hover:border-ring/50 hover:text-foreground focus-visible:outline-none",
                  h.level === 1 ? "pl-2 font-medium text-foreground/85" : h.level === 2 ? "pl-5" : "pl-8",
                )}
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

/* ——— prev / next navigation ——— */

function DocNavButton({
  doc,
  direction,
  onOpen,
}: {
  doc: OsMemoryDoc | null;
  direction: "prev" | "next";
  onOpen: (id: string) => void;
}) {
  if (!doc) {
    return <div aria-hidden className="min-h-[52px] flex-1" />;
  }
  const Icon = direction === "prev" ? ArrowLeft : ArrowRight;
  return (
    <button
      type="button"
      onClick={() => onOpen(doc.id)}
      aria-label={`${direction === "prev" ? "Previous" : "Next"} doc: ${doc.title}`}
      className={cn(
        "panel-surface group flex min-h-[52px] flex-1 items-center gap-2.5 p-3 text-left transition duration-200 ease-out active:scale-[0.99]",
        "hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        direction === "next" && "flex-row-reverse text-right",
      )}
    >
      <Icon
        className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:text-foreground group-active:-translate-x-0.5"
        strokeWidth={1.7}
      />
      <span className="min-w-0">
        <span className="block text-[length:var(--t-11)] font-medium text-muted-foreground">
          {direction === "prev" ? "Previous" : "Next"}
        </span>
        <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">{doc.title}</span>
      </span>
    </button>
  );
}

/* ——— the reader ——— */

export function DocReader({
  doc,
  author,
  prevDoc,
  nextDoc,
  onBack,
  onOpen,
}: {
  doc: OsMemoryDoc;
  author: ResolvedAuthor;
  prevDoc: OsMemoryDoc | null;
  nextDoc: OsMemoryDoc | null;
  onBack: () => void;
  onOpen: (id: string) => void;
}) {
  const setModule = useSelfImpulse((s) => s.setModule);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(doc.content);
      toast("Copied to clipboard", {
        description: `${doc.title} — ${doc.words} words of markdown.`,
      });
    } catch {
      toast("Copy blocked by the browser", {
        description: "Clipboard access was denied — select and copy manually.",
      });
    }
  };

  const askAboutThis = () => {
    setModule("home");
    /* the home composer listens for this — land the cursor where the question goes */
    window.dispatchEvent(new CustomEvent(OS_EVENTS.focusComposer));
    toast("Tell Atlas what to ask about this doc", {
      description: `Home composer focused — “${doc.title}” is the subject.`,
    });
  };

  return (
    <PageScroll>
      <PageBody className="pb-12">
        {/* ——— back ——— */}
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.7} />
            Memory
          </Button>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-10 xl:grid-cols-[minmax(0,1fr)_176px]">
          {/* ——— the document ——— */}
          <article className="min-w-0 max-w-3xl">
            {/* title */}
            <h1 className="text-[length:var(--t-22)] font-semibold leading-tight tracking-tight text-foreground">
              {doc.title}
            </h1>

            {/* meta row */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="flex items-center gap-2">
                <AgentAvatar
                  glyph={author.glyph}
                  name={author.name}
                  accentIndex={author.accentIndex}
                  size="sm"
                />
                <span className="text-[length:var(--t-13)] font-medium text-foreground">{author.name}</span>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  {author.kind === "agent" ? "agent" : author.title}
                </span>
              </span>
              <MetaItem label="Kind">
                <KindBadge kind={doc.kind} className="py-0.5" />
              </MetaItem>
              <MetaItem label="Updated">
                {formatDate(doc.updatedAt)} · {timeAgo(doc.updatedAt)}
              </MetaItem>
              <MetaItem label="Length">{doc.words} words</MetaItem>
            </div>

            {/* tags */}
            {doc.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {doc.tags.map((tag) => (
                  <TagChip key={tag}>{tag}</TagChip>
                ))}
              </div>
            )}

            {/* body */}
            <div className="mt-6 border-t border-border pt-6">
              <Markdown content={doc.content} />
            </div>

            {/* footer actions */}
            <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-border pt-5">
              <Button
                variant="outline"
                size="sm"
                onClick={copy}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <Copy className="size-3.5" strokeWidth={1.7} />
                Copy
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={askAboutThis}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <MessageSquareQuote className="size-3.5" strokeWidth={1.7} />
                Ask about this
              </Button>
              <span className="ml-auto hidden items-center gap-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground sm:flex">
                <FileText className="size-3" strokeWidth={1.7} aria-hidden />
                {doc.id}
              </span>
            </div>

            {/* prev / next */}
            <div className="mt-4 flex gap-2">
              <DocNavButton doc={prevDoc} direction="prev" onOpen={onOpen} />
              <DocNavButton doc={nextDoc} direction="next" onOpen={onOpen} />
            </div>
          </article>

          {/* ——— mini-toc ——— */}
          <MiniToc doc={doc} />
        </div>
      </PageBody>
    </PageScroll>
  );
}
