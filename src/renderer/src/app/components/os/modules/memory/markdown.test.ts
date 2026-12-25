import { describe, expect, it } from "vitest";

import { extractHeadings } from "./markdown";

describe("memory markdown headings", () => {
  it("gives headings that share text unique anchors", () => {
    /* the reader renders one DOM id per heading and the mini-toc keys rows on
       the anchor: duplicates would collide on both */
    const headings = extractHeadings("# Notes\n\ntext\n\n## Notes\n\nmore\n\n### Notes");
    expect(headings.map((h) => h.anchor)).toEqual(["md-notes", "md-notes-2", "md-notes-3"]);
  });

  it("is deterministic across parses of the same content", () => {
    const content = "## Setup\n\nbody\n\n## Setup";
    expect(extractHeadings(content)).toEqual(extractHeadings(content));
  });

  it("returns no headings for plain prose", () => {
    expect(extractHeadings("just a paragraph\nand a second line")).toEqual([]);
  });
});
