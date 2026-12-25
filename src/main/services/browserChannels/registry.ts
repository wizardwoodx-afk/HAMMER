/**
 * The channel registry: the single place that decides a channel for a browser
 * scope, remembers it, and tells the surfaces what is actually running.
 *
 * Two things make the separation visible instead of merely intended:
 *   - every scope gets one record, written into its own task workspace at
 *     `browser/channel.json`, which the built-in browser pane reads through the
 *     file protocol the screenshots already use — no second state to disagree with;
 *   - detection is cached here, so the pane and the settings catalogue both report
 *     the same answer, and an honest "not installed" survives a poll.
 */

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  CHANNEL_RECORD_REL_PATH,
  type BrowserChannel,
  type BrowserChannelRecord,
  type EngineStatus,
  BROWSER_CHANNELS
} from '@shared/browserChannels'
import { getPaths, taskWorkspace } from '../../paths'
import { taskIdForBrowserScope } from '../../selfimpulse/coworker/scope'
import { classifyBrowserTask, type ChannelDecision } from './classify'
import { searchBrowserStatus, searchBrowserLive } from './engines/searchBrowser'
import { egoLiteStatus } from './engines/egoLite'
import { automationStatus } from './engines/automation'

const STATE_TTL_MS = 60000

const records = new Map<string, BrowserChannelRecord>()
let cachedStatuses: EngineStatus[] | null = null
let cachedStatusesAt = 0

function stateFile(): string {
  return join(getPaths().root, 'browsers', 'channel-state.json')
}

/** Assignments outlive a window: a task that was on the credentials channel is
 *  still on it after a restart, and a search is still anonymous. */
/** Engine ids persisted before the search-browser rename, accepted on read. */
const LEGACY_ENGINE_IDS: Record<string, string> = { camofox: 'search-browser' }

function loadPersisted(): void {
  try {
    const parsed = JSON.parse(readFileSync(stateFile(), 'utf8')) as { version?: 1; records?: Record<string, BrowserChannelRecord> }
    if (parsed.version !== 1 || !parsed.records) return
    for (const [scope, record] of Object.entries(parsed.records)) {
      if (record && typeof record === 'object' && BROWSER_CHANNELS.includes(record.channel)) {
        const legacyEngine = LEGACY_ENGINE_IDS[record.engine as string]
        if (legacyEngine) record.engine = legacyEngine as BrowserChannelRecord['engine']
        if (Array.isArray(record.engines)) {
          for (const status of record.engines) {
            const legacyStatus = LEGACY_ENGINE_IDS[status.engine as string]
            if (legacyStatus) status.engine = legacyStatus as typeof status.engine
          }
        }
        records.set(scope, record)
      }
    }
  } catch {
    /* No state yet, which is the normal first run. */
  }
}

/* Writes are serialized and atomic (temp file + rename): overlapping
 * assign/forget calls used to interleave on the same file and could truncate
 * it, and a torn file silently loses every assignment on the next start. */
let persistChain: Promise<void> = Promise.resolve()

function persist(): void {
  try {
    const scopes: Record<string, BrowserChannelRecord> = {}
    for (const [scope, record] of records) scopes[scope] = record
    const payload = JSON.stringify({ version: 1, records: scopes }, null, 2)
    const file = stateFile()
    mkdir(dirname(file), { recursive: true })
    persistChain = persistChain
      .then(async () => {
        const tmp = `${file}.${process.pid}.tmp`
        await writeFile(tmp, payload, 'utf8')
        await rename(tmp, file)
      })
      .catch(() => undefined)
  } catch {
    /* The record in the task workspace is the one the person reads. */
  }
}

/** Detection, cached, with the live search browser folded into the wording.
 *  `statusesProbe` is swappable so a test — or a later engine seam — can decide
 *  what this machine claims without touching disk. */
let statusesProbe: () => Promise<EngineStatus[]> = readEngineStatuses

export function setStatusesProbe(probe: (() => Promise<EngineStatus[]>) | null): void {
  statusesProbe = probe ?? readEngineStatuses
  invalidateEngineStatusCache()
}

export async function engineStatuses(options: { force?: boolean } = {}): Promise<EngineStatus[]> {
  const now = Date.now()
  if (!options.force && cachedStatuses && now - cachedStatusesAt < STATE_TTL_MS) return cachedStatuses
  const stamped = await statusesProbe()
  cachedStatuses = stamped
  cachedStatusesAt = now
  return stamped
}

async function readEngineStatuses(): Promise<EngineStatus[]> {
  const [searchBrowser, ego, automation] = await Promise.all([searchBrowserStatus(), egoLiteStatus(), automationStatus()])
  const stamped: EngineStatus[] = [
    {
      ...searchBrowser,
      detail: searchBrowser.installed
        ? searchBrowserLive()
          ? `${searchBrowser.detail} The browser is open right now on its own profile.`
          : `${searchBrowser.detail} Ready to open on its own profile.`
        : searchBrowser.detail
    },
    ego,
    {
      engine: 'in-app',
      channel: 'credentials',
      label: 'Built-in fallback browser',
      installed: automation.playwright.installed,
      detail: automation.playwright.detail,
      location: automation.playwright.browsersPath,
      install: 'npx playwright install chromium',
      profileDir: '',
      port: null,
      checkedAt: ego.checkedAt
    },
    {
      engine: 'in-app',
      channel: 'search',
      label: 'Intent automation runtime',
      installed: automation.stagehand.installed,
      detail: automation.stagehand.detail,
      location: null,
      install: 'npm install @browserbasehq/stagehand',
      profileDir: '',
      port: null,
      checkedAt: ego.checkedAt
    }
  ]
  return stamped
}

export function invalidateEngineStatusCache(): void {
  cachedStatuses = null
  cachedStatusesAt = 0
}

function scopeKey(scope: string): string {
  const taskId = taskIdForBrowserScope(scope)
  if (!taskId) throw new Error('Invalid browser scope.')
  return scope
}

/** The record for a scope, if a decision has been made yet. */
export function recordFor(scope: string): BrowserChannelRecord | null {
  loadOnce()
  return records.get(scope) ?? null
}

/**
 * Drops a scope's decision. Called when a task's browsers are disposed, so a
 * recycled id cannot inherit a channel — and a profile — from somebody else's run.
 */
export function forgetScope(scope: string): void {
  loadOnce()
  if (!records.delete(scope)) return
  persist()
}

export function forgetTask(taskId: string): void {
  loadOnce()
  let changed = false
  for (const scope of [...records.keys()]) {
    if (taskIdForBrowserScope(scope) === taskId) {
      records.delete(scope)
      changed = true
    }
  }
  if (changed) persist()
}

let loaded = false
function loadOnce(): void {
  if (loaded) return
  loaded = true
  loadPersisted()
}

export interface AssignChannelInput {
  scope: string
  url?: string
  taskText?: string
  /** A human or the engine overriding the classifier, with the reason to show. */
  explicit?: { channel: BrowserChannel; reason: string }
}

/**
 * Decides, records, and writes the record into the task's workspace. The
 * classifier is the default; an explicit choice is honoured and still checked, so
 * "send this to the search browser" cannot mean "run my bank in the anonymous one".
 */
export async function assignChannel(input: AssignChannelInput): Promise<BrowserChannelRecord> {
  loadOnce()
  const scope = scopeKey(input.scope)
  const decision: ChannelDecision = input.explicit
    ? { channel: input.explicit.channel, reason: input.explicit.reason }
    : classifyBrowserTask({ url: input.url, taskText: input.taskText })

  const statuses = await engineStatuses()
  const chosen = statuses.find((status) => status.channel === decision.channel && status.installed) ?? null
  const fallback = statuses.find((status) => status.channel === decision.channel) ?? null
  const engine = chosen?.engine ?? fallback?.engine ?? 'in-app'

  const record: BrowserChannelRecord = {
    version: 1,
    scope,
    channel: decision.channel,
    engine,
    reason: decision.reason,
    host: hostOf(input.url ?? ''),
    engines: statuses,
    updatedAt: new Date().toISOString()
  }
  records.set(scope, record)
  persist()
  await writeRecordToWorkspace(scope, record)
  return record
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** The pane reads this file; nothing else has to be added to the app's IPC. */
export async function writeRecordToWorkspace(scope: string, record: BrowserChannelRecord): Promise<void> {
  const taskId = taskIdForBrowserScope(scope)
  if (!taskId) return
  const dir = join(taskWorkspace(taskId), dirname(CHANNEL_RECORD_REL_PATH))
  const target = join(taskWorkspace(taskId), CHANNEL_RECORD_REL_PATH)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(target, JSON.stringify(record, null, 2), 'utf8')
  } catch {
    /* A task workspace that is not on disk yet is not a reason to lose the decision. */
  }
}

/**
 * Everything the catalogue and the pane need in one read.
 */
export async function channelSnapshot(): Promise<{
  engines: EngineStatus[]
  assignments: BrowserChannelRecord[]
  separation: { searchProfile: string; credentialsProfile: string; distinct: boolean }
}> {
  const engines = await engineStatuses()
  loadOnce()
  const search = engines.find((status) => status.channel === 'search')
  const credentials = engines.find((status) => status.channel === 'credentials')
  return {
    engines,
    assignments: [...records.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40),
    separation: {
      searchProfile: search?.profileDir ?? '',
      credentialsProfile: credentials?.profileDir ?? '',
      distinct: Boolean(search?.profileDir && credentials?.profileDir && search.profileDir !== credentials.profileDir)
    }
  }
}

export function recordExistsOnDisk(scope: string): boolean {
  const taskId = taskIdForBrowserScope(scope)
  if (!taskId) return false
  return existsSync(join(taskWorkspace(taskId), CHANNEL_RECORD_REL_PATH))
}
