import { exec, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { defineTool } from './types'
import { isDeniedPath, resolveSafePath } from '../../security'
import { truncate } from '../../util'

const execAsync = promisify(exec)

/**
 * Defence in depth only. `run_command` now requires approval in every
 * permission mode, so this list is a guard against obvious accidents rather
 * than a security boundary: it is a pattern match and can be evaded.
 */
export const BLOCKED_COMMAND_PATTERNS = [
  /\bformat(\.com)?\b/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /\bshutdown\b/i,
  /\bpoweroff\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bdd\s+of=\/dev\//i,
  // rm -rf /, /*, /., ~, $HOME and drive roots; trailing globs included.
  /\brm\s+(?:-[a-z]+\s+)*-[a-z]*[rf][a-z]*\s+["']?(?:\/|~|\$HOME)\/?\*?["']?(?:\s|$)/i,
  /\brm\s+(?:-[a-z]+\s+)*-[a-z]*[rf][a-z]*\s+["']?[A-Z]:[\\/]/i,
  // Windows recursive deletes.
  /\b(?:rd|rmdir)\b[^\n|;&]*\/s\b/i,
  /\bdel\b[^\n|;&]*(?:\/[fsq]\b[^\n|;&]*){2,}/i,
  /\bRemove-Item\b[^\n|;&]*-Recurse\b/i,
  /\b(?:Remove-Item|ri)\b[^\n|;&]*-Force\b[^\n|;&]*-Recurse\b/i,
  // Dynamic execution and download-to-disk helpers.
  /\bInvoke-Expression\b|\biex\s/i,
  // An encoded command hides its whole payload from the person approving it.
  /\b(?:powershell|pwsh)\b[^\n|;&]*\s-(?:e|ec|enc|encodedcommand)\b/i,
  // Decoding a blob straight into an interpreter is the same trick by hand.
  /\bbase64\b[^\n|;&]*(?:-d|--decode)\b[^\n|;&]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|powershell|pwsh|cmd|python\d?|node|perl|ruby)\b/i,
  /\bcertutil\b[^\n|;&]*-urlcache\b/i,
  /\bbitsadmin\b[^\n|;&]*\/transfer\b/i,
  /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|powershell|pwsh|cmd|iex|python|node)\b/i,
  // Persistence and link tricks.
  /\bmklink\b/i,
  /\breg\s+add\b[^\n]*(?:\\Run(?:Once)?\b|\\CurrentVersion\\Run)/i,
  // Disk wipers.
  /\bcipher\s+\/w\b/i,
  /\b(?:sdelete|shred)\b/i
]

const DESTRUCTIVE_VERB =
  /(?:^|[;&|]\s*)\s*(?:sudo\s+)?(?:rm|rd|rmdir|del|erase|format|mkfs|diskpart|shutdown|cipher|sdelete|shred|reg)\b/i

/** NUL bytes always truncate or split a command line. The newline check is
 *  about destructive verbs hiding on a later line; a single-line command
 *  needs no screening here (the BLOCKED list applies regardless). */
export function isBlockedCommand(command: string): boolean {
  if (command.includes('\u0000')) return true
  if (!/[\r\n]/.test(command)) return false
  return command
    .split(/[\r\n]+/)
    .some((line) => DESTRUCTIVE_VERB.test(line))
}

/**
 * Split a command line into the subcommands a shell will actually run, on
 * `;`, `&&`, `||`, `|`, `&` and newlines, while respecting single and double
 * quotes (a `;` inside a commit message is one command, not two). Backslash
 * escapes are kept verbatim outside single quotes. `balanced` is false when a
 * quote never closed: the split cannot be trusted then, and callers fail
 * closed instead of scanning a guess.
 */
export function splitShellSubcommands(command: string): {
  subcommands: string[]
  balanced: boolean
} {
  const subcommands: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  const push = (): void => {
    const trimmed = current.trim()
    if (trimmed) subcommands.push(trimmed)
    current = ''
  }
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote !== null) {
      current += char
      if (char === '\\' && quote === '"' && index + 1 < command.length) {
        current += command[index + 1]
        index += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '\\' && index + 1 < command.length) {
      current += char + command[index + 1]
      index += 1
      continue
    }
    if (char === ';' || char === '\n' || char === '\r') {
      push()
      continue
    }
    if (char === '&' || char === '|') {
      push()
      if (command[index + 1] === char) index += 1
      continue
    }
    current += char
  }
  push()
  return { subcommands, balanced: quote === null }
}

/** What the static screen learned about one command line, before any process
 *  exists and before any approval is asked. */
export interface ShellCommandAnalysis {
  /** The subcommands the shell will run, in order (best effort when unbalanced). */
  subcommands: string[]
  /** False when quotes never closed and the split is a guess. */
  analyzable: boolean
  /** The first safety-policy refusal in plain words, or null when it passes. */
  blocked: string | null
}

/**
 * The one static screen for a shell command, shared by the tool's execution
 * and by the summary the person reads BEFORE approving it: the blocked list
 * is applied to every subcommand, so the verdict shown pre-approval is the
 * verdict that runs. Quoting that never closes is refused (fail closed): the
 * screen cannot honestly claim to know what would run.
 */
export function analyzeShellCommand(command: string): ShellCommandAnalysis {
  if (typeof command !== 'string' || command.includes('\u0000')) {
    return { subcommands: [], analyzable: false, blocked: 'This command is blocked by the safety policy.' }
  }
  const { subcommands, balanced } = splitShellSubcommands(command)
  const candidates = subcommands.length > 0 ? subcommands : [command]
  /* Both views: the whole line keeps patterns that span a separator (a
   * download piped into a shell), and each subcommand keeps the check honest
   * when a later part would hide behind an earlier one. */
  const matched = [command, ...candidates].some((candidate) =>
    BLOCKED_COMMAND_PATTERNS.some((pattern) => pattern.test(candidate))
  )
  if (matched) {
    return { subcommands, analyzable: balanced, blocked: 'This command is blocked by the safety policy.' }
  }
  if (isBlockedCommand(command)) {
    return { subcommands, analyzable: balanced, blocked: 'This command is blocked by the safety policy.' }
  }
  if (!balanced) {
    return {
      subcommands,
      analyzable: false,
      blocked:
        'This command has an unterminated quote, so it cannot be screened safely and is refused.'
    }
  }
  return { subcommands, analyzable: true, blocked: null }
}

const CREDENTIAL_SEGMENT =
  /(?:^|[\\/~])\.(?:ssh|aws|gnupg|kube)(?:[\\/]|$)|\.docker[\\/]config\.json|microsoft[\\/]credentials|system32[\\/]config/i

const NETWORK_TOOL =
  /\b(?:curl|wget|nc|ncat|netcat|ftp|sftp|scp|ssh|telnet|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/i

const ENV_DUMP = /(?:^|[\s;&|(])(?:env|printenv|set)(?:\s*[|&;>]|\s*$)/i

function commandTokens(command: string): string[] {
  return command
    .split(/[\s"'`|&;<>()]+/)
    .map((token) => token.replace(/^[=]+|[=]+$/g, ''))
    .filter(Boolean)
}

function deniedToken(token: string, roots: string[]): boolean {
  let value = token.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole)
  if (value.startsWith('~')) value = join(homedir(), value.slice(1).replace(/^[\\/]+/, ''))
  if (!value || (!isAbsolute(value) && !/[\\/]/.test(value))) return false
  const candidates = isAbsolute(value) ? [value] : roots.filter(Boolean).map((root) => join(root, value))
  return candidates.some((candidate) => isDeniedPath(candidate, 'read') !== null)
}

/** A pattern screen, not a boundary: it refuses the obvious request before a
 *  process exists, and a command may still evade it. */
export function screenCommand(command: string, roots: string[]): string | null {
  if (!command || command.includes('\u0000')) return 'This command is blocked by the safety policy.'
  if (/--no-preserve-root\b/i.test(command)) {
    return 'Refusing a command that would remove the filesystem root.'
  }
  if (ENV_DUMP.test(command) && NETWORK_TOOL.test(command)) {
    return 'Refusing to send this machine\'s environment to a network tool.'
  }
  for (const token of commandTokens(command)) {
    if (CREDENTIAL_SEGMENT.test(token)) {
      return 'Refusing a command that names a saved-credential location.'
    }
    if (deniedToken(token, roots)) {
      return 'Refusing a command that reaches a saved-credential location.'
    }
  }
  return null
}

function sanitizedEnv(): NodeJS.ProcessEnv {
  const keep = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'ComSpec',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'HOME',
    'LANG',
    'LC_ALL',
    'TERM',
    'SHELL'
  ]
  const env: NodeJS.ProcessEnv = {}
  for (const key of keep) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/**
 * The only audited process spawn in the agent.
 *
 * Everything that needs to run a command goes through here — the model's
 * `run_command` and the project's own checks alike — so the environment
 * allowlist and the shell choice cannot drift into two different places. The
 * sink scan in security-sinks.test.ts permits exactly this file to spawn a
 * shell; adding a second one is the regression that guard exists to catch.
 */
export async function spawnAudited(
  line: string,
  cwd: string,
  options: { timeout: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  return execAsync(line, {
    cwd,
    timeout: options.timeout,
    maxBuffer: 3 * 1024 * 1024,
    windowsHide: true,
    env: options.env ?? sanitizedEnv(),
    shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/bash'
  })
}

/* ── background jobs ───────────────────────────────────────────────────────
   Long commands (builds, test suites, deploys) must not hold the turn hostage:
   `background: true` starts the SAME audited spawn, returns a job id at once,
   and the work keeps running while the agent does something else. Completion
   is observed with job_output; job_stop kills the tree. Bounds are hard:
   at most 8 running at once, every job killed at 2 hours, output ring-capped.
   Jobs live in this process only — an app restart loses them, and job_output
   says so plainly instead of pretending otherwise. */

export type ShellJobStatus = 'running' | 'done' | 'failed' | 'stopped' | 'timed_out'

export interface ShellJobView {
  id: string
  command: string
  cwd: string
  startedAt: string
  status: ShellJobStatus
  exitCode: number | null
  outputChars: number
}

interface ShellJobRecord extends ShellJobView {
  chunks: string[]
  child: ChildProcess | null
  timer: NodeJS.Timeout | null
}

const MAX_RUNNING_JOBS = 8
const MAX_FINISHED_JOBS = 50
const MAX_JOB_MS = 2 * 3_600_000
const MAX_JOB_OUTPUT_CHARS = 200_000
const jobs = new Map<string, ShellJobRecord>()
let jobSeq = 0

function pruneFinishedJobs(): void {
  const finishedIds: string[] = []
  for (const [id, record] of jobs) {
    if (record.status !== 'running') finishedIds.push(id)
  }
  const excess = finishedIds.length - MAX_FINISHED_JOBS
  for (let i = 0; i < excess; i += 1) {
    jobs.delete(finishedIds[i])
  }
}

function jobView(job: ShellJobRecord): ShellJobView {
  return {
    id: job.id,
    command: job.command,
    cwd: job.cwd,
    startedAt: job.startedAt,
    status: job.status,
    exitCode: job.exitCode,
    outputChars: job.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  }
}

function appendJobOutput(job: ShellJobRecord, chunk: string): void {
  job.chunks.push(chunk)
  let total = job.chunks.reduce((sum, c) => sum + c.length, 0)
  while (total > MAX_JOB_OUTPUT_CHARS && job.chunks.length > 1) {
    total -= job.chunks.shift()!.length
  }
}

function killJobTree(job: ShellJobRecord): void {
  const child = job.child
  const pid = child?.pid
  if (pid && process.platform === 'win32') {
    /* taskkill is the only thing that reaches the grandchildren on Windows.
     * It runs synchronously and BEFORE killing cmd.exe: killing the parent
     * first reparents the tree and makes `/T` miss the real work. The quit
     * path and the 2-hour timer need the tree gone before they return. */
    const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    if (result.status === 0) return
  }
  try {
    child?.kill()
  } catch {
    /* already gone */
  }
}

/** Start one background job through the same audited spawn seam. Exported for
 *  tests; the tool below is the model's door. */
export function startBackgroundJob(command: string, cwd: string): ShellJobRecord {
  const running = [...jobs.values()].filter((j) => j.status === 'running').length
  if (running >= MAX_RUNNING_JOBS) {
    throw new Error(`Already running ${MAX_RUNNING_JOBS} background jobs; wait for one to finish or stop one with job_stop.`)
  }
  jobSeq += 1
  const id = `job_${Date.now().toString(36)}_${jobSeq}`
  const child = spawn(command, {
    cwd,
    shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/bash',
    env: sanitizedEnv(),
    windowsHide: true
  })
  const job: ShellJobRecord = {
    id,
    command,
    cwd,
    startedAt: new Date().toISOString(),
    status: 'running',
    exitCode: null,
    outputChars: 0,
    chunks: [],
    child,
    timer: null
  }
  jobs.set(id, job)
  child.stdout?.on('data', (data: Buffer) => appendJobOutput(job, data.toString('utf8')))
  child.stderr?.on('data', (data: Buffer) => appendJobOutput(job, data.toString('utf8')))
  job.timer = setTimeout(() => {
    if (job.status === 'running') {
      job.status = 'timed_out'
      killJobTree(job)
      pruneFinishedJobs()
    }
  }, MAX_JOB_MS)
  job.timer.unref?.()
  child.on('error', (error) => {
    if (job.status !== 'running') return
    job.status = 'failed'
    appendJobOutput(job, `\n[spawn error: ${error.message}]`)
    if (job.timer) clearTimeout(job.timer)
    pruneFinishedJobs()
  })
  child.on('close', (code) => {
    if (job.timer) clearTimeout(job.timer)
    job.child = null
    if (job.status === 'running') {
      job.status = code === 0 ? 'done' : 'failed'
      job.exitCode = code
    } else if (job.status === 'timed_out') {
      job.exitCode = code
    }
    pruneFinishedJobs()
  })
  return job
}

export function getShellJob(id: string): ShellJobView | null {
  const job = jobs.get(id)
  return job ? jobView(job) : null
}

export function shellJobOutput(id: string, tailChars = 8000): string | null {
  const job = jobs.get(id)
  if (!job) return null
  const all = job.chunks.join('')
  const tail = all.slice(-Math.max(1, Math.min(50_000, tailChars)))
  return tail
}

/** Stops every running job. App shutdown path; tests use it for cleanup. */
export function stopAllShellJobs(): void {
  for (const job of jobs.values()) {
    if (job.status === 'running') {
      job.status = 'stopped'
      killJobTree(job)
    }
    if (job.timer) clearTimeout(job.timer)
  }
  jobs.clear()
}

export const runCommandTool = defineTool({
  name: 'run_command',
  title: 'Run command',
  description:
    'Run a shell command inside the task workspace or a granted folder. Always requires approval, in every permission mode. Use for legitimate build, inspection, and file-processing tasks. Avoid destructive or interactive commands. For anything that may run longer than ~30 seconds, pass background: true — it returns a job id at once and keeps running while you do other work; check it with job_output.',
  schema: z.object({
    command: z.string().min(1).describe('Shell command to execute.'),
    cwd: z.string().optional().describe('Working directory; defaults to the task workspace.'),
    timeout_seconds: z.number().int().min(1).max(300).optional(),
    background: z.boolean().optional().describe('Run detached and return a job id immediately instead of waiting for completion.')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'always',
  /* A shell command is approved one at a time; there is no standing grant. */
  allowAlways: false,
  execute: async (args, ctx) => {
    if (!ctx.allowShell) {
      return { content: 'Shell access is disabled in Settings → Permissions.', isError: true }
    }
    /* The same static screen the approval summary showed: one verdict, read
     * once, applied to every subcommand. */
    const analysis = analyzeShellCommand(args.command)
    if (analysis.blocked) {
      return { content: analysis.blocked, isError: true }
    }
    const screened = screenCommand(args.command, ctx.roots)
    if (screened) return { content: screened, isError: true }
    // NUL/control chars at the edges are refused before process spawn.
    if (/[\u0000-\u0008\u000E-\u001F]/.test(args.command)) {
      return { content: 'This command contains control characters and is blocked by the safety policy.', isError: true }
    }
    try {
      const cwd = await resolveSafePath(ctx.roots, args.cwd ?? ctx.workspace, { mode: 'read' })
      if (args.background === true) {
        const job = startBackgroundJob(args.command, cwd)
        return {
          content: `Background job ${job.id} started in ${cwd}. It keeps running after this turn — do other work now and check \`job_output\` (${job.id}) for progress and its exit code when done. Jobs die with the app and are killed after 2 hours.`
        }
      }
      const timeout = (args.timeout_seconds ?? 60) * 1000
      const result = await spawnAudited(args.command, cwd, { timeout })
      const output = [result.stdout, result.stderr].filter(Boolean).join('\n')
      return {
        content: `Exit code: 0\n\n${truncate(output || '(no output)', 20000)}`
      }
    } catch (error) {
      const anyError = error as Error & { code?: number | string; stdout?: string; stderr?: string; killed?: boolean }
      if (anyError.killed) {
        return { content: `Command timed out after ${args.timeout_seconds ?? 60}s.`, isError: true }
      }
      const output = [anyError.stdout, anyError.stderr].filter(Boolean).join('\n') || anyError.message
      return {
        content: `Exit code: ${anyError.code ?? 'unknown'}\n\n${truncate(output, 20000)}`,
        isError: true
      }
    }
  },
  summarize: (args) => {
    /* Pre-approval honesty: the person sees the exact command AND whether the
     * static screen will refuse it, so no approval is spent on a command the
     * safety policy would reject anyway. */
    const analysis = analyzeShellCommand(args.command)
    return analysis.blocked
      ? `${args.command} [will be refused: ${analysis.blocked}]`
      : args.command
  }
})

export const jobOutputTool = defineTool({
  name: 'job_output',
  title: 'Check background job',
  description:
    'Read a background shell job started with run_command background:true — its status, exit code, and recent output. Never blocks. Unknown ids (including after an app restart, which loses jobs) say so plainly.',
  schema: z.object({
    job_id: z.string().min(1).describe('The job id returned when the job started.'),
    tail_chars: z.number().int().min(1).max(50_000).optional().describe('How many trailing output characters to return (default 8000).')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    if (!ctx.allowShell) {
      return { content: 'Shell access is disabled in Settings → Permissions.', isError: true }
    }
    const view = getShellJob(args.job_id)
    if (!view) {
      return {
        content: `No such background job "${args.job_id}". Background jobs live only in this app run; if the app restarted, the job is gone — rerun the command.`,
        isError: true
      }
    }
    const output = shellJobOutput(args.job_id, args.tail_chars ?? 8000) ?? ''
    return {
      content: `Job ${view.id} [${view.status}]${view.exitCode !== null ? ` exit ${view.exitCode}` : ''} · started ${view.startedAt} · ${view.outputChars} output chars\nCommand: ${view.command}\n\n${output || '(no output yet)'}`
    }
  },
  summarize: (args) => `job ${args.job_id}`
})

export const jobStopTool = defineTool({
  name: 'job_stop',
  title: 'Stop background job',
  description: 'Kill a running background shell job and its whole process tree. Always requires approval.',
  schema: z.object({
    job_id: z.string().min(1).describe('The job id to stop.')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'always',
  allowAlways: false,
  execute: async (args, ctx) => {
    if (!ctx.allowShell) {
      return { content: 'Shell access is disabled in Settings → Permissions.', isError: true }
    }
    const job = jobs.get(args.job_id)
    if (!job) {
      return { content: `No such background job "${args.job_id}".`, isError: true }
    }
    if (job.status !== 'running') {
      return { content: `Job ${job.id} already finished (${job.status}${job.exitCode !== null ? `, exit ${job.exitCode}` : ''}).` }
    }
    job.status = 'stopped'
    if (job.timer) clearTimeout(job.timer)
    killJobTree(job)
    return { content: `Stopped job ${job.id}. Its partial output remains readable with job_output.` }
  },
  summarize: (args) => `stop job ${args.job_id}`
})

export const shellTools = [runCommandTool, jobOutputTool, jobStopTool]
