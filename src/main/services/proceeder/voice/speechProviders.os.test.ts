import { describe, expect, it, vi } from 'vitest'
import { createTextToSpeech, type SpeechSynthesisLike } from './speechProviders'
import type { SpeechSpawn } from './osSpeech'

describe('os TTS vendor', () => {
  it('speaks through the injected synthesis sink', async () => {
    const spoken: string[] = []
    const synth: SpeechSynthesisLike = {
      speak: (text) => {
        spoken.push(text)
      }
    }
    const tts = createTextToSpeech('os:default', { speechSynthesis: synth })
    await tts.speak('spoken words')
    expect(tts.id).toBe('os:default')
    expect(spoken).toEqual(['spoken words'])
  })

  it('accepts the system/native aliases', async () => {
    const spoken: string[] = []
    const synth: SpeechSynthesisLike = { speak: (text) => void spoken.push(text) }
    await createTextToSpeech('system:default', { speechSynthesis: synth }).speak('one')
    await createTextToSpeech('native', { speechSynthesis: synth }).speak('two')
    expect(spoken).toEqual(['one', 'two'])
  })

  it('honours an already-aborted signal without speaking', async () => {
    const speak = vi.fn()
    const controller = new AbortController()
    controller.abort()
    const tts = createTextToSpeech('os:default', { speechSynthesis: { speak } })
    await expect(tts.speak('hello', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(speak).not.toHaveBeenCalled()
  })

  it('cancels the player when the signal aborts mid-utterance', async () => {
    let release!: () => void
    const cancel = vi.fn()
    const synth: SpeechSynthesisLike = {
      speak: () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
      cancel
    }
    const controller = new AbortController()
    const tts = createTextToSpeech('os:default', { speechSynthesis: synth })
    const pending = tts.speak('hello', { signal: controller.signal })
    controller.abort()
    expect(cancel).toHaveBeenCalledTimes(1)
    release()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('fails honestly when no OS speech player exists', async () => {
    const spawnFn: SpeechSpawn = () => {
      throw Object.assign(new Error('spawn espeak-ng ENOENT'), { code: 'ENOENT' })
    }
    const tts = createTextToSpeech('os:default', {
      osSpeech: { platform: 'linux', spawnFn, timeoutMs: 0 }
    })
    await expect(tts.speak('hello')).rejects.toMatchObject({ code: 'proceeder/voice-unavailable' })
  })

  it('lists os among the supported TTS vendors in unknown-vendor errors', () => {
    expect(() => createTextToSpeech('bogus:model')).toThrowError(/os/)
  })
})
