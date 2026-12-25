/**
 * OS speech synthesis bridge — the real TTS player for the main process.
 *
 * Talks to the operating system's own speech engine through a child
 * process, so Proceeder can speak without a renderer, an audio library, or
 * a new dependency:
 *  - Windows: PowerShell + `System.Speech.Synthesis.SpeechSynthesizer`
 *  - macOS: `say`
 *  - Linux: `espeak-ng`, then `espeak`
 *
 * The utterance text is piped on stdin (never argv), so it does not show up
 * in a process list. Every failure is typed and honest:
 *  - no player installed  => `proceeder/voice-unavailable`
 *  - player exits non-zero => `proceeder/voice-failed`
 *  - cancelled / aborted   => an `AbortError`-shaped error
 * There is no silent success: `speak()` resolves only after the player
 * reports a clean exit.
 *
 * Importing this module touches no process: commands spawn only inside
 * `speak()`.
 */
import { spawn } from 'node:child_process'
import { ProceedError } from '@shared/proceeder/core'

/** Structural copy of the speech sink accepted by the TTS providers. */
export interface SpeechSynthesisLike {
  speak(text: string): void | Promise<void>
  cancel?(): void | Promise<void>
}

/** One OS player invocation for a platform. */
export interface OsSpeechCommand {
  command: string
  args: string[]
  /** When true the utterance text is written to stdin; else appended to args. */
  stdin: boolean
  label: string
}

/** The subset of a spawned child this bridge uses. */
export interface SpeechChildProcess {
  stdin: { write(chunk: string): unknown; end(): unknown } | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown
  kill(): boolean
}

export type SpeechSpawn = (
  command: string,
  args: string[],
  options: { stdio: 'pipe'; windowsHide: boolean }
) => SpeechChildProcess

export interface OsSpeechOptions {
  platform?: NodeJS.Platform | string
  spawnFn?: SpeechSpawn
  /** Kill a stuck player after this many ms (0 disables). Default 120000. */
  timeoutMs?: number
}

export interface OsSpeechSynthesis extends SpeechSynthesisLike {
  speak(text: string): Promise<void>
  cancel(): void
}

export const DEFAULT_OS_SPEECH_TIMEOUT_MS = 120_000

/**
 * PowerShell script: static argv, utterance on stdin. `Speak` blocks until
 * the engine finishes, so the child's exit means the speech is done.
 */
const WINDOWS_SPEAK_SCRIPT = [
  'Add-Type -AssemblyName System.Speech',
  '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$text = [Console]::In.ReadToEnd()',
  'if ($text.Trim()) { $synth.Speak($text) }'
].join('; ')

/** Ordered player candidates for a platform (first installed one wins). */
export function osSpeechCommandsFor(platform: NodeJS.Platform | string): OsSpeechCommand[] {
  switch (platform) {
    case 'win32':
      return [
        {
          command: 'powershell.exe',
          args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SPEAK_SCRIPT],
          stdin: true,
          label: 'Windows System.Speech'
        }
      ]
    case 'darwin':
      // `say` reads the message from stdin when no message argument is given.
      return [{ command: 'say', args: [], stdin: true, label: 'macOS say' }]
    default:
      return [
        { command: 'espeak-ng', args: [], stdin: true, label: 'espeak-ng' },
        { command: 'espeak', args: [], stdin: true, label: 'espeak' }
      ]
  }
}

function speechAbortError(): Error {
  const error = new Error('OS speech was cancelled')
  error.name = 'AbortError'
  return error
}

function missingExecutableError(command: string): Error {
  const error = new Error(`OS speech player "${command}" is not installed.`) as Error & { code?: string }
  error.code = 'ENOENT'
  return error
}

function isMissingExecutable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createOsSpeechSynthesis(options: OsSpeechOptions = {}): OsSpeechSynthesis {
  const platform = options.platform ?? process.platform
  const spawnFn = options.spawnFn ?? (spawn as unknown as SpeechSpawn)
  const timeoutMs = options.timeoutMs ?? DEFAULT_OS_SPEECH_TIMEOUT_MS
  let activeCancel: (() => void) | null = null

  const runOnce = (candidate: OsSpeechCommand, text: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let child: SpeechChildProcess
      try {
        child = spawnFn(candidate.command, candidate.args, { stdio: 'pipe', windowsHide: true })
      } catch (error) {
        reject(
          isMissingExecutable(error)
            ? missingExecutableError(candidate.command)
            : new ProceedError(
                'proceeder/voice-failed',
                `${candidate.label} could not start: ${detail(error).slice(0, 300)}`
              )
        )
        return
      }

      let settled = false
      let cancelled = false
      let timedOut = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        if (activeCancel === cancelActive) activeCancel = null
      }
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        action()
      }
      const cancelActive = (): void => {
        if (settled) return
        cancelled = true
        try {
          child.kill()
        } catch {
          /* The close event still settles the promise. */
        }
      }
      activeCancel = cancelActive

      child.on('error', (error) => {
        finish(() =>
          reject(
            isMissingExecutable(error)
              ? missingExecutableError(candidate.command)
              : new ProceedError(
                  'proceeder/voice-failed',
                  `${candidate.label} failed: ${detail(error).slice(0, 300)}`
                )
          )
        )
      })

      child.on('close', (code) => {
        finish(() => {
          if (timedOut) {
            reject(
              new ProceedError(
                'proceeder/voice-failed',
                `${candidate.label} did not finish within ${timeoutMs}ms and was stopped.`
              )
            )
          } else if (cancelled) {
            reject(speechAbortError())
          } else if (code === 0) {
            resolve()
          } else {
            reject(
              new ProceedError(
                'proceeder/voice-failed',
                `${candidate.label} exited with code ${String(code)} before speaking finished.`
              )
            )
          }
        })
      })

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (settled) return
          timedOut = true
          try {
            child.kill()
          } catch {
            /* close still settles it */
          }
        }, timeoutMs)
        ;(timer as unknown as { unref?: () => void }).unref?.()
      }

      try {
        if (candidate.stdin) {
          if (!child.stdin) {
            finish(() =>
              reject(
                new ProceedError(
                  'proceeder/voice-failed',
                  `${candidate.label} has no stdin to receive the utterance.`
                )
              )
            )
            return
          }
          child.stdin.write(text)
          child.stdin.end()
        }
      } catch (error) {
        finish(() =>
          reject(
            new ProceedError(
              'proceeder/voice-failed',
              `Could not hand the utterance to ${candidate.label}: ${detail(error).slice(0, 300)}`
            )
          )
        )
      }
    })

  return {
    async speak(text: string): Promise<void> {
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (!trimmed) return
      // One utterance at a time: a new speak supersedes the last (barge-in).
      activeCancel?.()
      const candidates = osSpeechCommandsFor(platform)
      const missing: string[] = []
      for (const candidate of candidates) {
        try {
          await runOnce(candidate, trimmed)
          return
        } catch (error) {
          if (isMissingExecutable(error)) {
            missing.push(candidate.command)
            continue
          }
          throw error
        }
      }
      throw new ProceedError(
        'proceeder/voice-unavailable',
        `No OS speech player is available on ${platform} (tried ${missing.join(', ') || candidates
          .map((candidate) => candidate.command)
          .join(', ')}). Install one or inject an audio sink.`
      )
    },
    cancel(): void {
      activeCancel?.()
    }
  }
}
