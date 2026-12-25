/**
 * All six screening rules with by-id lookup and one worst-verdict screen over
 * a URL plus its redirect chain. The scheme gate runs first; the rest follow.
 */


import { schemeLockRule } from './scheme-lock.rule';
import { homographRule } from './homograph.rule';
import { credentialBaitRule } from './credential-bait.rule';
import { redirectChainRule } from './redirect-chain.rule';
import { shortenerRule } from './shortener.rule';
import { trackerClassifyRule } from './tracker-classify.rule';
import type { LensSafeRule, UrlVerdictValue } from '../types';

/** Every safe-browse rule the family carries, in scan order. */
export const LENS_SAFE_RULES: readonly LensSafeRule[] = [
  schemeLockRule,
  homographRule,
  credentialBaitRule,
  redirectChainRule,
  shortenerRule,
  trackerClassifyRule,
];

/** Rule count, derived so the array stays the single truth. */
export const LENS_SAFE_COUNT: number = LENS_SAFE_RULES.length;

/** Rank per verdict; the worst verdict wins a screen. */
const VERDICT_RANK: Readonly<Record<UrlVerdictValue, number>> = {
  allow: 0,
  flag: 1,
  deny: 2,
};

/** One safe-browse rule by id. Pure. */
export function ruleById(id: string): LensSafeRule | undefined {
  return LENS_SAFE_RULES.find((rule) => rule.id === id);
}

/** The operator-facing reason a rule records for its verdict, by id. Pure. */
export function ruleReasonById(id: string): string | undefined {
  return ruleById(id)?.reason;
}

/** One screen result: worst verdict, split by which rules denied and flagged. */
export interface SafeScreenResult {
  readonly url: string;
  readonly chain: readonly string[];
  readonly verdict: UrlVerdictValue;
  /** Rules that returned deny, in scan order. */
  readonly denyRuleIds: readonly string[];
  /** Rules that returned flag, in scan order. */
  readonly flagRuleIds: readonly string[];
}

/**
 * Run every rule over one URL and its redirect chain; the worst verdict wins:
 * deny > flag > allow. Pure.
 */
export function screenUrl(url: string, chain: readonly string[]): SafeScreenResult {
  let verdict: UrlVerdictValue = 'allow';
  const denyRuleIds: string[] = [];
  const flagRuleIds: string[] = [];
  for (const rule of LENS_SAFE_RULES) {
    const ruleVerdict = rule.evaluate(url, chain);
    if (ruleVerdict === 'deny') denyRuleIds.push(rule.id);
    if (ruleVerdict === 'flag') flagRuleIds.push(rule.id);
    if (VERDICT_RANK[ruleVerdict] > VERDICT_RANK[verdict]) verdict = ruleVerdict;
  }
  return { url, chain, verdict, denyRuleIds, flagRuleIds };
}

/** One line per rule: id, threat class, static verdict, why. Pure. */
export function safeRuleLines(): readonly string[] {
  return LENS_SAFE_RULES.map((rule) => {
    return rule.id + ' — ' + rule.name + '; threat: ' + rule.threat + '; verdict ' + rule.verdict + '. ' + rule.reason;
  });
}
