import { describe, expect, it } from 'vitest'
import { SpeechAbortRegistry } from './bargeIn'
import * as voiceIndex from './index'

describe('voice index barge-in', () => {
  it('re-exports SpeechAbortRegistry', () => {
    expect(typeof voiceIndex.SpeechAbortRegistry).toBe('function')
  })
})

describe('SpeechAbortRegistry', () => {
  it('begin tracks a speaking utterance and exposes its signal/text', () => {
    const registry = new SpeechAbortRegistry()
    expect(registry.isSpeaking()).toBe(false)
    expect(registry.currentText).toBeNull()

    const handle = registry.begin('hello there')
    expect(handle.text).toBe('hello there')
    expect(handle.signal.aborted).toBe(false)
    expect(registry.isSpeaking()).toBe(true)
    expect(registry.currentText).toBe('hello there')
  })

  it('interrupt aborts the current utterance and reports it was playing', () => {
    const registry = new SpeechAbortRegistry()
    const handle = registry.begin('spoken words')
    expect(registry.interrupt()).toBe(true)
    expect(handle.signal.aborted).toBe(true)
    expect(registry.isSpeaking()).toBe(false)
    expect(registry.currentText).toBeNull()
    // Idempotent: nothing playing any more.
    expect(registry.interrupt()).toBe(false)
    expect(registry.stop()).toBe(false)
    expect(registry.cancel()).toBe(false)
  })

  it('interrupt with nothing begun returns false', () => {
    const registry = new SpeechAbortRegistry()
    expect(registry.interrupt()).toBe(false)
    expect(registry.isSpeaking()).toBe(false)
  })

  it('handle.stop ends the utterance and is idempotent', () => {
    const registry = new SpeechAbortRegistry()
    const handle = registry.begin('about to finish')
    handle.stop()
    expect(handle.signal.aborted).toBe(true)
    expect(registry.isSpeaking()).toBe(false)
    expect(registry.currentText).toBeNull()
    expect(() => handle.stop()).not.toThrow()
    expect(registry.isSpeaking()).toBe(false)
    expect(registry.interrupt()).toBe(false)
  })

  it('a stale handle stop does not disturb a newer utterance', () => {
    const registry = new SpeechAbortRegistry()
    const first = registry.begin('first')
    const second = registry.begin('second')
    first.stop()
    first.stop()
    expect(second.signal.aborted).toBe(false)
    expect(registry.isSpeaking()).toBe(true)
    expect(registry.currentText).toBe('second')
    second.stop()
    expect(registry.isSpeaking()).toBe(false)
  })

  it('begin supersedes (aborts) the previous utterance', () => {
    const registry = new SpeechAbortRegistry()
    const first = registry.begin('first utterance')
    expect(registry.isSpeaking()).toBe(true)
    const second = registry.begin('second utterance')
    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(false)
    expect(registry.isSpeaking()).toBe(true)
    expect(registry.currentText).toBe('second utterance')
  })

  it('links an external signal: aborting it aborts the handle', () => {
    const registry = new SpeechAbortRegistry()
    const external = new AbortController()
    const handle = registry.begin('linked', external.signal)
    expect(handle.signal.aborted).toBe(false)
    expect(registry.isSpeaking()).toBe(true)
    external.abort()
    expect(handle.signal.aborted).toBe(true)
    expect(registry.isSpeaking()).toBe(false)
    // Already aborted: nothing was playing when interrupted.
    expect(registry.interrupt()).toBe(false)
  })

  it('accepts an opts-object external signal too', () => {
    const registry = new SpeechAbortRegistry()
    const external = new AbortController()
    const handle = registry.begin('linked opts', { signal: external.signal })
    external.abort()
    expect(handle.signal.aborted).toBe(true)
    expect(registry.isSpeaking()).toBe(false)
  })

  it('begin with an already-aborted external signal is not speaking', () => {
    const registry = new SpeechAbortRegistry()
    const external = new AbortController()
    external.abort()
    const handle = registry.begin('doomed', external.signal)
    expect(handle.signal.aborted).toBe(true)
    expect(registry.isSpeaking()).toBe(false)
    expect(() => handle.stop()).not.toThrow()
  })

  it('typical speak loop: finally stop after natural completion clears state', async () => {
    const registry = new SpeechAbortRegistry()
    const fakeTts = {
      async speak(_text: string, opts?: { signal?: AbortSignal }): Promise<void> {
        if (opts?.signal?.aborted) {
          const err = new Error('aborted')
          err.name = 'AbortError'
          throw err
        }
        await Promise.resolve()
      }
    }
    const handle = registry.begin('natural end')
    await fakeTts.speak('natural end', { signal: handle.signal })
    handle.stop()
    expect(registry.isSpeaking()).toBe(false)
    expect(registry.currentText).toBeNull()
  })

  it('typical barge-in loop: interrupt makes the in-flight speak reject', async () => {
    const registry = new SpeechAbortRegistry()
    const fakeTts = {
      speak(_text: string, opts?: { signal?: AbortSignal }): Promise<void> {
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
    }
    const handle = registry.begin('long answer')
    const pending = fakeTts.speak('long answer', { signal: handle.signal })
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(registry.interrupt()).toBe(true)
    await assertion
    handle.stop()
    expect(registry.isSpeaking()).toBe(false)
  })
})
