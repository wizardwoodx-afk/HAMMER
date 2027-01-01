import { execFile } from 'node:child_process'
import {
  isExternalAdapterUsableBy,
  type ExternalAdapterExecutor,
  type ExternalAdapterRunRequest
} from '../../services/externalAdapters'
import { assertPublicHttpTarget } from '../../egressGuard'

/**
 * The real run path behind the external_adapters tool door.
 *
 * Descriptors are operator-declared configuration (the operator registers
 * their own agent runtimes in their own app), and every invocation still
 * arrives through the governed dispatch — policy gateway, approvals and
 * sensitive-action kinds all apply to the tool call itself, exactly like
 * the shell tool. This runner adds no second execution path of its own:
 * it only executes what a registered descriptor declares, under three
 * hard rules:
 *
 * - CLI adapters run through execFile with an explicit argv — never a
 *   shell — after tokenizing the template (quotes honored) and
 *   substituting {prompt}/{model}/{tool} per token. Only env NAMES the
 *   descriptor lists are passed through, values resolved from this
 *   process's environment at run time.
 * - HTTP adapters POST JSON to the declared endpoint after the standard
 *   egress guard (loopback admitted for operator-declared local agents;
 *   private/metadata space stays refused). Redirects are never chased.
 * - MCP adapters refuse honestly: their execution path is the MCP tool
 *   surface, not this runner — a probe/spec is not a run.
 *
 * Principal scoping is re-checked here before anything spawns or fetches,
 * so a stale spec can never become a run.
 */

export interface AdapterExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type AdapterExecFile = (
  file: string,
  args: string[],
  opts: { timeoutMs: number; cwd?: string; env: Record<string, string> }
) => Promise<AdapterExecResult>

const defaultExecFile: AdapterExecFile = (file, args, opts) =>
  new Promise((resolveRun) => {
    execFile(
      file,
      args,
      {
        timeout: opts.timeoutMs,
        maxBuffer: 1024 * 1024,
        cwd: opts.cwd,
        env: opts.env,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolveRun({ exitCode: 0, stdout: String(stdout), stderr: String(stderr) })
          return
        }
        const code = typeof error.code === 'number' ? error.code : 1
        resolveRun({
          exitCode: code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || error.message
        })
      }
    )
  })

const MAX_OUTPUT_CHARS = 100_000

function capOutput(text: string): string {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[output truncated at ${MAX_OUTPUT_CHARS} chars]`
    : text
}

/**
 * Split a command template into argv honoring single/double quotes.
 * Backslash escapes the next character inside double quotes only; there is
 * no shell, so `&&`, `|`, `>`, `$()` etc. are ordinary argument text.
 */
export function tokenizeCommandTemplate(template: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasCurrent = false
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i]
    if (quote === '"') {
      if (ch === '\\' && i + 1 < template.length) {
        current += template[i + 1]
        i += 1
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      hasCurrent = true
    } else if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      hasCurrent = true
    } else if (ch === '"' || ch === "'") {
      quote = ch
      hasCurrent = true
    } else if (/\s/.test(ch)) {
      if (hasCurrent) {
        tokens.push(current)
        current = ''
        hasCurrent = false
      }
    } else {
      current += ch
      hasCurrent = true
    }
  }
  if (quote !== null) {
    throw new Error(`Unterminated ${quote === '"' ? 'double' : 'single'} quote in the adapter command template.`)
  }
  if (hasCurrent) tokens.push(current)
  return tokens
}

function substituteToken(token: string, req: ExternalAdapterRunRequest): string {
  return token
    .split('{prompt}')
    .join(req.prompt)
    .split('{model}')
    .join(req.model ?? '')
    .split('{tool}')
    .join(req.tool ?? '')
}

export interface ExternalAdapterRunnerDeps {
  execFileFn?: AdapterExecFile
  fetchFn?: typeof fetch
  /** Environment source for descriptor envBindings (defaults to process.env). */
  env?: Record<string, string | undefined>
  /** Working directory for CLI adapters (defaults to the caller's workspace). */
  cwd?: string
  timeoutMs?: number
}

/** Build the executor the external_adapters door injects into the registry tools. */
export function buildExternalAdapterExecutor(deps: ExternalAdapterRunnerDeps = {}): ExternalAdapterExecutor {
  const execFileFn = deps.execFileFn ?? defaultExecFile
  const fetchFn = deps.fetchFn ?? fetch
  const sourceEnv = deps.env ?? process.env
  const timeoutMs = deps.timeoutMs ?? 120_000

  return async (req: ExternalAdapterRunRequest) => {
    const { descriptor } = req
    if (req.principalId !== undefined && !isExternalAdapterUsableBy(descriptor, req.principalId)) {
      return {
        content: `Principal "${req.principalId}" may not use external adapter "${descriptor.id}".`,
        isError: true
      }
    }

    if (descriptor.kind === 'mcp') {
      return {
        content:
          `Adapter "${descriptor.id}" is an MCP server: execution goes through the MCP tool surface, ` +
          'not this runner. Register it as an MCP connection instead.',
        isError: true
      }
    }

    if (descriptor.kind === 'cli') {
      const template = descriptor.commandTemplate ?? ''
      let tokens: string[]
      try {
        tokens = tokenizeCommandTemplate(template).map((token) => substituteToken(token, req))
      } catch (error) {
        return {
          content: `Adapter "${descriptor.id}" command template is invalid: ${error instanceof Error ? error.message : String(error)}`,
          isError: true
        }
      }
      const [file, ...args] = tokens
      if (!file) {
        return { content: `Adapter "${descriptor.id}" declares an empty command template.`, isError: true }
      }
      const env: Record<string, string> = {}
      for (const name of descriptor.envBindings) {
        const value = sourceEnv[name]
        if (value !== undefined) env[name] = value
      }
      try {
        const result = await execFileFn(file, args, { timeoutMs, cwd: deps.cwd, env })
        const combined = capOutput([result.stdout, result.stderr].filter(Boolean).join('\n'))
        return result.exitCode === 0
          ? { content: combined || '(no output)' }
          : {
              content: `Adapter "${descriptor.id}" exited ${result.exitCode}:\n${combined || '(no output)'}`,
              isError: true
            }
      } catch (error) {
        return {
          content: `Adapter "${descriptor.id}" could not run: ${error instanceof Error ? error.message : String(error)}`,
          isError: true
        }
      }
    }

    // http
    const rawUrl = descriptor.urlTemplate ?? ''
    const url = rawUrl
      .split('{prompt}')
      .join(encodeURIComponent(req.prompt))
      .split('{model}')
      .join(encodeURIComponent(req.model ?? ''))
      .split('{tool}')
      .join(encodeURIComponent(req.tool ?? ''))
    let targetUrl: string
    try {
      targetUrl = (await assertPublicHttpTarget(url, undefined, { allowLoopback: true })).url
    } catch (error) {
      return {
        content: `Adapter "${descriptor.id}" endpoint refused: ${error instanceof Error ? error.message : String(error)}`,
        isError: true
      }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 30_000))
    try {
      const response = await fetchFn(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: req.prompt,
          ...(req.model ? { model: req.model } : {}),
          ...(req.tool ? { tool: req.tool } : {})
        }),
        redirect: 'manual',
        signal: controller.signal
      })
      const text = capOutput(await response.text())
      return response.status >= 400
        ? {
            content: `Adapter "${descriptor.id}" answered HTTP ${response.status} ${response.statusText}:\n${text}`,
            isError: true
          }
        : { content: text || `(HTTP ${response.status}, no body)` }
    } catch (error) {
      return {
        content: `Adapter "${descriptor.id}" request failed: ${error instanceof Error ? error.message : String(error)}`,
        isError: true
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
