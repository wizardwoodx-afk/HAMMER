/**
 * Channel B — the credentials browser, on ego lite.
 *
 * ego lite is the browser the owner named for anything that uses their own
 * logged-in accounts: it keeps profiles, cookies and logins on the machine, and
 * hands each agent its own isolated Space inside that browser, so an agent can
 * reach the person's real sessions without ever touching the anonymous search
 * profile. The connection layer is the `ego-browser` command the app puts on the
 * PATH during its own onboarding; the documented form is
 * `ego-browser nodejs -e "<script>"`.
 *
 * Everything here is detection and honest guidance, not invention:
 *   - the vendor ships no Windows install script — the person runs the official
 *     installer once and completes onboarding in the GUI, which is why
 *     `manualStep` is never empty when the runtime is missing;
 *   - the tool names an agent may call come from `ego-browser skill`, printed by
 *     the installed app, and are read at run time instead of being hardcoded
 *     here, because the app's own output is the only authority on them.
 */

import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { rm, writeFile } from 'node:fs/promises'
import type { EngineStatus } from '@shared/browserChannels'
import { CHANNEL_INFO } from '@shared/browserChannels'
import { channelProfileDir, egoLiteDownloadDir } from '../dirs'
import { NODE_RUNTIME_UNAVAILABLE, resolveNodeRuntime } from '../../../nodeRuntime'
import { sanitizedEnv } from './launch'

/** The vendor's own Windows build, straight from the README's download links. */
export const EGOLITE_WINDOWS_INSTALLER_URL =
  'https://cdn.ego.app/setup/windows/x64/egoliteSetup-Y7MbxKIuhzFB.exe'
export const EGOLITE_HOME = 'https://lite.ego.app/'
/** Installs the agent-side skill only; the browser itself is the installer. */
export const EGOLITE_SKILL_INSTALL = 'npx skills add citrolabs/ego-lite'

/** Tail cap for captured stdout/stderr of one `ego-browser` run. */
const MAX_CAPTURED_OUTPUT = 256_000

export interface EgoRunResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  /** The argv as one line, for a claim to be re-checked by hand. What ran is the
   *  array; this rendering is never parsed by anything. */
  command: string
}

const isWindows = process.platform === 'win32'

/** Where the command would be found, and where the app itself would be installed. */
function candidateAppDirs(): string[] {
  const local = process.env.LOCALAPPDATA ?? ''
  const programFiles = process.env['PROGRAMFILES'] ?? ''
  return [local, programFiles]
    .filter(Boolean)
    .flatMap((base) => [join(base, 'ego lite'), join(base, 'Programs', 'ego lite'), join(base, 'ego')])
}

const COMMAND_NAME = 'ego-browser'

/**
 * Forms of the command, best first.
 *
 * A `.exe` (or, off Windows, a plain executable) goes straight to the operating
 * system. A `.cmd`/`.bat` shim is a shell script: Node will not exec one without a
 * shell, and this app bans the shell option outright, so a shim is only useful
 * once the file it actually runs has been resolved out of it.
 */
const COMMAND_FORMS = isWindows ? ['.exe', '.cmd', '.bat', ''] : ['', '.exe']

function pathDirs(): string[] {
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean)
}

/** The command as installed, or null when it is not on PATH at all. */
function whichEgo(): { path: string | null; detail: string } {
  const scripts: string[] = []
  for (const dir of pathDirs()) {
    for (const ext of COMMAND_FORMS) {
      const candidate = join(dir, `${COMMAND_NAME}${ext}`)
      if (!existsSync(candidate)) continue
      // Something the operating system can start on its own wins immediately; a
      // script is kept as a candidate only until the shim is resolved.
      if (ext === '.exe' || ext === '.com' || (!isWindows && ext !== '.exe' && ext !== '.cmd')) {
        return { path: candidate, detail: candidate }
      }
      scripts.push(candidate)
    }
  }
  const first = scripts[0]
  return { path: first ?? null, detail: first ?? `${COMMAND_NAME} is not on the PATH.` }
}

/** What the app can actually run, with the arguments already attached. */
type EgoInvocation =
  | { command: string; args: string[]; env: NodeJS.ProcessEnv; display: string }
  | { unavailable: string }

/**
 * The file a script shim actually starts, read out of its own text.
 *
 * npm's Windows `.cmd` ends in a line that quotes the target with the shim's own
 * directory in `%dp0%` / `%~dp0%`; the POSIX form uses `"$basedir/…"` or
 * `require(…)`. Both are expanded here against the shim's directory, so the app
 * runs the real entrypoint with an argv array instead of handing a script to a
 * shell. Nothing from a caller is involved — only this file's own text.
 */
function shimTarget(
  shim: string
): { command: string; args: string[]; env: NodeJS.ProcessEnv } | { unavailable: string } | null {
  let text: string
  try {
    text = readFileSync(shim, 'latin1')
  } catch {
    return null
  }
  const dir = dirname(shim)
  const expand = (raw: string): string => {
    const base = raw
      .replace(/%~?dp0%?/gi, dir)
      .replace(/\$basedir|"\$\{?basedir\}?"/gi, dir)
      .replace(/\\"/g, '\\')
    return isAbsolute(base) ? base : join(dir, base)
  }
  for (const line of text.split(/\r?\n/).reverse()) {
    const quoted = /["']([^"']*\.(?:js|cjs|mjs|exe))["']/i.exec(line)
    const bare = quoted?.[1] ?? new RegExp(`([^"'\\s]+\\.(?:js|cjs|mjs|exe))`, 'i').exec(line)?.[1]
    if (!bare) continue
    const target = expand(bare)
    if (!existsSync(target)) continue
    if (/\.exe$/i.test(target)) return { command: target, args: [], env: sanitizedEnv() }
    // A JS entrypoint: run it with a Node-compatible binary, the same way the
    // app's own npx seam does. A node.exe next to the shim wins; otherwise the
    // runner is the Node runtime the app resolved (in a development tree that is
    // still the Electron binary with its Node flag).
    const adjacent = join(dir, 'node.exe')
    if (existsSync(adjacent)) return { command: adjacent, args: [target], env: sanitizedEnv() }
    const runtime = resolveNodeRuntime()
    if (runtime) {
      return { command: runtime.command, args: [target], env: { ...sanitizedEnv(), ...runtime.env } }
    }
    return { unavailable: NODE_RUNTIME_UNAVAILABLE }
  }
  return null
}

/** Resolve `ego-browser <args>` into something spawnable directly, or a plain
 *  explanation of why it cannot be run from inside the app. */
function resolveEgoInvocation(args: string[]): EgoInvocation {
  const found = whichEgo()
  const display = [COMMAND_NAME, ...args].join(' ')
  if (!found.path) return { unavailable: found.detail }
  // Windows starts a `.exe`/`.com` on its own; everything else in that family of
  // files is a script for a shell, which is the one thing this app will not do.
  const directlyStartable = /\.(exe|com)$/i.test(found.path) || (!isWindows && !/\.(cmd|bat|ps1|sh)$/i.test(found.path))
  if (directlyStartable) return { command: found.path, args, env: sanitizedEnv(), display }
  const target = shimTarget(found.path)
  if (!target) {
    return {
      unavailable: `ego-browser is installed only as the script ${found.path}, whose real entrypoint could not be read from it, so the app cannot start it without a shell.`
    }
  }
  if ('unavailable' in target) return { unavailable: target.unavailable }
  return { command: target.command, args: [...target.args, ...args], env: target.env, display }
}

/** Detection only: never launches, never downloads. */
export async function egoLiteStatus(): Promise<EngineStatus> {
  const info = CHANNEL_INFO.credentials
  const profileDir = channelProfileDir('credentials')
  const checkedAt = new Date().toISOString()
  const found = whichEgo()
  const runnable = resolveEgoInvocation([])
  const installedApp = candidateAppDirs().filter((dir) => existsSync(dir))
  const installer = findDownloadedInstaller()

  if (found.path && 'command' in runnable) {
    return {
      engine: 'ego-lite',
      channel: 'credentials',
      label: info.label,
      installed: true,
      detail: `Command found at ${found.path}; the app runs it as ${runnable.command}.`,
      location: found.path,
      install: EGOLITE_SKILL_INSTALL,
      profileDir,
      port: info.port,
      checkedAt
    }
  }

  /* A command that exists in a form this app cannot start is reported as missing,
   * with the reason, rather than as a browser the person then never sees open. */
  const unusable = found.path && 'unavailable' in runnable ? runnable.unavailable : ''
  const hints = [
    unusable,
    ...installedApp.map((dir) => `the app folder ${dir} exists but never registered its command`),
    installer ? `the installer is downloaded at ${installer}` : `no installer has been fetched into ${egoLiteDownloadDir()}`
  ].filter(Boolean)

  return {
    engine: 'ego-lite',
    channel: 'credentials',
    label: info.label,
    installed: false,
    detail: `${found.path ? 'ego-browser was found but cannot be started from the app' : 'ego-browser is not on the PATH'}${
      hints.length ? `; ${hints.join('; ')}` : ''
    }.`,
    location: found.path ?? installedApp[0] ?? null,
    install: EGOLITE_WINDOWS_INSTALLER_URL,
    manualStep: isWindows
      ? 'Download and run the installer, open the app once, and finish onboarding — that is what puts ego-browser on the PATH. Open a new terminal afterwards: an existing process will not see the new PATH entry.'
      : 'Install the app, finish onboarding, then confirm in your own terminal that the command resolves.',
    profileDir,
    port: info.port,
    checkedAt
  }
}

function findDownloadedInstaller(): string | null {
  try {
    const dir = egoLiteDownloadDir()
    const file = readdirSync(dir).find((name) => /^egolite.*\.exe$/i.test(name))
    return file ? join(dir, file) : null
  } catch {
    return null
  }
}

/** Already fetched for the person, so the only remaining act is the double-click. */
export function egoLiteInstallerPath(): string | null {
  return findDownloadedInstaller()
}

/**
 * Display only: the argv this run actually used, rendered as one line so a claim
 * can be re-checked by hand. It is never handed to anything that parses it — the
 * spawn below takes the array.
 */
function argvLine(command: string, args: string[]): string {
  return [command, ...args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')
}

/** The last path segment of every argument list, so the log shows intent only. */
export interface EgoRunRequest {
  args: string[]
  /** The script body, when this run executes agent-authored JavaScript. */
  script?: string
  timeoutMs?: number
}

/**
 * Writes a script body where the channel can read it back, and returns its
 * path. Unique per run (never deleted from under a concurrent run of the
 * same script) and removed by the caller when the run settles — the old
 * hash-named files accumulated in `run/` without bound.
 */
async function stageScriptFile(script: string): Promise<string> {
  const dir = join(egoLiteDownloadDir(), 'run')
  mkdirSync(dir, { recursive: true })
  const digest = createHash('sha256').update(script).digest('hex').slice(0, 24)
  const file = join(dir, `${digest}-${randomUUID()}.cjs`)
  await writeFile(file, script, 'utf8')
  return file
}


/**
 * Runs `ego-browser <args...>`: the resolved command, an argv array, and no shell
 * anywhere.
 *
 * The reason this file stays shell-free is the credentials channel itself: a
 * browser script that runs with the person's logins attached must not be able to
 * break out of its own argument and hand a shell a second command. So the script
 * body goes into a file this process wrote inside the channel's own directory, it
 * reaches the tool as exactly one argv element (`require("<that path>")`, a name we
 * generated), and nothing is re-parsed as command syntax at all.
 */
export async function runEgo(request: EgoRunRequest): Promise<EgoRunResult> {
  const timeoutMs = request.timeoutMs ?? 60000
  const args = [...request.args]
  let stagedFile: string | undefined
  if (request.script !== undefined) {
    stagedFile = await stageScriptFile(request.script)
    args.push('-e', `require(${JSON.stringify(stagedFile)})`)
  }
  const resolved = resolveEgoInvocation(args)
  if ('unavailable' in resolved) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: resolved.unavailable,
      command: argvLine('ego-browser', args)
    }
  }
  const command = argvLine(resolved.command, resolved.args)
  return new Promise<EgoRunResult>((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(resolved.command, resolved.args, {
        env: resolved.env,
        shell: false,
        windowsHide: true
      })
    } catch (error) {
      resolve({ ok: false, code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error), command })
      return
    }
    let stdout = ''
    let stderr = ''
    /* A hung or verbose browser process must not grow main-process memory
       without bound: keep the tail, which is where the error usually is. */
    const append = (current: string, chunk: Buffer): string =>
      (current + chunk.toString()).slice(-MAX_CAPTURED_OUTPUT)
    let settled = false
    let timedOut = false
    let hardKill: ReturnType<typeof setTimeout> | undefined
    const settle = (result: EgoRunResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      /* The staged script has done its job (or the run timed out); do not
       * leave it behind. Best-effort: on the timeout path the child may
       * still hold the file briefly on Windows. */
      if (stagedFile) void rm(stagedFile, { force: true }).catch(() => undefined)
      /* On the timeout path the hard-kill MUST survive settle: clearing it
       * here (the old behaviour) cancelled the SIGKILL in the same tick it
       * was armed, so a process ignoring SIGTERM lived forever with its
       * pipes attached. It clears itself when it fires; if the child exits
       * first, kill() is a harmless no-op on a dead process. */
      if (!timedOut && hardKill) clearTimeout(hardKill)
      resolve(result)
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      /* SIGTERM may be ignored: SIGKILL the survivor so its pipes cannot
         keep feeding the listeners after the promise settled */
      hardKill = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }, 2_000)
      hardKill.unref?.()
      settle({ ok: false, code: null, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms.`, command })
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on('error', (error) => {
      settle({ ok: false, code: null, stdout, stderr: error.message, command })
    })
    child.on('close', (code) => {
      const refused = /not recognized|command not found|is not an internal or external/i.test(stderr)
      settle({ ok: code === 0 && !refused, code, stdout, stderr, command })
    })
  })
}

/** Runs the documented `ego-browser nodejs -e "<script>"` form, safely. */
export function runEgoScript(script: string, timeoutMs = 60000): Promise<EgoRunResult> {
  return runEgo({ args: ['nodejs'], script, timeoutMs })
}

/** The documented readiness check, verbatim from the vendor's install notes. */
export function probeEgoRuntime(): Promise<EgoRunResult> {
  return runEgoScript("console.log('ego-browser ready')", 20000)
}

/** The app's own usage guide — the authority on which page tools exist, which is
 *  why the tool names are read from here at run time rather than hardcoded. */
export function egoSkillGuide(): Promise<EgoRunResult> {
  return runEgo({ args: ['skill'], timeoutMs: 15000 })
}

/**
 * Fetches the official Windows installer into the data folder. Downloading is
 * reversible and safe; running it is the person's own act, so this never does it
 * silently — `launchEgoLiteInstaller` is only ever wired to a button they press.
 */
export async function downloadEgoLiteInstaller(
  url = EGOLITE_WINDOWS_INSTALLER_URL,
  onProgress?: (receivedBytes: number) => void
): Promise<{ path: string; bytes: number }> {
  const target = join(egoLiteDownloadDir(), 'egoliteSetup.exe')
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!response.ok || !response.body) {
    throw new Error(`The installer download returned HTTP ${response.status}.`)
  }
  const reader = response.body.getReader()
  let received = 0
  /* Bounded download: a hostile or broken server must not be able to fill
   * the disk. The cap is far above any plausible installer size. */
  const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024
  try {
    for (;;) {
      const read = await reader.read()
      if (read.done) break
      if (read.value) {
        received += read.value.byteLength
        if (received > MAX_INSTALLER_BYTES) {
          throw new Error('The installer download exceeded 1 GB and was aborted.')
        }
        await writeFile(target, read.value, { flag: received === read.value.byteLength ? 'w' : 'a' })
        onProgress?.(received)
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    await rm(target, { force: true }).catch(() => undefined)
    throw error
  }
  return { path: target, bytes: received }
}

/**
 * Hands the downloaded installer to Windows so the person can finish onboarding.
 * The installer is a `.exe`, so it starts directly with no arguments and no shell;
 * the elevation prompt and every click after it belong to the person.
 */
export function launchEgoLiteInstaller(
  path = findDownloadedInstaller(),
  onFailure?: (detail: string) => void
): string {
  const target = path ?? egoLiteInstallerPath()
  if (!target || !existsSync(target)) {
    throw new Error('The installer has not been downloaded yet, so there is nothing to open.')
  }
  const child = spawn(target, [], {
    detached: true,
    stdio: 'ignore',
    env: sanitizedEnv(),
    shell: false,
    windowsHide: false
  })
  child.on('error', (error) => {
    // The window is the person's, so there is nothing here to clean up — but a
    // refusal must reach them rather than die in an unhandled event.
    onFailure?.(error.message)
  })
  child.unref()
  return target
}
