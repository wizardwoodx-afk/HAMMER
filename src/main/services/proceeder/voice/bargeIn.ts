/**
 * SpeechAbortRegistry: barge-in bookkeeping for TTS playback.
 *
 * Pure logic, no Electron/DOM/audio: it tracks the single in-flight
 * utterance's AbortController so a new utterance (or an explicit
 * `interrupt()` when the user starts talking again) can abort whatever
 * is currently being spoken.
 *
 * Intended service wiring:
 *
 *   const handle = registry.begin(text, opts?.signal)
 *   try {
 *     await tts.speak(text, { signal: handle.signal })
 *   } finally {
 *     handle.stop()
 *   }
 *   // user starts talking: registry.interrupt()
 */

export interface SpeechHandle {
  /** Signal to pass to the TTS port; aborted by interrupt()/stop()/supersede. */
  readonly signal: AbortSignal
  /** The utterance text passed to `begin`. */
  readonly text: string
  /**
   * End this utterance: aborts its signal and unregisters it if it is
   * still the current one. Idempotent — calling it again (including
   * after the utterance was superseded by a newer `begin`) is a no-op
   * for the registry and never disturbs a newer utterance.
   */
  stop(): void
}

interface RegistryEntry {
  controller: AbortController
  text: string
  cleanupExternal: (() => void) | null
}

function externalSignalOf(
  input: AbortSignal | { signal?: AbortSignal } | undefined
): AbortSignal | undefined {
  if (!input) return undefined
  if (typeof (input as AbortSignal).addEventListener === 'function') {
    return input as AbortSignal
  }
  return (input as { signal?: AbortSignal }).signal
}

export class SpeechAbortRegistry {
  private current: RegistryEntry | null = null

  /**
   * Start tracking a new utterance. Any utterance already playing is
   * aborted first (beginning to speak again is itself a barge-in).
   * An optional external signal is linked: aborting it aborts the
   * returned handle's signal too.
   */
  begin(text: string, signal?: AbortSignal | { signal?: AbortSignal }): SpeechHandle {
    const external = externalSignalOf(signal)

    // Supersede whatever was playing.
    if (this.current) this.finish(this.current, { abort: true })

    const controller = new AbortController()
    const entry: RegistryEntry = {
      controller,
      text,
      cleanupExternal: null
    }
    this.current = entry

    if (external) {
      if (external.aborted) {
        try {
          controller.abort()
        } catch {
          /* ignore */
        }
      } else {
        const onExternalAbort = (): void => {
          try {
            controller.abort()
          } catch {
            /* ignore */
          }
        }
        external.addEventListener('abort', onExternalAbort, { once: true })
        entry.cleanupExternal = () => {
          try {
            external.removeEventListener('abort', onExternalAbort)
          } catch {
            /* ignore */
          }
        }
      }
    }

    const handle: SpeechHandle = {
      signal: controller.signal,
      text,
      stop: (): void => {
        this.finish(entry, { abort: true })
      }
    }
    return handle
  }

  /**
   * Abort the utterance currently playing, if any.
   * Returns whether something was actually playing (not merely begun
   * and already aborted/stopped).
   */
  interrupt(): boolean {
    const entry = this.current
    if (!entry) return false
    const wasSpeaking = !entry.controller.signal.aborted
    this.finish(entry, { abort: true })
    return wasSpeaking
  }

  /** Alias for {@link interrupt} — reads naturally in service `stop()` paths. */
  stop(): boolean {
    return this.interrupt()
  }

  /** Alias for {@link interrupt}. */
  cancel(): boolean {
    return this.interrupt()
  }

  isSpeaking(): boolean {
    return this.current !== null && !this.current.controller.signal.aborted
  }

  /** Text of the utterance currently tracked, or null when idle. */
  get currentText(): string | null {
    return this.current ? this.current.text : null
  }

  private finish(entry: RegistryEntry, opts: { abort: boolean }): void {
    if (this.current === entry) this.current = null
    if (entry.cleanupExternal) {
      const cleanup = entry.cleanupExternal
      entry.cleanupExternal = null
      try {
        cleanup()
      } catch {
        /* ignore */
      }
    }
    if (opts.abort && !entry.controller.signal.aborted) {
      try {
        entry.controller.abort()
      } catch {
        /* ignore */
      }
    }
  }
}
