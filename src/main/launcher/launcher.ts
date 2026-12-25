/**
 * SelfImpulse — the global command launcher.
 *
 * The single front door for instant input from anywhere: typed text,
 * dropped files, pinned screen context and push-to-talk voice. The
 * launcher classifies what came in, routes it to the right surface (a
 * sovereign run, a workspace search, a direct command), and records a
 * full history so the review queue can show what was launched, when,
 * and where it went.
 *
 * Electron owns the actual global hotkey / file-drop registration; this
 * module owns the ingestion, classification, routing and history — all
 * fully testable without a windowing system.
 */
import { SelfImpulseError, isId, newId } from '../sovereign-support/contracts'
import type { LauncherCommand, LauncherInput } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import { nowIso } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** The launcher's built-in command grammar (prefix-matched, typed input). */
export interface CommandRoute {
  /** What the typed text starts with. */
  prefix: string
  /** Where the command routes. */
  target: string
  /** One-line usage shown in the palette. */
  usage: string
}

/** The default command table — extendable, prefix-matched, deterministic. */
export const DEFAULT_COMMAND_ROUTES: readonly CommandRoute[] = [
  { prefix: '/', target: 'workspace.search', usage: '/<query> — search the workspace' },
  { prefix: '?', target: 'memory.search', usage: '?<query> — search the memory layers' },
  { prefix: '>', target: 'terminal.exec', usage: '><command> — run a confined shell command' },
  { prefix: '@', target: 'coworker.mention', usage: '@<name> <message> — route to a coworker' },
  { prefix: '#', target: 'tag.run', usage: '#<skill> — run a signed skill playbook' },
  { prefix: '=', target: 'calc.evaluate', usage: '=<expression> — evaluate an arithmetic expression' }
]

/**
 * Classify typed input: a prefixed command routes by the command table;
 * free text routes to the sovereign run lane; empty input is rejected.
 */
export function classifyText(
  text: string,
  routes: readonly CommandRoute[] = DEFAULT_COMMAND_ROUTES
): { target: string; matchedPrefix: string | null; rest: string } {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'launcher text must be non-empty')
  }
  const trimmed = text.trim()
  for (const route of routes) {
    if (trimmed.startsWith(route.prefix) && trimmed.length > route.prefix.length) {
      return { target: route.target, matchedPrefix: route.prefix, rest: trimmed.slice(route.prefix.length).trim() }
    }
  }
  return { target: 'sovereign.run', matchedPrefix: null, rest: trimmed }
}

/** Validate dropped-file paths for ingestion (absolute, no duplicates). */
export function normalizeDroppedFiles(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'launcher file drops need at least one path')
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of paths) {
    if (typeof p !== 'string' || p.length === 0 || p.length > 1024) {
      throw new SelfImpulseError('INVALID_INPUT', 'dropped file paths must be 1..1024 characters')
    }
    if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) {
      throw new SelfImpulseError('INVALID_INPUT', `dropped file path must be absolute: ${p.slice(0, 64)}`)
    }
    if (!seen.has(p)) {
      seen.add(p)
      out.push(p)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Voice transcription validation
// ---------------------------------------------------------------------------

/** Validate a push-to-talk transcript before it enters the pipeline. */
export function validateTranscript(transcript: string): string {
  if (typeof transcript !== 'string' || transcript.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'voice transcript must be non-empty')
  }
  if (transcript.length > 4096) {
    throw new SelfImpulseError('INVALID_INPUT', 'voice transcript exceeds 4096 characters')
  }
  return transcript.trim()
}

// ---------------------------------------------------------------------------
// The routing seam
// ---------------------------------------------------------------------------

/** Where a launcher submission goes — wired by the app to real surfaces. */
export interface LauncherRouterPort {
  /** Deliver a classified submission; returns the spawned run id when one starts. */
  route(input: { kind: LauncherInput; target: string; payload: string; files: string[]; screenContext: boolean }): Promise<{
    runId: string | null
  }>
}

// ---------------------------------------------------------------------------
// The launcher
// ---------------------------------------------------------------------------

interface HistoryDoc {
  commands: LauncherCommand[]
}

/**
 * The launcher: ingest (text / files / screen / voice), classify, route
 * through the port, and keep the full history (bounded, newest last).
 */
export class CommandLauncher {
  private readonly file: AtomicJsonFile<HistoryDoc>
  private readonly router: LauncherRouterPort
  private readonly routes: readonly CommandRoute[]

  constructor(storeDir: string, router: LauncherRouterPort, routes: readonly CommandRoute[] = DEFAULT_COMMAND_ROUTES) {
    this.file = new AtomicJsonFile<HistoryDoc>(
      `${storeDir}/launcher/history.json`,
      (raw: unknown): HistoryDoc => {
        if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as HistoryDoc).commands)) {
          throw new SelfImpulseError('INVALID_INPUT', 'launcher history state is malformed')
        }
        return raw as HistoryDoc
      },
      (): HistoryDoc => ({ commands: [] })
    )
    this.router = router
    this.routes = routes
  }

  /** Submit typed text. */
  async submitText(text: string, options: { screenContext?: boolean } = {}): Promise<LauncherCommand> {
    const classified = classifyText(text, this.routes)
    const routed = await this.router.route({
      kind: 'text',
      target: classified.target,
      payload: classified.rest,
      files: [],
      screenContext: options.screenContext === true
    })
    return this.record({
      input: 'text',
      text: classified.rest,
      files: [],
      screenContext: options.screenContext === true,
      routedTo: classified.target,
      runId: routed.runId
    })
  }

  /** Submit a voice transcript (validated, then treated as text). */
  async submitVoice(transcript: string): Promise<LauncherCommand> {
    const cleaned = validateTranscript(transcript)
    const classified = classifyText(cleaned, this.routes)
    const routed = await this.router.route({
      kind: 'voice',
      target: classified.target,
      payload: classified.rest,
      files: [],
      screenContext: false
    })
    return this.record({
      input: 'voice',
      text: classified.rest,
      files: [],
      screenContext: false,
      routedTo: classified.target,
      runId: routed.runId
    })
  }

  /** Submit dropped files. */
  async submitFiles(paths: readonly string[]): Promise<LauncherCommand> {
    const files = normalizeDroppedFiles(paths)
    const routed = await this.router.route({
      kind: 'files',
      target: 'workspace.ingest',
      payload: '',
      files,
      screenContext: false
    })
    return this.record({
      input: 'files',
      text: '',
      files,
      screenContext: false,
      routedTo: 'workspace.ingest',
      runId: routed.runId
    })
  }

  /** Submit with pinned screen context (the current selection/window). */
  async submitScreenContext(instruction: string): Promise<LauncherCommand> {
    const classified = classifyText(instruction, this.routes)
    const routed = await this.router.route({
      kind: 'screen',
      target: classified.target === 'sovereign.run' ? 'sovereign.run.screen' : classified.target,
      payload: classified.rest,
      files: [],
      screenContext: true
    })
    return this.record({
      input: 'screen',
      text: classified.rest,
      files: [],
      screenContext: true,
      routedTo: classified.target === 'sovereign.run' ? 'sovereign.run.screen' : classified.target,
      runId: routed.runId
    })
  }

  /** Recent history, newest first. */
  async history(limit = 100): Promise<LauncherCommand[]> {
    const doc = await this.file.read()
    return [...doc.commands].reverse().slice(0, Math.max(1, limit))
  }

  /** Commands that spawned runs, for the activity view. */
  async withRuns(): Promise<LauncherCommand[]> {
    const doc = await this.file.read()
    return doc.commands.filter((c) => c.runId !== null).reverse()
  }

  private async record(input: {
    input: LauncherInput
    text: string
    files: string[]
    screenContext: boolean
    routedTo: string
    runId: string | null
  }): Promise<LauncherCommand> {
    if (input.runId !== null && !isId(input.runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'launcher runId must be an srun_ identifier')
    }
    const command: LauncherCommand = {
      id: newId('lnc'),
      input: input.input,
      text: input.text.slice(0, 4096),
      files: input.files.slice(0, 64),
      screenContext: input.screenContext,
      at: nowIso(),
      routedTo: input.routedTo,
      runId: input.runId
    }
    await this.file.mutate((current: HistoryDoc): HistoryDoc => ({
      commands: [...current.commands, command].slice(-1000)
    }))
    return command
  }
}
