/**
 * The two browser channels, in one place, so the engine, the surfaces and the
 * settings catalogue can never disagree about what "the search browser" means.
 *
 * The rule the whole module exists to hold: a search never runs in the profile
 * that holds the person's logins, and a task that touches their accounts never
 * runs in the profile that has been out scanning the web under a spoofed
 * fingerprint. Two profiles, two ports, one decision point.
 */

export const BROWSER_CHANNELS = ['search', 'credentials'] as const
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number]

/** Which runtime carries a channel on this machine. `in-app` is the built-in
 *  Chromium window, used as the credentials fallback until its runtime lands. */
export const BROWSER_ENGINES = ['search-browser', 'ego-lite', 'in-app'] as const
export type BrowserEngine = (typeof BROWSER_ENGINES)[number]

export interface BrowserChannelInfo {
  channel: BrowserChannel
  /** Badge wording. Functional, in the person's words — a runtime name belongs
   *  in the settings catalogue, not in the chrome beside a page. */
  label: string
  /** One line on what may run here, written so it can be read aloud. */
  purpose: string
  /** The other half of the separation: what must never run here. */
  never: string
  /** Which profile the channel owns, as far as the person is concerned. */
  profileName: string
  /** Default runtime for this channel, before detection rewrites it. */
  defaultEngine: BrowserEngine
  /** Loopback port this channel's own runtime listens on; null = no port. */
  port: number | null
}

export const CHANNEL_INFO: Record<BrowserChannel, BrowserChannelInfo> = {
  search: {
    channel: 'search',
    label: 'Search browser',
    purpose: 'Web searching, research passes and stealth passes.',
    never: 'Never signs in and never reads the credentials profile.',
    profileName: 'Anonymous search profile',
    defaultEngine: 'search-browser',
    port: 9137
  },
  credentials: {
    channel: 'credentials',
    label: 'Credentials browser',
    purpose: 'Anything that uses your own logged-in accounts.',
    never: 'Never used for open web searching, and never the search profile.',
    profileName: 'Your own logins',
    defaultEngine: 'ego-lite',
    port: null
  }
}

export const ALL_CHANNEL_INFO: readonly BrowserChannelInfo[] = [
  CHANNEL_INFO.search,
  CHANNEL_INFO.credentials
]

/** Detection, as the settings catalogue reports it. `installed` is only ever
 *  true when the runtime was actually found on this machine. */
export interface EngineStatus {
  engine: BrowserEngine
  channel: BrowserChannel
  label: string
  installed: boolean
  /** What was looked for and what was found, in plain words. */
  detail: string
  /** Where the runtime lives on disk, so a claim can be checked. */
  location: string | null
  /** Official install step for this machine, from the vendor's own docs. */
  install: string
  /** Present when the vendor ships no command-line installer and a person has
   *  to run a GUI once — the reason the channel still shows as unavailable. */
  manualStep?: string
  profileDir: string
  port: number | null
  checkedAt: string
}

/**
 * One hit from the hidden search browser. Returned as text to the renderer —
 * the remote page is never rendered in this app's DOM. The shape mirrors the
 * engine's own `BrowserSearchResult` so the boundary can pass it through
 * without inventing fields.
 */
export interface BrowserSearchResult {
  title: string
  url: string
  snippet: string
  engine: string
}

/** The record written per browser scope and read by the in-app pane. */
export interface BrowserChannelRecord {
  version: 1
  scope: string
  channel: BrowserChannel
  engine: BrowserEngine
  /** The classifier's reason, verbatim, so a badge can be argued with. */
  reason: string
  /** Host the decision was taken on. */
  host: string
  /** Both channels' runtime detection, so the pane can show what is missing. */
  engines: EngineStatus[]
  updatedAt: string
}

/** Where the pane reads the record: under the task's own workspace, which the
 *  existing file protocol already serves, so no new IPC channel is needed. */
export const CHANNEL_RECORD_REL_PATH = 'browser/channel.json'

export function isBrowserChannel(value: unknown): value is BrowserChannel {
  return typeof value === 'string' && (BROWSER_CHANNELS as readonly string[]).includes(value)
}

export function channelInfo(channel: BrowserChannel): BrowserChannelInfo {
  return CHANNEL_INFO[channel]
}

/** The channel that is not this one — the profile a task may never be handed. */
export function oppositeChannel(channel: BrowserChannel): BrowserChannel {
  return channel === 'search' ? 'credentials' : 'search'
}

/** What the settings catalogue shows: both channels, both runtimes, and the
 *  separation stated as data rather than as a promise. */
export interface BrowserChannelSnapshot {
  engines: EngineStatus[]
  assignments: BrowserChannelRecord[]
  separation: {
    searchProfile: string
    credentialsProfile: string
    /** False means the two channels would share a profile, which is a bug, not a setting. */
    distinct: boolean
  }
}

/** The renderer's reach into the channel layer. Implemented in the main process;
 *  bridged through preload by the parked `browsers-engine.md` diff. */
export interface BrowserChannelsApi {
  snapshot: () => Promise<BrowserChannelSnapshot>
  /** The runtime's own official fetch, streamed line by line. */
  fetchSearchRuntime: (onLine?: (line: string) => void) => Promise<EngineStatus>
  /** Playwright's browser builds, for the automation layer. */
  fetchAutomationBrowsers: () => Promise<{ ok: boolean; detail: string }>
  /** The credentials runtime has no silent installer: fetch it, then the person runs it once. */
  downloadCredentialsInstaller: () => Promise<{ path: string; bytes: number }>
  openCredentialsInstaller: () => Promise<{ path: string }>
  /** Re-check the machine after the person says they finished an install. */
  redetect: () => Promise<BrowserChannelSnapshot>
  onChannelChanged: (cb: () => void) => () => void
}
