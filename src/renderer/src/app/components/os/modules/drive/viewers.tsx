"use client";

/* ============================================================================
   DRIVE module — file content renderers
   ----------------------------------------------------------------------------
   Renders the bytes the app actually has: markdown documents through the
   module's markdown view, CSV/TSV through the real parser, and everything
   else as line-numbered text/code. An empty body renders an honest empty
   state; nothing here composes a stand-in body that was never read.
   ========================================================================= */

import { FileText } from '@/components/ui/icons';
import { EmptyState } from "@/components/os/primitives";
import { MarkdownView } from "./markdown-view";
import { CsvTable } from "./csv-table";
import { CodeBlock } from "./code-view";

/** Characters rendered at once. Longer bodies render their head with a
 *  stated cut instead of hanging the window on a 25 MB read. */
const MAX_RENDER_CHARS = 400_000;

export function FileContent({
  content,
  language,
  name,
}: {
  content: string;
  language: string;
  name: string;
}) {
  if (content.length === 0) {
    return (
      <EmptyState
        icon={FileText}
        title="This file is empty"
        description={`${name} has no bytes to render.`}
      />
    );
  }

  const cut = content.length > MAX_RENDER_CHARS;
  const body = cut ? content.slice(0, MAX_RENDER_CHARS) : content;
  const notice = cut ? (
    <p className="mt-3 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
      Showing the first {MAX_RENDER_CHARS.toLocaleString()} of{" "}
      {content.length.toLocaleString()} characters.
    </p>
  ) : null;

  if (language === "markdown" || language === "md" || language === "mdx") {
    return (
      <div className="max-w-3xl">
        <MarkdownView source={body} filename={name} />
        {notice}
      </div>
    );
  }

  if (language === "csv") {
    return (
      <div className="max-w-full">
        <CsvTable source={body} />
        {notice}
      </div>
    );
  }

  if (language === "tsv") {
    return (
      <div className="max-w-full">
        <CsvTable source={body} delimiter={"\t"} />
        {notice}
      </div>
    );
  }

  return (
    <div className="max-w-full">
      <CodeBlock code={body} language={language} filename={name} />
      {notice}
    </div>
  );
}
