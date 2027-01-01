/**
 * Style: two days away. The weekend work report, casual but still honest.
 */

import type { BriefingSection } from "../types.js";

export interface WeekendReturnSpec {
  readonly key: string;
  readonly awayTier: string;
  readonly name: string;
  readonly description: string;
  readonly wordBudget: number;
  readonly sectionOrder: readonly string[];
  readonly tone: string;
  readonly whenToUse: string;
}

export const weekendReturnBriefing: WeekendReturnSpec = {
  key: "weekend-return",
  awayTier: "weekend",
  name: "Weekend Return",
  description: "Two days away; the weekend work report.",
  wordBudget: 120,
  sectionOrder: [
    "What advanced",
    "What stalled, honestly",
    "Open loops that matter",
    "The thread",
    "The one decision",
  ],
  tone: "weekend-casual, still honest",
  whenToUse: "Back after a weekend: the climbs that continued without you.",
};

/** Order sections under this style, dropping anything not in the order. */
export function weekendReturnOrder(sections: readonly BriefingSection[]): readonly BriefingSection[] {
  const order = weekendReturnBriefing.sectionOrder;
  return sections
    .filter((section) => order.includes(section.heading))
    .sort((a, b) => order.indexOf(a.heading) - order.indexOf(b.heading));
}

/** Trim lines to the word budget. */
export function weekendReturnTrim(lines: readonly string[]): readonly string[] {
  let words = 0;
  const out: string[] = [];
  for (const line of lines) {
    const count = line.split(/\s+/).length;
    if (words + count > weekendReturnBriefing.wordBudget) break;
    words += count;
    out.push(line);
  }
  return out;
}
