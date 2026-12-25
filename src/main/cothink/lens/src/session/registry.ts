/**
 * The three session policies with lookups, plus every session helper a host
 * needs, re-exported so the family has one front door.
 */


import { historyPolicy } from './history-policy';
import { tabLifecyclePolicy } from './tab-lifecycle';
import { sessionBudgetPolicy } from './session-budget';
import type { LensSessionPolicy } from '../types';

/** Every session policy the lens family carries, in canon order. */
export const LENS_SESSION_POLICIES: readonly LensSessionPolicy[] = [
  historyPolicy,
  tabLifecyclePolicy,
  sessionBudgetPolicy,
];

/** Policy count, derived so the array stays the single truth. */
export const LENS_SESSION_COUNT: number = LENS_SESSION_POLICIES.length;

/** One session policy by id. Pure. */
export function sessionPolicyById(id: string): LensSessionPolicy | undefined {
  return LENS_SESSION_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: id, tab ceiling, fetch budget, history detail. Pure. */
export function sessionPolicyLines(): readonly string[] {
  return LENS_SESSION_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — maxTabs ' + String(policy.maxTabs) +
      ', fetch budget ' + String(policy.fetchBudget) +
      ', suspend after ' + String(policy.suspendAfterMinutes) + ' min' +
      ', history ' + policy.historyDetail +
      '. ' + policy.note
    );
  });
}

// -- Session helpers, re-exported for the family front door. ---------------

export { openTab } from './open-tab';
export { navigate } from './navigate';
export { goBack, goForward } from './back-forward';
export { suspendSession, resumeSession } from './session-suspend';
export { sessionReport, sessionStats } from './session-report';
