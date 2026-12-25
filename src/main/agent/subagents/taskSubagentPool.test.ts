import { describe, expect, it } from 'vitest'
import { SUBAGENT_PROFILES, profileEngineRefusal, runParallelSubagents } from './taskSubagentPool'
import { SelfImprovingEngine } from '../learning/selfImprovingEngine'
import { microCompactMessages } from '../memory/microCompactor'
import { resolveEngine } from '@shared/engines'

describe('taskSubagentPool', () => {
  it('executes tasks in parallel with bounded concurrency and preserves order', async () => {
    const tasks = [
      { id: 't1', profile: 'explore' as const, prompt: 'scan src' },
      { id: 't2', profile: 'coder' as const, prompt: 'edit file' },
      { id: 't3', profile: 'reviewer' as const, prompt: 'review diff' }
    ]
    const results = await runParallelSubagents(
      tasks,
      async (task, profile) => `${profile.id}:${task.prompt}`,
      { maxConcurrency: 2 }
    )
    expect(results).toHaveLength(3)
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.map((r) => r.output)).toEqual([
      'explore:scan src',
      'coder:edit file',
      'reviewer:review diff'
    ])
  })
})

describe('taskSubagentPool engine bounds', () => {
  it('refuses a writing or command-running profile on the Personal engine', async () => {
    const coder = await runParallelSubagents(
      [{ id: 't1', profile: 'coder', prompt: 'edit' }],
      async (task, profile) => profile.id,
      { engineId: 'personal' }
    )
    expect(coder[0].ok).toBe(false)
    expect(coder[0].error).toContain('work engine')

    const reviewer = await runParallelSubagents(
      [{ id: 't2', profile: 'reviewer', prompt: 'review' }],
      async (task, profile) => profile.id,
      { engineId: 'personal' }
    )
    expect(reviewer[0].ok).toBe(false)
    expect(reviewer[0].error).toContain('shell capability')

    const explore = await runParallelSubagents(
      [{ id: 't3', profile: 'explore', prompt: 'scan' }],
      async (task, profile) => profile.id,
      { engineId: 'personal' }
    )
    expect(explore[0]).toMatchObject({ ok: true, output: 'explore' })
  })

  it('runs the same writing profile on the Work engine', async () => {
    const results = await runParallelSubagents(
      [{ id: 't1', profile: 'coder', prompt: 'edit' }],
      async (task, profile) => profile.id,
      { engineId: 'work' }
    )
    expect(results[0]).toMatchObject({ ok: true, output: 'coder' })
  })

  it('holds the Personal batch to two concurrent runs and Work to four', async () => {
    const tasks = Array.from({ length: 6 }, (_, index) => ({
      id: `t${index}`,
      profile: 'explore' as const,
      prompt: 'scan'
    }))
    const peak = async (engineId: 'personal' | 'work'): Promise<number> => {
      let active = 0
      let highest = 0
      await runParallelSubagents(
        tasks,
        async () => {
          active += 1
          highest = Math.max(highest, active)
          await new Promise((resolve) => setTimeout(resolve, 10))
          active -= 1
          return 'ok'
        },
        { engineId }
      )
      return highest
    }
    expect(await peak('personal')).toBe(2)
    expect(await peak('work')).toBe(4)
  })

  it('states each profile’s engine refusal as data', () => {
    expect(profileEngineRefusal(SUBAGENT_PROFILES.explore, resolveEngine('personal'))).toBeNull()
    expect(profileEngineRefusal(SUBAGENT_PROFILES.coder, resolveEngine('personal'))).not.toBeNull()
    expect(profileEngineRefusal(SUBAGENT_PROFILES.coder, resolveEngine('work'))).toBeNull()
  })
})

describe('SelfImprovingEngine', () => {
  it('extracts lessons from user corrections and repeated retry failures', () => {
    const engine = new SelfImprovingEngine()
    const lesson = engine.recordOutcome({
      runId: 'r1',
      taskKind: 'build',
      succeeded: false,
      toolCalls: 4,
      retries: 2,
      durationMs: 1200,
      userCorrection: 'Always run typecheck before packaging',
      summary: 'Build failed',
      timestamp: new Date().toISOString()
    })
    expect(lesson).not.toBeNull()
    expect(engine.getLessonsForTask('build')).toHaveLength(1)
    expect(engine.getStats().lessonCount).toBe(1)
  })
})

describe('microCompactMessages', () => {
  it('compacts oversized older tool outputs while preserving recent messages', () => {
    const bigTool = 'x'.repeat(3000)
    const result = microCompactMessages(
      [
        { role: 'tool', content: bigTool, toolName: 'read_file' },
        { role: 'user', content: 'next' },
        { role: 'assistant', content: 'ok' }
      ],
      { preserveRecent: 2, maxToolChars: 500 }
    )
    expect(result.compactedCount).toBe(1)
    expect(result.savedChars).toBeGreaterThan(2000)
    expect(result.messages[0].content).toContain('chars compacted from read_file')
  })
})
