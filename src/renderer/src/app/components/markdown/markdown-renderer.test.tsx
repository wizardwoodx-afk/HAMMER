import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { IncrementalMarkdown, MarkdownRenderer } from "./markdown-renderer";

afterEach(cleanup);

/** Class tokens that can slice painted glyphs. */
const CLIPPING: RegExp[] = [
  /^overflow-(hidden|clip)$/,
  /^line-clamp-/,
  /^max-h-/,
  /^truncate$/,
  /^h-\[/,
  /^h-\d/,
  /mask/,
  /^leading-none$/,
  /^leading-tight$/,
];

function clippingClasses(el: Element): string[] {
  return [...el.classList].filter((token) => CLIPPING.some((re) => re.test(token)));
}

/* The owner's greeting shape: several blocks, descenders everywhere (g, j,
   p, q, y), long enough to be folded by a line clamp. */
const LONG_MESSAGE = [
  "Hello! I am SelfImpulse, your coworker and partner right here in SelfImpulse. I'm here to help you.",
  "",
  "Here is what I do well:",
  "",
  "- **Build & Ship:** polished documents, reports, spreadsheets, and clean code with automated checks.",
  "- **Research & Web:** searching the web, reading documentation, scraping pages, and synthesizing findings with citations.",
  "- **Analyze & Reason:** reviewing data, answering questions with persistent memory, and structuring complex projects.",
  "",
  "Give me a vague goal and I will ask a quick clarifying question, then keep going until the job is done properly.",
].join("\n");

describe("MarkdownRenderer", () => {
  it("names GFM task-list checkboxes for assistive tech", () => {
    render(<MarkdownRenderer content={"- [x] shipped\n- [ ] pending"} />);
    expect(screen.getByRole("checkbox", { name: "Completed task" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Incomplete task" })).toBeTruthy();
  });

  it("lets the container resolve its own direction", () => {
    const { container } = render(<MarkdownRenderer content={"مرحبا بالعالم"} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("dir")).toBe("auto");
  });

  it("renders a long message whole with descenders intact: no clip, no ceiling, no truncation", () => {
    const { container } = render(<MarkdownRenderer content={LONG_MESSAGE} />);
    const root = container.firstElementChild as HTMLElement;

    /* the entire message is in the DOM - nothing dropped, nothing cut */
    for (const phrase of [
      "coworker and partner",
      "synthesizing findings with citations",
      "structuring complex projects",
      "done properly",
    ]) {
      expect(root.textContent).toContain(phrase);
    }

    /* no block in the rendered message wears a clipping mechanism */
    for (const el of [root, ...root.querySelectorAll("*")]) {
      expect(clippingClasses(el), `clipped: ${el.tagName}.${el.className}`).toEqual([]);
    }

    /* body text keeps a real lead: >= 1.5 on every paragraph */
    const paragraphs = [...root.querySelectorAll("p")];
    expect(paragraphs.length).toBeGreaterThan(1);
    for (const p of paragraphs) expect(p.className).toContain("leading-relaxed");
  });

  it("keeps the streaming tail unclipped too", () => {
    const { container } = render(<IncrementalMarkdown content={LONG_MESSAGE} />);
    const root = container.firstElementChild as HTMLElement;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      expect(clippingClasses(el), `clipped: ${el.tagName}.${el.className}`).toEqual([]);
    }
    expect(root.textContent).toContain("done properly");
  });
});
