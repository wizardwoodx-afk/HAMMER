/**
 * Style: a night away. Short and honest, in one screen.
 */

import type { BriefingSection } from "../types.js";

export interface OvernightReturnSpec {
  readonly key: string;
  readonly awayTier: string;
  readonly name: string;
  readonly description: string;
  readonly wordBudget: number;
  readonly sectionOrder: readonly string[];
  readonly tone: string;
  readonly whenToUse: string;
}

export const overnightReturnBriefing: OvernightReturnSpec = {
  key: "overnight-return",
  awayTier: "overnight",
  name: "Overnight Return",
  description: "You slept; the loop did not.",
  wordBudget: 100,
  sectionOrder: [
    "What advanced",
    "What stalled, honestly",
    "Open loops that matter",
    "The thread",
    "The one decision",
  ],
  tone: "brief, honest",
  whenToUse: "Back after a night: what moved while you slept, in one screen.",
};

/** Order sections under this style, dropping anything not in the order. */
export function overnightReturnOrder(sections: readonly BriefingSection[]): readonly BriefingSection[] {
  const order = overnightReturnBriefing.sectionOrder;
  return sections
    .filter((section) => order.includes(section.heading))
    .sort((a, b) => order.indexOf(a.heading) - order.indexOf(b.heading));
}

/** Trim lines to the word budget. */
export function overnightReturnTrim(lines: readonly string[]): readonly string[] {
  let words = 0;
  const out: string[] = [];
  for (const line of lines) {
    const count = line.split(/\s+/).length;
    if (words + count > overnightReturnBriefing.wordBudget) break;
    words += count;
    out.push(line);
  }
  return out;
}
