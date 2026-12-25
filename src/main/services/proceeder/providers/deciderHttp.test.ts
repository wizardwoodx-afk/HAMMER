import { describe, expect, it, vi } from 'vitest'
import { ProceedError, type ScreenFrame, type SecretResolver } from '@shared/proceeder/core'
import { createDecider } from './deciderHttp'
import { CLI_EXECUTABLE } from './cliPlanner'

const KEY = 'sk-decider-secret'

function resolverFor(map: Record<string, string>): SecretResolver {
  return {
    async resolve(name: string) {
      return map[name] ?? null
    }
  }
}

const frame: ScreenFrame = {
  id: 'frame-1',
  width: 320,
  height: 240,
  png: new Uint8Array([1, 2, 3]),
  hash: 'h',
  takenAt: 0
}

function jsonResponse(payload: unknown, status = 200): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  }
}

describe('decider', () => {
  it('openai: YES answer parses true and prompt demands exactly YES/NO', async () => {
    const calls: any[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
      return jsonResponse({
        output: [{ content: [{ type: 'output_text', text: 'YES' }] }]
      })
    }) as unknown as typeof fetch
    const decider = createDecider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    await expect(decider.judge('Did the click succeed?', frame)).resolves.toBe(true)
    expect(calls[0].url).toBe('https://api.openai.com/v1/responses')
    expect(calls[0].init.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(calls[0].body.stream).toBe(false)
    const content = calls[0].body.input[0].content
    expect(content[0].text).toContain('exactly YES or exactly NO')
    expect(content[0].text).toContain('Did the click succeed?')
    expect(content[1].type).toBe('input_image')
  })

  it('anthropic: NO answer parses false', async () => {
    const fetchFn = (async () =>
      jsonResponse({ content: [{ type: 'text', text: 'NO' }] })) as unknown as typeof fetch
    const decider = createDecider('anthropic:claude-test', {
      secrets: resolverFor({ ANTHROPIC_API_KEY: KEY }),
      fetchFn
    })
    await expect(decider.judge('Is the dialog still open?')).resolves.toBe(false)
  })

  it('openrouter/local chat shapes parse message content', async () => {
    const seen: string[] = []
    const fetchFn = (async (url: unknown) => {
      seen.push(String(url))
      return jsonResponse({ choices: [{ message: { content: 'YES' } }] })
    }) as unknown as typeof fetch
    const openrouter = createDecider('openrouter:vendor/model', {
      secrets: resolverFor({ OPENROUTER_API_KEY: KEY }),
      fetchFn
    })
    await expect(openrouter.judge('Done?')).resolves.toBe(true)
    const local = createDecider('local:llama-test', { secrets: resolverFor({}), fetchFn })
    await expect(local.judge('Done?')).resolves.toBe(true)
    expect(seen[0]).toContain('openrouter.ai')
    expect(seen[1]).toContain('127.0.0.1:11434')
  })

  it('garbage answers throw (fail-closed) instead of guessing', async () => {
    const fetchFn = (async () =>
      jsonResponse({ choices: [{ message: { content: 'maybe yes, probably' } }] })) as unknown as typeof fetch
    const decider = createDecider('local:llama-test', { fetchFn })
    const error = await decider.judge('Done?').then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('provider')
    expect((error as Error).message).toContain('non-YES/NO')
  })

  it('missing key throws typed error without contacting the vendor', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch
    const decider = createDecider('openai:gpt-test', { secrets: resolverFor({}), fetchFn })
    await expect(decider.judge('Done?')).rejects.toMatchObject({ code: 'provider' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('HTTP failure throws typed error with status and no key leak', async () => {
    const fetchFn = (async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => `provider exploded using ${KEY}`
    })) as unknown as typeof fetch
    const decider = createDecider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const error = await decider.judge('Done?').then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as Error).message).toContain('500')
    expect((error as Error).message).not.toContain(KEY)
  })

  it('legacy CLI ref judges through the injected spawn runner', async () => {
    const spawnFn = vi.fn(async () => 'YES\n')
    const decider = createDecider('codex-cli:gpt-5-codex', { spawnFn })
    await expect(decider.judge('Done?')).resolves.toBe(true)
    const [command, args] = spawnFn.mock.calls[0] as unknown as [string, string[]]
    expect(command).toBe(CLI_EXECUTABLE)
    expect(args.slice(0, 2)).toEqual(['exec', '--ephemeral'])
    expect(args).toContain('gpt-5-codex')
  })

  it('a CLI decider never spawns for an already-aborted signal', async () => {
    const spawnFn = vi.fn(async () => 'YES\n')
    const decider = createDecider('cli:gpt-5-codex', { spawnFn })
    const controller = new AbortController()
    controller.abort()
    await expect(decider.judge('Done?', undefined, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(spawnFn).not.toHaveBeenCalled()
  })

  it('a CLI decider aborts an in-flight spawn when the caller signal aborts', async () => {
    const spawnFn = async (
      _command: string,
      _args: string[],
      options: { signal?: AbortSignal }
    ): Promise<string> => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (options.signal?.aborted) {
        const err = new Error('aborted')
        err.name = 'AbortError'
        throw err
      }
      return 'YES\n'
    }
    const decider = createDecider('cli:gpt-5-codex', { spawnFn })
    const controller = new AbortController()
    const pending = decider.judge('Done?', undefined, controller.signal)
    setTimeout(() => controller.abort(), 5)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('unknown decider vendor throws provider-unknown', () => {
    expect(() => createDecider('bogus:model')).toThrowError(
      expect.objectContaining({ code: 'provider-unknown' })
    )
    for (const ref of ['constructor:model', 'toString:model', '__proto__:model']) {
      expect(() => createDecider(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
    }
  })

  it('timeout rejects a hanging request', async () => {
    const fetchFn = (async (_url: unknown, init?: any) =>
      new Promise((_resolve, reject) => {
        init?.signal.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
      })) as unknown as typeof fetch
    const decider = createDecider('local:llama-test', { fetchFn, timeoutMs: 20 })
    await expect(decider.judge('Done?')).rejects.toMatchObject({ name: 'AbortError' })
  })
})
