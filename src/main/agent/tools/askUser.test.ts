/**
 * `ask_user` — the tool that lets the agent put a question to the person.
 *
 * The claims pinned here are the ones that were broken before it existed:
 *   1. the model actually receives an ask tool in its default belt, in both
 *      modes, including the `core` tier that filters by capability group;
 *   2. an answer reaches the tool verbatim, so the turn resumes with the
 *      user's words rather than an empty consent;
 *   3. every way of getting no answer — dismissed, stopped, lapsed — resolves
 *      the call and says the fork is NOT settled, so nothing hangs and silence
 *      is never read as agreement.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ask = vi.fn()

vi.mock('../../approvals', () => ({
  approvals: {
    ask: (...args: unknown[]) => ask(...args)
  }
}))

const { askUserTool } = await import('./askUser')
const { getBuiltinTools } = await import('./index')
const { CAPABILITY_GROUPS } = await import('./toolCatalog')

const ctx = { task: { id: 'task-ask' } } as never

beforeEach(() => {
  ask.mockReset()
})

describe('ask_user', () => {
  it('reaches the model in both modes, including the core tier', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const all = getBuiltinTools(mode).map((tool) => tool.name)
      expect(all, `${mode} full belt`).toContain('ask_user')

      const core = getBuiltinTools(mode, { tier: 'core' }).map((tool) => tool.name)
      expect(core, `${mode} core tier`).toContain('ask_user')
    }
    expect(CAPABILITY_GROUPS.core.toolNames).toContain('ask_user')
  })

  it('carries the metadata the gateway decides on', () => {
    expect(askUserTool.name).toBe('ask_user')
    expect(['none', 'read', 'write', 'execute', 'network']).toContain(askUserTool.sideEffect)
    expect(['low', 'medium', 'high']).toContain(askUserTool.risk)
    expect(['never', 'policy', 'always']).toContain(askUserTool.approval)
  })

  it('passes the question, context and options to the approval channel', async () => {
    ask.mockResolvedValue({ approved: true, answer: 'Use Postgres' })

    await askUserTool.execute(
      { question: 'Which database?', context: 'It changes the migration path.', options: ['Postgres', 'SQLite'] },
      ctx
    )

    expect(ask).toHaveBeenCalledWith('task-ask', {
      question: 'Which database?',
      context: 'It changes the migration path.',
      options: ['Postgres', 'SQLite']
    })
  })

  it('resumes the turn with the words the user actually wrote', async () => {
    ask.mockResolvedValue({ approved: true, answer: '  Use Postgres  ' })

    const result = await askUserTool.execute({ question: 'Which database?' }, ctx)

    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('Use Postgres')
  })

  it('reports an approved-but-wordless answer as an assumption, not as consent', async () => {
    ask.mockResolvedValue({ approved: true })

    const result = await askUserTool.execute({ question: 'Which database?' }, ctx)

    expect(result.content).toMatch(/left no words/i)
    expect(result.content).toMatch(/assumed/i)
  })

  it.each([
    ['dismissed', { approved: false }],
    ['stopped', { approved: false }],
    ['lapsed', { approved: false }],
    ['lapsed with a stale answer', { approved: false, answer: 'ignored' }]
  ])('never hangs and never reads silence as agreement (%s)', async (_label, outcome) => {
    ask.mockResolvedValue(outcome)

    const result = await askUserTool.execute({ question: 'Which database?' }, ctx)

    expect(result.content).toMatch(/NOT settled/)
    expect(result.content).toMatch(/No answer arrived/)
    expect(result.content).not.toMatch(/The user answered/)
  })

  it('defaults context to an empty string when the model omits it', async () => {
    ask.mockResolvedValue({ approved: true, answer: 'yes' })

    await askUserTool.execute({ question: 'Proceed?' }, ctx)

    expect(ask).toHaveBeenCalledWith('task-ask', {
      question: 'Proceed?',
      context: '',
      options: undefined
    })
  })
})
