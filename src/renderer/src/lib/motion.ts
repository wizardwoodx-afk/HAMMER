import { create } from 'zustand'
import { MOTION_TOKEN, type MotionToken } from '../motion/timing'

export type MotionPreference = 'full' | 'reduced' | 'system'
export type ResolvedMotion = 'full' | 'reduced'

const STORAGE_KEY = 'selfimpulse.motion'
const LEGACY_STORAGE_KEY = 'si.motion'

/**
 * Full motion is the product default. The person can choose Reduced or ask to
 * follow the operating system. The media-query shim mirrors that resolved mode.
 */
export const DEFAULT_MOTION_PREFERENCE: MotionPreference = 'full'

export const MOTION_PREFERENCES: {
  value: MotionPreference
  label: string
  detail: string
}[] = [
  {
    value: 'full',
    label: 'Full',
    detail: 'Navigation, panels, messages and working states move with purpose.'
  },
  {
    value: 'reduced',
    label: 'Reduced',
    detail: 'Decoration stops. The working loaders keep moving so you can still see that work is in flight.'
  },
  {
    value: 'system',
    label: 'System',
    detail: 'Follow the reduce-motion setting your operating system reports.'
  }
]

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/**
 * The operating system's own answer, kept aside before anything overrides it.
 * Only the "follow the system" preference consults it.
 */
const nativeMatchMedia: typeof window.matchMedia | null =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia.bind(window)
    : null

function systemPrefersReduced(): boolean {
  try {
    return nativeMatchMedia?.(REDUCED_MOTION_QUERY).matches ?? false
  } catch {
    return false
  }
}

export function readStoredMotion(): MotionPreference {
  try {
    if (typeof window === 'undefined') return DEFAULT_MOTION_PREFERENCE
    const stored = (window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY)) as MotionPreference | null
    if (stored === 'full' || stored === 'reduced' || stored === 'system') return stored
  } catch {
    /* storage is optional */
  }
  return DEFAULT_MOTION_PREFERENCE
}

export function resolveMotion(preference: MotionPreference): ResolvedMotion {
  if (preference === 'system') return systemPrefersReduced() ? 'reduced' : 'full'
  return preference
}

/**
 * The static answer: no transition at all. Reduced mode is not "a little less
 * motion" - it is the same interface with the travel removed, so every token
 * routes to 0 rather than to a shorter duration. The stylesheet's 0.001ms
 * floor is a paint detail, not a duration to copy into JS.
 */
export const STATIC_MOTION_MS = 0

/**
 * The one duration router for JS-driven motion. Components ask by intent
 * (`fast`, `base`, ...), never by number, so the moving answer and the static
 * answer cannot drift apart per component. `resolved` defaults to the app's
 * current mode; tests and imperative code can pass one explicitly.
 */
export function motionDurationMs(
  token: MotionToken,
  resolved: ResolvedMotion = useMotion.getState().resolved
): number {
  return resolved === 'reduced' ? STATIC_MOTION_MS : MOTION_TOKEN[token].ms
}

/** The same answer in seconds, the unit the motion library takes. */
export function motionDuration(
  token: MotionToken,
  resolved: ResolvedMotion = useMotion.getState().resolved
): number {
  return motionDurationMs(token, resolved) / 1000
}

/**
 * The resolved mode is published on the document so the stylesheet can act on
 * it. CSS cannot ask "is this motion essential" on its own, so the escape
 * hatch stays an attribute on the element and the mode stays an attribute on
 * the root.
 */
export function paintMotion(resolved: ResolvedMotion): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.motionMode = resolved
}

type ReducedListener = (event: MediaQueryListEvent) => void

interface ReducedSubscription {
  listener: ReducedListener
  /** The query this listener asked through, so its event can be answered correctly. */
  query: string
  /** `{ once: true }` is honoured, as the DOM contract says it should be. */
  once: boolean
}

const reducedSubscriptions = new Set<ReducedSubscription>()

/**
 * A media query can ask the question either way round. `reduce` is true when
 * the app resolved to reduced; `no-preference` is its inverse. Answering both
 * with the reduce answer is how a library that asks "may I animate?" gets
 * frozen on a machine that is happily animating.
 */
function queryMatches(query: string, resolved: ResolvedMotion): boolean {
  const reduced = resolved === 'reduced'
  return query.includes('no-preference') ? !reduced : reduced
}

/**
 * Third-party renderers ask the operating system directly whether they should
 * freeze themselves, which would override a mode the person picked on purpose.
 * The answer they get is the app's resolved mode instead: the machine only
 * gets a say when the person asked to follow it.
 */
function reducedMotionList(query: string): MediaQueryList {
  const list = {
    media: query,
    onchange: null,
    addEventListener: (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) => {
      if (type !== 'change') return
      reducedSubscriptions.add({
        listener: listener as ReducedListener,
        query,
        once: options === true || (typeof options === 'object' && options?.once === true)
      })
    },
    removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
      if (type !== 'change') return
      for (const subscription of reducedSubscriptions) {
        if (subscription.listener === listener && subscription.query === query) {
          reducedSubscriptions.delete(subscription)
        }
      }
    },
    addListener: (listener: ReducedListener) => {
      reducedSubscriptions.add({ listener, query, once: false })
    },
    removeListener: (listener: ReducedListener) => {
      for (const subscription of reducedSubscriptions) {
        if (subscription.listener === listener && subscription.query === query) {
          reducedSubscriptions.delete(subscription)
        }
      }
    },
    dispatchEvent: () => true
  } as unknown as MediaQueryList
  Object.defineProperty(list, 'matches', {
    get: () => queryMatches(query, useMotion.getState().resolved),
    enumerable: true
  })
  return list
}

let mediaQueryInstalled = false

/**
 * Routes the reduced-motion media query through the app's own setting. Every
 * other query keeps the browser's answer. Idempotent: a second call must not
 * wrap the shim in itself.
 */
export function installMotionMediaQuery(): void {
  if (mediaQueryInstalled || typeof window === 'undefined' || !nativeMatchMedia) return
  mediaQueryInstalled = true
  const passthrough = nativeMatchMedia
  window.matchMedia = ((query: string) =>
    query.includes('prefers-reduced-motion')
      ? reducedMotionList(query)
      : passthrough(query)) as typeof window.matchMedia
}

function notifyReducedMotion(): void {
  const resolved = useMotion.getState().resolved
  for (const subscription of [...reducedSubscriptions]) {
    if (subscription.once) reducedSubscriptions.delete(subscription)
    try {
      subscription.listener({
        matches: queryMatches(subscription.query, resolved),
        media: subscription.query
      } as MediaQueryListEvent)
    } catch {
      /* a listener must not break the switch */
    }
  }
}

interface MotionStore {
  preference: MotionPreference
  resolved: ResolvedMotion
  setPreference: (preference: MotionPreference) => void
}

const initialPreference =
  typeof document === 'undefined' ? DEFAULT_MOTION_PREFERENCE : readStoredMotion()

export const useMotion = create<MotionStore>((set) => ({
  preference: initialPreference,
  resolved: resolveMotion(initialPreference),
  setPreference: (preference) => {
    const resolved = resolveMotion(preference)
    paintMotion(resolved)
    try {
      window.localStorage.setItem(STORAGE_KEY, preference)
    } catch {
      /* storage is optional */
    }
    set({ preference, resolved })
    notifyReducedMotion()
  }
}))

let systemListenerBound = false

export function initMotion(): void {
  installMotionMediaQuery()
  paintMotion(useMotion.getState().resolved)
  if (systemListenerBound) return
  systemListenerBound = true
  try {
    nativeMatchMedia
      ?.(REDUCED_MOTION_QUERY)
      .addEventListener('change', () => {
        if (useMotion.getState().preference !== 'system') return
        const resolved = resolveMotion('system')
        paintMotion(resolved)
        useMotion.setState({ resolved })
        notifyReducedMotion()
      })
  } catch {
    /* the media query is optional */
  }
}
