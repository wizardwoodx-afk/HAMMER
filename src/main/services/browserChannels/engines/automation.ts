/**
 * The automation layer both channels run on: Playwright drives the browsers, and
 * Stagehand turns plain-English intent into actions on top of them.
 *
 * Both are external runtimes, so both are detected before they are claimed:
 *   - Playwright needs its own browser binaries, which `npx playwright install`
 *     fetches into `PLAYWRIGHT_BROWSERS_PATH` (this machine has it pointed at
 *     `D:\dev-caches\ms-playwright`);
 *   - Stagehand 4.x ships ESM only and needs Node >= 22.18, so it is loaded with a
 *     dynamic import that never runs until a caller asks for it, and its local
 *     browser is launched against the *channel's own* profile directory.
 *
 * Nothing in here chooses a channel. The caller names the channel, and
 * `assertChannelSeparation` refuses a profile that belongs to the other one.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext } from 'playwright'
import { assertChannelSeparation, channelProfileDir } from '../dirs'
import { nodeRunner, packageEntry, sanitizedEnv } from './launch'

export type StagehandModelConfig =
  | { modelName: `openai/${string}` | `anthropic/${string}` | `google/${string}` | `groq/${string}` | `cerebras/${string}`; apiKey?: string }
  | { generate: (request: unknown) => Promise<unknown> }

let modelConfig: StagehandModelConfig | null = null

/** Set by the engine (or by an env override) before any Stagehand work runs. */
export function configureStagehandModel(config: StagehandModelConfig | null): void {
  modelConfig = config
}

function envModel(): StagehandModelConfig | null {
  const modelName = process.env.STAGEHAND_MODEL?.trim()
  if (!modelName || !/^(openai|anthropic|google|groq|cerebras)\//.test(modelName)) return null
  const apiKey = process.env.STAGEHAND_API_KEY?.trim()
  return { modelName: modelName as never, apiKey }
}

function resolveModel(): StagehandModelConfig {
  const chosen = modelConfig ?? envModel()
  if (chosen && 'modelName' in chosen && !chosen.apiKey && !process.env.NODE_OFFLINE) {
    // Stagehand reads the provider key from the environment when it is not given.
    return chosen
  }
  if (chosen) return chosen
  throw new Error(
    'No model is configured for intent-driven browser work. Set STAGEHAND_MODEL (for example "anthropic/claude-sonnet-4-5") and the provider key, or hand the engine a generate function.'
  )
}

function nodeSupportsStagehand(): { ok: boolean; detail: string } {
  const parts = process.versions.node.split('.').map((part) => Number(part))
  const major = parts[0] ?? 0
  const minor = parts[1] ?? 0
  const ok = major > 22 || (major === 22 && minor >= 18)
  return {
    ok,
    detail: `Node ${process.versions.node} ${ok ? 'satisfies' : 'is below'} the intent engine's requirement (>= 22.18).`
  }
}

/** Reads the automation runtime's own claim about this machine, without running it. */
export async function automationStatus(): Promise<{
  playwright: { installed: boolean; detail: string; browsersPath: string | null }
  stagehand: { installed: boolean; detail: string }
}> {
  let playwright = { installed: false, detail: 'The automation library is not installed.', browsersPath: null as string | null }
  try {
    const pw = (await import('playwright')) as unknown as {
      chromium: { executablePath: () => string }
    }
    let path = ''
    try {
      path = pw.chromium.executablePath()
    } catch {
      path = ''
    }
    const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH || join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
    playwright = path
      ? {
          installed: existsSync(path),
          detail: existsSync(path)
            ? `Chromium build found at ${path}.`
            : `The library is installed but no Chromium build is at ${path}.`,
          browsersPath
        }
      : { installed: false, detail: 'No Chromium build for the automation layer yet.', browsersPath }
  } catch (error) {
    playwright = { ...playwright, detail: error instanceof Error ? error.message : String(playwright.detail) }
  }

  const node = nodeSupportsStagehand()
  let stagehand: { installed: boolean; detail: string }
  try {
    const mod = (await import('@browserbasehq/stagehand')) as { Stagehand?: unknown; localBrowser?: unknown }
    const ready = typeof mod.Stagehand === 'function' && typeof mod.localBrowser === 'object'
    stagehand = {
      installed: ready && node.ok,
      detail: !node.ok ? node.detail : ready ? 'The intent engine loads.' : 'The intent engine loaded without its browser launcher.'
    }
  } catch (error) {
    stagehand = { installed: false, detail: error instanceof Error ? error.message : String(error) }
  }

  return { playwright, stagehand }
}

/** The official step, run for the person: downloads the browser builds. */
export function installPlaywrightBrowsers(
  onLine?: (line: string) => void,
  browsers: readonly string[] = ['chromium']
): Promise<{ ok: boolean; code: number | null }> {
  const cli = packageEntry('playwright', 'cli.js')
  if (!cli) {
    onLine?.('The automation library is not installed, so there is nothing to fetch with.')
    return Promise.resolve({ ok: false, code: null })
  }
  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH
  let run: { command: string; args: string[]; env: NodeJS.ProcessEnv }
  try {
    run = nodeRunner(
      [cli, 'install', ...browsers],
      browsersPath ? { PLAYWRIGHT_BROWSERS_PATH: browsersPath } : {}
    )
  } catch (error) {
    // No Node runtime resolved; report it the same way as a missing library.
    onLine?.(error instanceof Error ? error.message : String(error))
    return Promise.resolve({ ok: false, code: null })
  }
  return new Promise((resolve) => {
    const child = spawn(run.command, run.args, { env: run.env, shell: false, windowsHide: true })
    child.stdout?.on('data', (chunk: Buffer) => onLine?.(chunk.toString().trimEnd()))
    child.stderr?.on('data', (chunk: Buffer) => onLine?.(chunk.toString().trimEnd()))
    child.on('error', (error) => {
      onLine?.(error.message)
      resolve({ ok: false, code: null })
    })
    child.on('close', (code) => resolve({ ok: code === 0, code }))
  })
}

/**
 * A Playwright context living in one channel's profile. Used for the credentials
 * fallback when the credentials runtime has not been installed yet, and for any
 * automation that must keep state between tasks without ever sharing a profile.
 */
export async function channelContext(
  channel: 'search' | 'credentials',
  options: { headless?: boolean; port?: number } = {}
): Promise<BrowserContext> {
  const profileDir = channelProfileDir(channel)
  assertChannelSeparation(channel, profileDir)
  const pw = (await import('playwright')) as unknown as {
    chromium: {
      launchPersistentContext: (dir: string, options: Record<string, unknown>) => Promise<BrowserContext>
    }
  }
  return pw.chromium.launchPersistentContext(profileDir, {
    headless: options.headless ?? false,
    args: options.port ? [`--remote-debugging-port=${String(options.port)}`] : [],
    env: sanitizedEnv(),
    ignoreDefaultArgs: ['--enable-automation']
  })
}

export interface StagehandSession {
  act: (instruction: string) => Promise<unknown>
  observe: (goal?: string) => Promise<unknown>
  extract: (instruction: string) => Promise<unknown>
  close: () => Promise<void>
}

const sessions = new Map<'search' | 'credentials', StagehandSession>()

/**
 * One Stagehand session per channel, on that channel's own profile and port. The
 * session is cached because launching a browser is the slow part; closing it is
 * explicit so a task teardown cannot leave a profile locked.
 */
export async function stagehandSession(
  channel: 'search' | 'credentials',
  options: { headless?: boolean; port?: number } = {}
): Promise<StagehandSession> {
  const existing = sessions.get(channel)
  if (existing) return existing

  const profileDir = channelProfileDir(channel)
  assertChannelSeparation(channel, profileDir)
  const { Stagehand, localBrowser } = (await import('@browserbasehq/stagehand')) as unknown as {
    Stagehand: {
      create: (options: Record<string, unknown>) => Promise<{
        act: (instruction: string) => Promise<unknown>
        observe: (goal?: string) => Promise<unknown>
        extract: (instruction: string) => Promise<unknown>
        close: () => Promise<void>
      }>
    }
    localBrowser: { launch: (options: Record<string, unknown>) => Promise<unknown> }
  }
  const browser = await localBrowser.launch({
    userDataDir: profileDir,
    headless: options.headless ?? false,
    ...(options.port ? { port: options.port } : {}),
    preserveUserDataDir: true
  })
  const client = await Stagehand.create({ browser, model: resolveModel() })
  const session: StagehandSession = {
    act: (instruction) => client.act(instruction),
    observe: (goal) => client.observe(goal),
    extract: (instruction) => client.extract(instruction),
    close: async () => {
      sessions.delete(channel)
      await client.close().catch(() => undefined)
    }
  }
  sessions.set(channel, session)
  return session
}

export async function closeStagehandSessions(): Promise<void> {
  for (const session of [...sessions.values()]) {
    await session.close().catch(() => undefined)
  }
  sessions.clear()
}
