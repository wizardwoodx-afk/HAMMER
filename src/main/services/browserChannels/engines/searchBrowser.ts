/**
 * Channel A — the search browser (a stealth Firefox build).
 *
 * The search browser is a hidden Firefox build whose anti-detection lives in the browser
 * binary itself (the client library is only the remote control), which is why it
 * is the channel that carries open web searching and the stealth passes. It is
 * driven through Playwright by the vendor's own `camoufox-js` client, on a
 * profile directory this app owns, under a dedicated loopback port.
 *
 * The profile is anonymous by construction: nothing signs in here, and the
 * credentials channel's directory is refused on sight (`assertChannelSeparation`).
 *
 * Verified against the shipped package (camoufox-js 0.13.0):
 *   - `Camoufox({ user_data_dir })` returns a persistent Playwright BrowserContext
 *   - `pkgman.launchPath()` throws `CamoufoxNotInstalled` when the ~300 MB build
 *     has not been fetched, which is the honest "not installed" answer the UI shows
 *   - the official install step is `npx camoufox-js fetch`, and `CAMOUFOX_INSTALL_DIR`
 *     relocates where the build lands — set before the first import, because the
 *     package resolves its install directory at module scope.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright'
import type { EngineStatus } from '@shared/browserChannels'
import { CHANNEL_INFO } from '@shared/browserChannels'
import { assertChannelSeparation, searchBrowserRuntimeDir, channelProfileDir } from '../dirs'
import { NODE_RUNTIME_UNAVAILABLE, nodeOnPath, resolveNodeRuntime } from '../../../nodeRuntime'
import { packageEntry, sanitizedEnv } from './launch'

export interface BrowserSearchResult {
  title: string
  url: string
  snippet: string
  engine: string
}

/** The port this channel's own runtime is reachable on. Kept out of the
 *  credentials channel's range so the two can never share an endpoint. */
export const SEARCH_BROWSER_PORT = CHANNEL_INFO.search.port ?? 9137

/** One browser process per profile: Firefox refuses a second holder of the same
 *  directory, so every launch, search and close goes through this queue. */
let serial: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = serial.then(task, task)
  serial = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

let context: BrowserContext | null = null
let contextPid: number | null = null

/** The env the vendor's package needs, set before anything can import it. */
function prepareEnv(): void {
  if (!process.env.CAMOUFOX_INSTALL_DIR) {
    process.env.CAMOUFOX_INSTALL_DIR = searchBrowserRuntimeDir()
  }
}

type Pkgman = {
  launchPath: () => string
  INSTALL_DIR: string | URL
  CamoufoxNotInstalled?: unknown
}

async function loadPkgman(): Promise<Pkgman> {
  prepareEnv()
  return (await import('camoufox-js/dist/pkgman.js')) as unknown as Pkgman
}

/** Detection only: never downloads, never launches. */
export async function searchBrowserStatus(): Promise<EngineStatus> {
  const profileDir = channelProfileDir('search')
  const info = CHANNEL_INFO.search
  const checkedAt = new Date().toISOString()
  try {
    const pkgman = await loadPkgman()
    const binary = String(pkgman.launchPath())
    return {
      engine: 'search-browser',
      channel: 'search',
      label: info.label,
      installed: existsSync(binary),
      detail: existsSync(binary)
        ? `Browser build found at ${binary}.`
        : `The library is installed but its browser build is missing at ${String(pkgman.INSTALL_DIR)}.`,
      location: String(pkgman.INSTALL_DIR),
      install: 'npx camoufox-js fetch',
      profileDir,
      port: SEARCH_BROWSER_PORT,
      checkedAt
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      engine: 'search-browser',
      channel: 'search',
      label: info.label,
      installed: false,
      detail: message || 'The search browser runtime could not be read.',
      location: null,
      install: 'npm install camoufox-js && npx camoufox-js fetch',
      profileDir,
      port: SEARCH_BROWSER_PORT,
      checkedAt
    }
  }
}

/** The package's own CLI entrypoint, found as a file rather than through a shim.
 *
 *  `camoufox-js`'s bin target is `dist/__main__.js`, and a `.js` file is run by a
 *  Node-compatible binary with an argv array, so the `.cmd` shim that would need a
 *  shell is never touched. */
function camoufoxCliEntry(): string | null {
  return packageEntry('camoufox-js', join('dist', '__main__.js'))
}

/**
 * The ways the vendor's own CLI can be reached from here, in order: a resolved
 * Node runtime running the package's JS entrypoint, then a `node` from PATH
 * doing the same. Both are argv arrays with the shell option off — the repo bans
 * the shell outright, and an array keeps every character of every argument inert.
 */
function searchBrowserInstallSpawns(): { command: string; args: string[]; env: NodeJS.ProcessEnv }[] {
  const entry = camoufoxCliEntry()
  if (!entry) return []
  const installDir = { CAMOUFOX_INSTALL_DIR: searchBrowserRuntimeDir() }
  const attempts: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
  // The resolved runner is a real Node binary wherever one exists; only a
  // development Electron binary still acts as Node, through the flag the runner
  // adds itself.
  const runtime = resolveNodeRuntime()
  if (runtime) {
    attempts.push({
      command: runtime.command,
      args: [entry, 'fetch'],
      env: { ...sanitizedEnv(installDir), ...runtime.env }
    })
  }
  const node = nodeOnPath()
  if (node && !attempts.some((attempt) => attempt.command === node)) {
    attempts.push({ command: node, args: [entry, 'fetch'], env: sanitizedEnv(installDir) })
  }
  return attempts
}

/**
 * The official install, run in-process: `camoufox-js`'s own fetcher downloads the
 * pinned build into `CAMOUFOX_INSTALL_DIR`. Lines are streamed so a caller can
 * show real movement instead of a spinner that may be doing nothing. Only ever
 * reached from the button a person presses — nothing here downloads on its own.
 */
export async function installSearchBrowserRuntime(onLine?: (line: string) => void): Promise<EngineStatus> {
  prepareEnv()
  const attempts = searchBrowserInstallSpawns()
  if (!attempts.length) {
    onLine?.(
      camoufoxCliEntry()
        ? NODE_RUNTIME_UNAVAILABLE
        : 'The search browser library is not installed, so there is nothing to fetch with.'
    )
    return searchBrowserStatus()
  }
  for (const attempt of attempts) {
    const ok = await new Promise<boolean>((resolve) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(attempt.command, attempt.args, {
          env: attempt.env,
          shell: false,
          windowsHide: true
        })
      } catch (error) {
        onLine?.(error instanceof Error ? error.message : String(error))
        resolve(false)
        return
      }
      child.stdout?.on('data', (chunk: Buffer) => onLine?.(chunk.toString().trimEnd()))
      child.stderr?.on('data', (chunk: Buffer) => onLine?.(chunk.toString().trimEnd()))
      child.on('error', (error) => {
        onLine?.(error.message)
        resolve(false)
      })
      child.on('close', (code) => resolve(code === 0))
    })
    if (ok || (await searchBrowserStatus()).installed) break
  }
  return searchBrowserStatus()
}

async function launchOptions(): Promise<Record<string, unknown>> {
  prepareEnv()
  const profileDir = channelProfileDir('search')
  assertChannelSeparation('search', profileDir)
  return {
    user_data_dir: profileDir,
    // Headless by default: the search channel is a worker, and the built-in
    // browser pane mirrors what it reads. `SELFIMPULSE_SEARCH_BROWSER_HEADLESS=0`
    // shows the window (the legacy CAMOFOX_HEADLESS name is still honored).
    headless: (process.env.SELFIMPULSE_SEARCH_BROWSER_HEADLESS ?? process.env.CAMOFOX_HEADLESS) !== '0',
    os: 'windows',
    locale: 'en-US',
    humanize: true,
    block_webrtc: true,
    enable_cache: true,
    env: sanitizedEnv()
  }
}

/**
 * The long-lived anonymous context. Reused across searches — a fresh profile per
 * query would look exactly like a bot and would throw away the state the
 * hidden search browser builds up.
 */
export function searchBrowserContext(): Promise<BrowserContext> {
  return queued(async () => {
    if (context) {
      const owner = context.browser()
      if (owner && !owner.isConnected()) context = null
      else if (context) return context
    }
    const { Camoufox } = (await import('camoufox-js')) as {
      Camoufox: (options: Record<string, unknown>) => Promise<BrowserContext>
    }
    const created = await Camoufox(await launchOptions())
    context = created
    contextPid = process.pid
    created.on('close', () => {
      if (context === created) context = null
    })
    return created
  })
}

export function closeSearchBrowser(): Promise<void> {
  return queued(async () => {
    const current = context
    context = null
    if (!current) return
    await current.close().catch(() => undefined)
  })
}

export function searchBrowserLive(): boolean {
  return context !== null
}

/** The process that holds the anonymous profile, for the pane's status row. */
export function searchBrowserOwner(): number | null {
  return contextPid
}

const SEARCH_ENGINES: readonly { name: string; build: (query: string) => string }[] = [
  { name: 'DuckDuckGo', build: (query) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}` },
  { name: ' Bing'.trim(), build: (query) => `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=20` },
  { name: 'Startpage', build: (query) => `https://www.startpage.com/sp/search?query=${encodeURIComponent(query)}` }
]

/**
 * Reads the result list from inside the page, so the shapes each engine uses
 * today are the only thing this knows. Returns nothing rather than guessing:
 * the caller falls back to the plain HTTP path and says so.
 */
async function readResults(page: Page, limit: number): Promise<BrowserSearchResult[]> {
  return (await page.evaluate(`(() => {
    const clean = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    const absolutise = (href) => {
      try {
        const url = new URL(href, location.href);
        const wrapper = url.searchParams.get('uddg') || url.searchParams.get('u');
        if (wrapper) return decodeURIComponent(wrapper);
        return url.href;
      } catch { return ''; }
    };
    const out = [];
    const seen = new Set();
    const nodes = document.querySelectorAll(
      'article, .b_algo, .result, .web-result, div.g, li.b_no'
    );
    for (const node of nodes) {
      if (out.length >= ${String(limit)}) break;
      const anchor = node.querySelector('h2 a, .result__a, a[href]');
      if (!anchor) continue;
      const title = clean(anchor.textContent || anchor.getAttribute('aria-label'));
      const url = absolutise(anchor.getAttribute('href') || '');
      if (!title || !/^https?:/i.test(url) || seen.has(url)) continue;
      if (/duckduckgo\\.com|bing\\.com\\/search|startpage\\.com\\/sp/.test(url)) continue;
      seen.add(url);
      const snippetNode = node.querySelector('.result__snippet, .b_caption p, div.IsEzdz, span.aCicon, p');
      out.push({ title, url, snippet: clean(snippetNode ? snippetNode.textContent : ''), engine: location.hostname });
    }
    return out;
  })()`)
  ) as BrowserSearchResult[]
}

/**
 * A real search through the anonymous browser. Tries each engine in turn, and
 * gives up honestly when every one of them returns nothing readable.
 */
export async function searchBrowserSearch(query: string, limit = 8): Promise<BrowserSearchResult[]> {
  const trimmed = query.trim()
  if (!trimmed) throw new Error('No search query given.')
  const opened = await searchBrowserContext()
  const page = await opened.newPage()
  const failures: string[] = []
  try {
    for (const engine of SEARCH_ENGINES) {
      try {
        await page.goto(engine.build(trimmed), { waitUntil: 'domcontentloaded', timeout: 30000 })
        const results = await readResults(page, limit)
        if (results.length) return results.map((result) => ({ ...result, engine: engine.name }))
        failures.push(`${engine.name}: no results read`)
      } catch (error) {
        failures.push(`${engine.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    throw new Error(`The search browser read no results (${failures.join('; ')}).`)
  } finally {
    await page.close().catch(() => undefined)
  }
}

/**
 * Opens a URL in the anonymous browser and hands back the readable text, for the
 * cases where a plain fetch is refused. The built-in browser pane stays the
 * person's view of the page; this is the channel's own read.
 */
export async function searchBrowserRead(
  url: string,
  timeoutMs = 30000
): Promise<{ url: string; title: string; text: string }> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('The search browser only reads http and https addresses.')
  }
  const opened = await searchBrowserContext()
  const page = await opened.newPage()
  try {
    await page.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    const text = await page.evaluate(`(() => {
      const strip = document.querySelectorAll('script,style,noscript,svg,iframe,canvas');
      strip.forEach((node) => node.remove());
      const body = document.body;
      return ((body && (body.innerText || body.textContent)) || '').replace(/[ \\t]+/g, ' ').trim().slice(0, 30000);
    })()`)
    return { url: page.url(), title: await page.title(), text: String(text ?? '') }
  } finally {
    await page.close().catch(() => undefined)
  }
}
