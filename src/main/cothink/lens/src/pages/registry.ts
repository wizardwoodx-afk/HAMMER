/**
 * The three URL rules with one worst-verdict screen over them, plus URL
 * normalization and page records, re-exported so the family has one door.
 */


import { schemeRule } from './scheme-rules';
import { hostShapeRule } from './host-shape-rules';
import { pathQueryRule } from './path-query-rules';
import type { LensUrlRule, UrlVerdictValue } from '../types';

/** Every URL rule the pages family carries, in scan order: scheme, host, path. */
export const LENS_URL_RULES: readonly LensUrlRule[] = [
  schemeRule,
  hostShapeRule,
  pathQueryRule,
];

/** Rule count, derived so the array stays the single truth. */
export const LENS_URL_RULE_COUNT: number = LENS_URL_RULES.length;

/** Rank per verdict; the worst verdict wins a screen. */
const VERDICT_RANK: Readonly<Record<UrlVerdictValue, number>> = {
  allow: 0,
  flag: 1,
  deny: 2,
};

/** One URL rule by id. Pure. */
export function urlRuleById(id: string): LensUrlRule | undefined {
  return LENS_URL_RULES.find((rule) => rule.id === id);
}

/** One screen result: the worst verdict across the rules, plus who matched. */
export interface UrlScreenResult {
  readonly url: string;
  readonly verdict: UrlVerdictValue;
  /** Ids of every rule that returned worse than allow, in scan order. */
  readonly ruleIds: readonly string[];
}

/** Run every rule over one URL; the worst verdict wins: deny > flag > allow. Pure. */
export function checkUrl(url: string): UrlScreenResult {
  let verdict: UrlVerdictValue = 'allow';
  const ruleIds: string[] = [];
  for (const rule of LENS_URL_RULES) {
    const ruleVerdict = rule.evaluate(url);
    if (ruleVerdict !== 'allow') ruleIds.push(rule.id);
    if (VERDICT_RANK[ruleVerdict] > VERDICT_RANK[verdict]) verdict = ruleVerdict;
  }
  return { url, verdict, ruleIds };
}

/** One line per rule: id, name, threat class, verdict when it matches. Pure. */
export function urlRuleLines(): readonly string[] {
  return LENS_URL_RULES.map((rule) => {
    return rule.id + ' — ' + rule.name + '; threat: ' + rule.threat + '; verdict when matched: ' + rule.verdict + '.';
  });
}

export { normalizeUrl } from './url-normalize';
export { buildPageRecord } from './page-record';
