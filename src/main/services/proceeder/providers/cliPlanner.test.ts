import { describe, expect, it, vi } from 'vitest'
import type { PlannerRequest } from '@shared/proceeder/core'
import { CLI_EXECUTABLE, createCliPlanner } from './cliPlanner'
import { createPlannerProvider } from './httpPlanner'
import { CommandParser } from '../engine/commandParser'

function makeReq(overrides: Partial<PlannerRequest> = {}): PlannerRequest {
  return {
    task: 'open the mail app',
    mode: 'drive',
    signal: new AbortController().signal,
    ...overrides
  }
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

describe('cli planner', () => {
  it('spawns the external CLI read-only ephemeral with argv (no shell) and yields lines', async () => {
    const spawnFn = vi.fn(async (_command: string, _args: string[], _opts: { signal?: AbortSignal }) => {
      return { stdout: 'SCREENSHOT\nCLICK 10 20 left 1\n\nDONE "via cli"\n', stderr: '' }
    })
    const provider = createCliPlanner('codex-cli:gpt-5-codex', { spawnFn })
    const lines = await collect(provider.plan(makeReq()))
    expect(lines).toEqual(['SCREENSHOT\n', 'CLICK 10 20 left 1\n', 'DONE "via cli"\n'])
    // Newline-terminated chunks parse incrementally through the real engine parser.
    const parser = new CommandParser()
    const commands: unknown[] = []
    for (const line of lines) {
      for (const parsed of parser.push(line)) commands.push(parsed.command)
    }
    expect(parser.flush()).toEqual([])
    expect(commands).toEqual([
      { kind: 'screenshot' },
      { kind: 'click', x: 10, y: 20, button: 'left', count: 1 },
      { kind: 'done', summary: 'via cli' }
    ])
    expect(spawnFn).toHaveBeenCalledTimes(1)
    const [command, args] = spawnFn.mock.calls[0]! as unknown as [string, string[]]
    expect(command).toBe(CLI_EXECUTABLE)
    expect(args.slice(0, 6)).toEqual(['exec', '--ephemeral', '--sandbox', 'read-only', '-m', 'gpt-5-codex'])
    expect(args[6]).toContain('CLICK x y')
    expect(args[6]).toContain('open the mail app')
    expect(args).toHaveLength(7)
  })

  it('canonicalizes the legacy ref spellings to the neutral cli id', () => {
    for (const ref of ['cli:gpt-5-codex', 'codex-cli:gpt-5-codex', 'codex:gpt-5-codex', 'chatgpt:gpt-5-codex']) {
      expect(createCliPlanner(ref).id).toBe('cli:gpt-5-codex')
    }
  })

  it('never resolves a CLI alias through the Object prototype chain', () => {
    for (const ref of ['constructor:model', 'toString:model', '__proto__:model']) {
      expect(() => createCliPlanner(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
    }
  })

  it('is reachable through createPlannerProvider with a legacy alias', async () => {
    const spawnFn = vi.fn(async () => 'DONE "alias"\n')
    const provider = createPlannerProvider('chatgpt:some-model', { spawnFn })
    expect(provider.id).toBe('cli:some-model')
    await expect(collect(provider.plan(makeReq()))).resolves.toEqual(['DONE "alias"\n'])
    const args = (spawnFn.mock.calls[0] as unknown as [string, string[]])[1]
    expect(args).toContain('some-model')
  })

  it('pre-aborted signal rejects with AbortError and does not spawn', async () => {
    const spawnFn = vi.fn(async () => 'DONE "never"\n')
    const controller = new AbortController()
    controller.abort()
    const provider = createCliPlanner('codex-cli:gpt-5-codex', { spawnFn })
    await expect(collect(provider.plan(makeReq({ signal: controller.signal })))).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(spawnFn).not.toHaveBeenCalled()
  })

  it('non-zero exit from the runner becomes a typed provider error', async () => {
    const spawnFn = vi.fn(async () => ({ stdout: '', stderr: 'boom detail', exitCode: 3 }))
    const provider = createCliPlanner('codex-cli:gpt-5-codex', { spawnFn })
    const error = await collect(provider.plan(makeReq())).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('CLI planner failed')
    expect((error as Error).message).toContain('exit 3')
  })
})
