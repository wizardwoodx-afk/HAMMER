import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  createOsSpeechSynthesis,
  osSpeechCommandsFor,
  type SpeechChildProcess,
  type SpeechSpawn
} from './osSpeech'

interface FakeChild {
  child: SpeechChildProcess
  written: string[]
  ended: boolean
  killed: boolean
  emitter: EventEmitter
}

function fakeChild(): FakeChild {
  const emitter = new EventEmitter()
  const written: string[] = []
  const state = { ended: false, killed: false }
  const child: SpeechChildProcess = {
    stdin: {
      write: (chunk: string) => {
        written.push(chunk)
        return true
      },
      end: () => {
        state.ended = true
      }
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener)
      return child
    },
    kill: () => {
      state.killed = true
      emitter.emit('close', null, 'SIGTERM')
      return true
    }
  }
  return {
    child,
    written,
    get ended() {
      return state.ended
    },
    get killed() {
      return state.killed
    },
    emitter
  }
}

/** Spawn fake children in order; records each invocation. */
function queuedSpawn(children: FakeChild[]) {
  const calls: Array<{ command: string; args: string[] }> = []
  const spawnFn: SpeechSpawn = (command, args) => {
    calls.push({ command, args })
    const next = children.shift()
    if (!next) throw new Error('no more fake children')
    return next.child
  }
  return { spawnFn, calls }
}

describe('osSpeechCommandsFor', () => {
  it('uses a stdin-piped PowerShell System.Speech script on Windows', () => {
    const [candidate] = osSpeechCommandsFor('win32')
    expect(candidate?.command).toBe('powershell.exe')
    expect(candidate?.stdin).toBe(true)
    expect(candidate?.args).toContain('-NonInteractive')
    expect(candidate?.args.join(' ')).toContain('System.Speech')
    // The utterance is never part of argv.
    expect(candidate?.args.join(' ')).not.toContain('hello')
  })

  it('uses say on macOS and an espeak chain on Linux', () => {
    expect(osSpeechCommandsFor('darwin').map((c) => c.command)).toEqual(['say'])
    expect(osSpeechCommandsFor('linux').map((c) => c.command)).toEqual(['espeak-ng', 'espeak'])
    for (const candidate of [...osSpeechCommandsFor('darwin'), ...osSpeechCommandsFor('linux')]) {
      expect(candidate.stdin).toBe(true)
    }
  })
})

describe('createOsSpeechSynthesis', () => {
  it('pipes the utterance on stdin and resolves on a clean exit', async () => {
    const fake = fakeChild()
    const { spawnFn, calls } = queuedSpawn([fake])
    const synth = createOsSpeechSynthesis({ platform: 'win32', spawnFn, timeoutMs: 0 })
    const spoken = synth.speak('  hello there  ')
    fake.emitter.emit('close', 0, null)
    await expect(spoken).resolves.toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.command).toBe('powershell.exe')
    expect(fake.written).toEqual(['hello there'])
    expect(fake.ended).toBe(true)
  })

  it('falls through missing players and reports a typed error when none exist', async () => {
    const working = fakeChild()
    const commands: string[] = []
    const spawnFn: SpeechSpawn = (command) => {
      commands.push(command)
      if (commands.length === 1) {
        const missing = fakeChild()
        queueMicrotask(() =>
          missing.emitter.emit('error', Object.assign(new Error('spawn espeak-ng ENOENT'), { code: 'ENOENT' }))
        )
        return missing.child
      }
      return working.child
    }
    const synth = createOsSpeechSynthesis({ platform: 'linux', spawnFn, timeoutMs: 0 })
    const spoken = synth.speak('hello')
    // Let the ENOENT rejection advance the candidate loop to the second player.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(commands).toEqual(['espeak-ng', 'espeak'])
    working.emitter.emit('close', 0, null)
    await expect(spoken).resolves.toBeUndefined()

    const noneCommands: string[] = []
    const noPlayer = createOsSpeechSynthesis({
      platform: 'linux',
      timeoutMs: 0,
      spawnFn: (command) => {
        noneCommands.push(command)
        const fake = fakeChild()
        queueMicrotask(() =>
          fake.emitter.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
        )
        return fake.child
      }
    })
    await expect(noPlayer.speak('hello')).rejects.toMatchObject({
      code: 'proceeder/voice-unavailable'
    })
    expect(noneCommands).toEqual(['espeak-ng', 'espeak'])
  })

  it('rejects with a typed error on a non-zero exit', async () => {
    const fake = fakeChild()
    const synth = createOsSpeechSynthesis({ platform: 'darwin', spawnFn: queuedSpawn([fake]).spawnFn, timeoutMs: 0 })
    const spoken = synth.speak('hello')
    fake.emitter.emit('close', 2, null)
    await expect(spoken).rejects.toMatchObject({ code: 'proceeder/voice-failed' })
  })

  it('cancel() kills the player and rejects with an AbortError shape', async () => {
    const fake = fakeChild()
    const synth = createOsSpeechSynthesis({ platform: 'darwin', spawnFn: queuedSpawn([fake]).spawnFn, timeoutMs: 0 })
    const spoken = synth.speak('hello')
    synth.cancel()
    expect(fake.killed).toBe(true)
    await expect(spoken).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('a new utterance supersedes the previous one (barge-in)', async () => {
    const first = fakeChild()
    const second = fakeChild()
    const synth = createOsSpeechSynthesis({ platform: 'darwin', spawnFn: queuedSpawn([first, second]).spawnFn, timeoutMs: 0 })
    const spoken = synth.speak('first words')
    const next = synth.speak('second words')
    expect(first.killed).toBe(true)
    await expect(spoken).rejects.toMatchObject({ name: 'AbortError' })
    second.emitter.emit('close', 0, null)
    await expect(next).resolves.toBeUndefined()
  })

  it('kills a stuck player after the timeout', async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeChild()
      const synth = createOsSpeechSynthesis({ platform: 'darwin', spawnFn: queuedSpawn([fake]).spawnFn, timeoutMs: 500 })
      const spoken = synth.speak('hello')
      vi.advanceTimersByTime(500)
      expect(fake.killed).toBe(true)
      await expect(spoken).rejects.toMatchObject({ code: 'proceeder/voice-failed' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('empty text never spawns a player', async () => {
    const { spawnFn, calls } = queuedSpawn([])
    const synth = createOsSpeechSynthesis({ platform: 'win32', spawnFn, timeoutMs: 0 })
    await expect(synth.speak('   ')).resolves.toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})
