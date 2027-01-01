/**
 * External CLI planner provider (canonical ref `cli:<model>`).
 *
 * Legacy vendor spellings saved by earlier releases are still accepted; the
 * one alias list lives in {@link CLI_PLANNER_ALIASES}. The installed CLI is
 * driven through the external contract defined once in
 * {@link CLI_EXECUTABLE}/{@link cliExecArgs}.
 *
 * Honest streaming note: the CLI writes its answer to stdout and exits; it is
 * not a token-streaming API. This provider therefore collects stdout
 * (buffered) and then yields it line-by-line, so the engine still executes
 * each completed protocol line as it is consumed. The spawn runner is
 * injectable for tests.
 */
import { execFile } from 'node:child_process'
import {
  ProceedError,
  parseModelRef,
  type PlannerProvider,
  type PlannerRequest
} from '@shared/proceeder/core'

/** Canonical vendor token for the external CLI planner. */
export const CLI_PLANNER_VENDOR = 'cli'

/**
 * Every vendor spelling accepted for the external CLI planner.
 *
 * `cli` is canonical. The other keys are a persisted user-facing contract:
 * refs saved by earlier releases (`<alias>:<model>` or a bare alias) must
 * keep resolving, so a spelling is never removed from this map.
 */
export const CLI_PLANNER_ALIASES: Record<string, typeof CLI_PLANNER_VENDOR> = {
  cli: CLI_PLANNER_VENDOR,
  'codex-cli': CLI_PLANNER_VENDOR,
  codex: CLI_PLANNER_VENDOR,
  codexcli: CLI_PLANNER_VENDOR,
  chatgpt: CLI_PLANNER_VENDOR
}

/* ------------------------------------------------------------------ */
/* External contract: the installed CLI this planner drives.           */
/* ------------------------------------------------------------------ */

/**
 * External contract, kept verbatim in this one place: the executable name,
 * the default model id and the argv shape below are the installed CLI's
 * interface, not this codebase's. The planner and the decider both go
 * through these names instead of spelling the invocation again.
 */
export const CLI_EXECUTABLE = 'codex'

/** Default model id understood by the external CLI when a ref omits one. */
export const CLI_PLANNER_DEFAULT_MODEL = 'gpt-5-codex'

/** Build the argv for one non-interactive CLI turn. */
export function cliExecArgs(model: string, prompt: string): string[] {
  const args = ['exec', '--ephemeral', '--sandbox', 'read-only']
  if (model) args.push('-m', model)
  args.push(prompt)
  return args
}

export const CLI_PLANNER_PROTOCOL_TEXT = `You are the Proceeder planner. You control a desktop through the line protocol below.
Output exactly one command per line, and nothing else. No explanations, no markdown, no code fences.

CLICK x y [right|left] [n]
CLICK_REF e7
FILL_REF e3 "text"
TYPE "text"
PRESS ctrl+c
SCROLL up|down|left|right n
DRAG x1 y1 x2 y2
MOVE x y
FOCUS "title"
SCREENSHOT
ASK "question"
DONE "summary"

Coordinates are screen pixels. Use SCREENSHOT when you need to see the current screen before deciding.
Use ASK "question" when you are blocked and need information from the user.
Use DONE "summary" as the final line when the task is complete.`

export interface CliSpawnResult {
  stdout: string
  stderr?: string
  exitCode?: number
  code?: number
}

export type CliSpawnRunner = (
  command: string,
  args: string[],
  options: { signal?: AbortSignal }
) => Promise<string | CliSpawnResult>

export interface CliPlannerDeps {
  /** Injectable spawn runner (promise style). Callback-style runners are also adapted. */
  spawnFn?: CliSpawnRunner
  spawnRunner?: CliSpawnRunner
  runner?: CliSpawnRunner
  timeoutMs?: number
  /** Executable name/path. Default {@link CLI_EXECUTABLE}. */
  command?: string
  model?: string
}

function makeAbortErrorLocal(message: string): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function scrub(text: string, secret?: string | null): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
}

const defaultSpawnRunner: CliSpawnRunner = (command, args, options) => {
  return new Promise<string | CliSpawnResult>((resolve, reject) => {
    execFile(
      command,
      args,
      { signal: options.signal, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '')
        const errText = String(stderr ?? '')
        if (error) {
          if (options.signal?.aborted || error.name === 'AbortError') {
            reject(makeAbortErrorLocal('CLI planner aborted'))
            return
          }
          const code =
            typeof (error as { code?: unknown }).code === 'number'
              ? ` (exit ${(error as { code: number }).code})`
              : ''
          const detail = errText.replace(/\s+/g, ' ').trim().slice(0, 300)
          reject(
            new ProceedError(
              'provider',
              `CLI planner failed${code}${detail ? `: ${detail}` : ''}`
            )
          )
          return
        }
        resolve({ stdout: out, stderr: errText })
      }
    )
  })
}

async function collectChildStdout(child: any): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    child.stdout?.on?.('data', (chunk: unknown) => {
      out += String(chunk)
    })
    child.stdout?.on?.('end', () => resolve(out))
    child.on?.('error', reject)
    child.on?.('close', () => resolve(out))
  })
}

async function runSpawn(
  runner: CliSpawnRunner,
  command: string,
  args: string[],
  signal: AbortSignal
): Promise<string> {
  let raw: unknown
  try {
    if (runner.length >= 4) {
      raw = await new Promise<unknown>((resolvePromise, rejectPromise) => {
        const cb = (err: unknown, stdout?: unknown, stderr?: unknown): void => {
          if (err) rejectPromise(err)
          else if (typeof stdout === 'string') resolvePromise({ stdout, stderr: String(stderr ?? '') })
          else resolvePromise(stdout)
        }
        const maybe = (runner as any)(command, args, { signal }, cb)
        if (maybe && typeof maybe.catch === 'function') maybe.catch(rejectPromise)
      })
    } else {
      raw = await runner(command, args, { signal })
    }
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw makeAbortErrorLocal('CLI planner aborted')
    }
    if (error instanceof ProceedError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new ProceedError('provider', `CLI planner failed: ${scrub(message.replace(/\s+/g, ' ').slice(0, 300))}`)
  }
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, any>
    if (record.stdout && typeof record.stdout === 'object' && typeof record.stdout.on === 'function') {
      return collectChildStdout(raw)
    }
    const code = record.exitCode ?? record.code
    if (typeof code === 'number' && code !== 0) {
      const detail = String(record.stderr ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
      throw new ProceedError('provider', `CLI planner failed (exit ${code})${detail ? `: ${detail}` : ''}`)
    }
    if (typeof record.stdout === 'string') return record.stdout
  }
  throw new ProceedError('provider', 'CLI planner returned a malformed result (expected stdout text)')
}

export function buildCliPrompt(req: {
  task: string
  mode: PlannerRequest['mode']
  history?: string[]
  elements?: PlannerRequest['elements']
}): string {
  const parts = [CLI_PLANNER_PROTOCOL_TEXT, '', `Mode: ${req.mode}`, `Task: ${req.task}`]
  if (req.history && req.history.length > 0) {
    parts.push('', 'Previous steps:')
    for (const entry of req.history) parts.push(`- ${entry}`)
  }
  if (req.elements && req.elements.length > 0) {
    parts.push('', 'Desktop elements (prefer CLICK_REF/FILL_REF with these refs):')
    for (const el of req.elements.slice(0, 60)) {
      parts.push(
        `- ${el.ref} [${el.controlType || el.role || 'element'}] "${el.title}" (${el.bounds.x},${el.bounds.y})${el.enabled ? '' : ' disabled'}`
      )
    }
  }
  return parts.join('\n')
}

function parseCliRef(
  ref: string,
  deps: CliPlannerDeps
): { model: string; id: string } {
  const trimmed = ref.trim()
  const supported = 'openai, anthropic, gemini, openrouter, local, cli, demo'
  // Own-property lookup: `constructor`/`toString` must not resolve from
  // Object.prototype as if they were CLI aliases.
  const isAlias = (name: string): boolean =>
    Object.prototype.hasOwnProperty.call(CLI_PLANNER_ALIASES, name)
  try {
    const parsed = parseModelRef(trimmed)
    const raw = parsed.provider.toLowerCase()
    if (!isAlias(raw)) {
      throw new ProceedError(
        'provider-unknown',
        `Unknown Proceeder planner vendor "${raw}" in ref "${ref}". Supported vendors: ${supported}.`
      )
    }
    return { model: parsed.model, id: `${CLI_PLANNER_VENDOR}:${parsed.model}` }
  } catch (error) {
    if (error instanceof ProceedError) throw error
    const bare = trimmed.toLowerCase().replace(/:$/, '')
    if (isAlias(bare)) {
      const model = deps.model ?? CLI_PLANNER_DEFAULT_MODEL
      return { model, id: `${CLI_PLANNER_VENDOR}:${model}` }
    }
    if (deps.model) return { model: deps.model, id: `${CLI_PLANNER_VENDOR}:${deps.model}` }
    throw new ProceedError(
      'provider-unknown',
      `Invalid CLI planner ref "${ref}". Expected "${CLI_PLANNER_VENDOR}:<model>". Supported vendors: ${supported}.`
    )
  }
}

export class CliPlanner implements PlannerProvider {
  readonly id: string
  readonly model: string
  private readonly deps: CliPlannerDeps
  private readonly command: string

  constructor(ref: string = `${CLI_PLANNER_VENDOR}:${CLI_PLANNER_DEFAULT_MODEL}`, deps: CliPlannerDeps = {}) {
    const parsed = parseCliRef(ref, deps)
    this.id = parsed.id
    this.model = parsed.model
    this.deps = deps
    this.command = deps.command ?? CLI_EXECUTABLE
  }

  async *plan(req: PlannerRequest): AsyncIterable<string> {
    if (req.signal.aborted) throw makeAbortErrorLocal('CLI planner aborted')
    const prompt = buildCliPrompt(req)
    const args = cliExecArgs(this.model, prompt)

    const timeoutMs = this.deps.timeoutMs ?? 120_000
    const controller = new AbortController()
    let timedOut = false
    const onAbort = (): void => controller.abort()
    if (req.signal.aborted) controller.abort()
    else req.signal.addEventListener('abort', onAbort, { once: true })
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            controller.abort()
          }, timeoutMs)
        : undefined
    const timerAny = timer as unknown as { unref?: () => void } | undefined
    timerAny?.unref?.()

    try {
      const runner = this.deps.spawnFn ?? this.deps.spawnRunner ?? this.deps.runner ?? defaultSpawnRunner
      // Buffered by necessity: the external CLI is not token-streaming (see header).
      const stdout = await runSpawn(runner, this.command, args, controller.signal)
      if (controller.signal.aborted) {
        throw makeAbortErrorLocal(
          timedOut ? `CLI planner timed out after ${timeoutMs}ms (aborted)` : 'CLI planner aborted'
        )
      }
      for (const line of stdout.split(/\r?\n/)) {
        if (req.signal.aborted) throw makeAbortErrorLocal('CLI planner aborted')
        if (line.trim() === '') continue
        // Re-terminate each buffered line with "\n" so the engine parser
        // executes it immediately instead of concatenating bare lines.
        yield `${line}\n`
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw makeAbortErrorLocal(
          timedOut ? `CLI planner timed out after ${timeoutMs}ms (aborted)` : 'CLI planner aborted'
        )
      }
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      req.signal.removeEventListener('abort', onAbort)
    }
  }
}

export function createCliPlanner(ref: string, deps?: CliPlannerDeps): CliPlanner
export function createCliPlanner(deps: CliPlannerDeps & { model?: string }): CliPlanner
export function createCliPlanner(
  refOrDeps: string | (CliPlannerDeps & { model?: string }) = `${CLI_PLANNER_VENDOR}:${CLI_PLANNER_DEFAULT_MODEL}`,
  maybeDeps: CliPlannerDeps = {}
): CliPlanner {
  if (typeof refOrDeps === 'string') return new CliPlanner(refOrDeps, maybeDeps)
  const deps = refOrDeps
  return new CliPlanner(`${CLI_PLANNER_VENDOR}:${deps.model ?? CLI_PLANNER_DEFAULT_MODEL}`, deps)
}

/** Legacy alias kept for callers that imported the vendor-spelling factory name. */
export const createCliAliasPlanner = createCliPlanner
