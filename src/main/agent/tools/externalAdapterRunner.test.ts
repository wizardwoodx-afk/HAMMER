import { describe, expect, it, vi } from 'vitest'
import {
  buildExternalAdapterExecutor,
  tokenizeCommandTemplate,
  type AdapterExecFile
} from './externalAdapterRunner'
import type { ExternalAdapterDescriptor } from '../../services/externalAdapters'

function descriptor(overrides: Partial<ExternalAdapterDescriptor> = {}): ExternalAdapterDescriptor {
  return {
    id: 'agent-x',
    label: 'Agent X',
    kind: 'cli',
    commandTemplate: 'agentx run --prompt "{prompt}" --model {model}',
    capabilities: ['run'],
    envBindings: [],
    usableBy: [],
    enabled: true,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    ...overrides
  }
}

describe('tokenizeCommandTemplate', () => {
  it('honors quotes and keeps metacharacters as plain argument text', () => {
    expect(tokenizeCommandTemplate('agentx run --prompt "hello world" && rm -rf /')).toEqual([
      'agentx',
      'run',
      '--prompt',
      'hello world',
      '&&',
      'rm',
      '-rf',
      '/'
    ])
    expect(tokenizeCommandTemplate("a 'b c' d")).toEqual(['a', 'b c', 'd'])
  })

  it('refuses an unterminated quote', () => {
    expect(() => tokenizeCommandTemplate('agentx "oops')).toThrow(/Unterminated/)
  })
})

describe('buildExternalAdapterExecutor (cli)', () => {
  it('substitutes per token, passes only declared env names, and returns output', async () => {
    const calls: Array<{ file: string; args: string[]; env: Record<string, string> }> = []
    const execFileFn: AdapterExecFile = async (file, args, opts) => {
      calls.push({ file, args, env: opts.env })
      return { exitCode: 0, stdout: 'done: hello world', stderr: '' }
    }
    const executor = buildExternalAdapterExecutor({
      execFileFn,
      env: { DECLARED: 'yes', UNDECLARED_SECRET: 'no' }
    })
    const result = await executor({
      descriptor: descriptor({ envBindings: ['DECLARED'] }),
      prompt: 'hello world',
      model: 'm1',
      principalId: 'owner'
    })
    expect(typeof result === 'object' && result.content).toContain('done: hello world')
    expect(calls).toHaveLength(1)
    expect(calls[0].file).toBe('agentx')
    expect(calls[0].args).toEqual(['run', '--prompt', 'hello world', '--model', 'm1'])
    expect(calls[0].env).toEqual({ DECLARED: 'yes' })
  })

  it('reports nonzero exits as errors with the output attached', async () => {
    const execFileFn: AdapterExecFile = async () => ({ exitCode: 3, stdout: '', stderr: 'boom' })
    const executor = buildExternalAdapterExecutor({ execFileFn })
    const result = await executor({ descriptor: descriptor(), prompt: 'x' })
    expect(typeof result === 'object' && result.isError).toBe(true)
    expect(typeof result === 'object' && result.content).toContain('boom')
  })

  it('refuses a principal the descriptor does not allow, without spawning', async () => {
    const execFileFn = vi.fn<AdapterExecFile>(async () => ({ exitCode: 0, stdout: '', stderr: '' }))
    const executor = buildExternalAdapterExecutor({ execFileFn })
    const result = await executor({
      descriptor: descriptor({ usableBy: ['someone-else'] }),
      prompt: 'x',
      principalId: 'owner'
    })
    expect(typeof result === 'object' && result.isError).toBe(true)
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('refuses MCP adapters honestly instead of pretending to run them', async () => {
    const executor = buildExternalAdapterExecutor({})
    const result = await executor({
      descriptor: descriptor({ kind: 'mcp', commandTemplate: undefined, urlTemplate: 'https://mcp.example.com' }),
      prompt: 'x'
    })
    expect(typeof result === 'object' && result.isError).toBe(true)
    expect(typeof result === 'object' && result.content).toContain('MCP tool surface')
  })
})

describe('buildExternalAdapterExecutor (http)', () => {
  it('posts JSON to the substituted endpoint and returns the body', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
      return new Response('adapter answer', { status: 200 })
    }) as typeof fetch
    const executor = buildExternalAdapterExecutor({ fetchFn })
    const result = await executor({
      descriptor: descriptor({
        kind: 'http',
        commandTemplate: undefined,
        urlTemplate: 'http://127.0.0.1:4310/run?q={prompt}'
      }),
      prompt: 'hi there'
    })
    expect(typeof result === 'object' && result.content).toBe('adapter answer')
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toContain('127.0.0.1:4310/run?q=hi%20there')
    expect(seen[0].body).toEqual({ prompt: 'hi there' })
  })

  it('surfaces HTTP errors as failures with the body attached', async () => {
    const fetchFn = (async () => new Response('nope', { status: 503 })) as typeof fetch
    const executor = buildExternalAdapterExecutor({ fetchFn })
    const result = await executor({
      descriptor: descriptor({ kind: 'http', commandTemplate: undefined, urlTemplate: 'http://127.0.0.1:4310/run' }),
      prompt: 'x'
    })
    expect(typeof result === 'object' && result.isError).toBe(true)
    expect(typeof result === 'object' && result.content).toContain('HTTP 503')
  })
})
