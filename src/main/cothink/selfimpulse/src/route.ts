/**
 * Unified deep-links: where a Home surface (or a handoff capsule)
 * should open inside SelfImpulse's single app.
 *
 * SelfImpulse is the one app; Home and Work are its two modes. The
 * Home mode lives at the `cothink` route with five tabs. A handoff from
 * the engine therefore resolves to a concrete shell position - route kind plus
 * the Home tab to focus - so the shell can navigate without guessing.
 *
 * This module is pure data + functions over capsule content; it opens nothing.
 */

import type { HandoffCapsule, SurfaceId } from '@co-think/contracts'

/** The shell's route kinds (see `src/renderer/src/v5/state/route.ts`). */
export type V5RouteKind =
  | 'home'
  | 'tasks'
  | 'task'
  | 'files'
  | 'cothink'
  | 'enterprise'
  | 'appearance'
  | 'classic'

/** The Home mode's five tabs (see `features/cothink/shared.ts` ViewId). */
export type CoThinkTab = 'home' | 'conversation' | 'plan' | 'activity' | 'controls'

export const V5_ROUTE_KINDS: readonly V5RouteKind[] = [
  'home',
  'tasks',
  'task',
  'files',
  'cothink',
  'enterprise',
  'appearance',
  'classic'
]

export const CO_THINK_TABS: readonly CoThinkTab[] = [
  'home',
  'conversation',
  'plan',
  'activity',
  'controls'
]

/** A concrete place in the SelfImpulse shell to open. */
export interface V5DeepLink {
  readonly route: V5RouteKind
  /** The Home tab to focus when `route` is `cothink`; null otherwise. */
  readonly cothinkTab: CoThinkTab | null
  readonly label: string
  /** One line on what the reviewer will find there. */
  readonly note: string
}

const TAB_NOTES: Readonly<Record<CoThinkTab, string>> = {
  home: "today's attention inbox and user-approved goals",
  conversation: 'the request composer and the run transcript',
  plan: 'the typed plan, its revisions and the contract',
  activity: 'effect receipts, approvals, artifacts and recovery',
  controls: 'permissions, memory, routines, connectors and reports'
}

const TAB_LABELS: Readonly<Record<CoThinkTab, string>> = {
  home: 'Home',
  conversation: 'Conversation',
  plan: 'Plan',
  activity: 'Activity',
  controls: 'Controls'
}

export function isCoThinkTab(value: unknown): value is CoThinkTab {
  return typeof value === 'string' && (CO_THINK_TABS as readonly string[]).includes(value)
}

export function isV5RouteKind(value: unknown): value is V5RouteKind {
  return typeof value === 'string' && (V5_ROUTE_KINDS as readonly string[]).includes(value)
}

/**
 * Where a Home surface opens in the unified app. Every surface lives
 * inside the Home mode, so the route is always `cothink` and the tab is
 * the surface itself - the mapping is total and cannot drift.
 */
export function deepLinkForSurface(surface: SurfaceId): V5DeepLink {
  const tab: CoThinkTab = surface
  return {
    route: 'cothink',
    cothinkTab: tab,
    label: `Home · ${TAB_LABELS[tab]}`,
    note: TAB_NOTES[tab]
  }
}

/**
 * Where a handoff capsule should open. The capsule's own `surface` decides the
 * tab; the capsule's `selfimpulseMode` is preserved as context but does not
 * change the route, because in the unified app the Home mode is reached
 * the same way regardless of chat/cowork framing.
 */
export function deepLinkForCapsule(capsule: HandoffCapsule): V5DeepLink {
  const link = deepLinkForSurface(capsule.surface)
  const questionCount = capsule.openQuestions.length
  const note =
    questionCount > 0
      ? `${link.note} · ${questionCount} open question${questionCount === 1 ? '' : 's'}`
      : link.note
  return { ...link, note }
}

/** A stable string key for a deep link, useful for routing and analytics. */
export function deepLinkKey(link: V5DeepLink): string {
  return link.cothinkTab === null ? link.route : `${link.route}:${link.cothinkTab}`
}

/** Parse a `deepLinkKey` back into a link, or null when it is not one. */
export function parseDeepLinkKey(key: string): V5DeepLink | null {
  const [route, tab] = key.split(':')
  if (!isV5RouteKind(route)) {
    return null
  }
  if (route !== 'cothink') {
    return {
      route,
      cothinkTab: null,
      label: route.charAt(0).toUpperCase() + route.slice(1),
      note: `the SelfImpulse ${route} view`
    }
  }
  if (!isCoThinkTab(tab)) {
    return null
  }
  return deepLinkForSurface(tab)
}