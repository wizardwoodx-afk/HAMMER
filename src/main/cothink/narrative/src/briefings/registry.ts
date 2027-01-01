/**
 * The representative briefing styles, with ordering and trimming helpers.
 */

import { overnightReturnBriefing, overnightReturnOrder, overnightReturnTrim } from "./overnight-return.js";
import { weekendReturnBriefing, weekendReturnOrder, weekendReturnTrim } from "./weekend-return.js";

import type { BriefingSection } from "../types.js";

export interface BriefingStyle {
  readonly key: string;
  readonly awayTier: string;
  readonly name: string;
  readonly description: string;
  readonly wordBudget: number;
  readonly sectionOrder: readonly string[];
  readonly tone: string;
  readonly whenToUse: string;
}

/** Every briefing style, in registry order. */
export const BRIEFING_STYLES: readonly BriefingStyle[] = [overnightReturnBriefing, weekendReturnBriefing];

/** Styles by absence tier. */
export function stylesForTier(tier: string): readonly string[] {
  return BRIEFING_STYLES.filter((style) => style.awayTier === tier).map((style) => style.name);
}

/** Ordering functions by key. */
export const STYLE_ORDERS: Readonly<
  Record<string, (sections: readonly BriefingSection[]) => readonly BriefingSection[]>
> = {
  "overnight-return": overnightReturnOrder,
  "weekend-return": weekendReturnOrder,
};

/** Trim functions by key. */
export const STYLE_TRIMS: Readonly<Record<string, (lines: readonly string[]) => readonly string[]>> = {
  "overnight-return": overnightReturnTrim,
  "weekend-return": weekendReturnTrim,
};
