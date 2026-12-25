/**
 * Plan mode's one door out.
 *
 * The claims pinned here are the ones the mode depends on:
 *   1. the exit tool itself survives the plan-mode read-only filter, while a
 *      write tool does not;
 *   2. the plan is written down (task plan + workspace artifact) before the
 *      person is asked to approve it;
 *   3. only an explicit approval returns the exit marker, and the marker names
 *      the mode the user had chosen before entering plan (manual by default);
 *   4. every other answer - Keep planning, a dismissal, custom feedback -
 *      leaves plan mode on;
 *   5. outside plan mode it asks nothing and changes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Task } from '@shared/types'
import type { ToolContext } from './types'

const ask = vi.fn()

vi.mock('../../approvals', () => ({ approvals: { ask: (...args: unknown[]) => ask(...args) } }))

const { exitPlanModeTool, planExitMode, planTools, updatePlanTool } = await import('./plan')
const { isAllowedInPlanMode } = await import('./types')

function makeCtx(overrides: Partial<ToolContext> = {}): {
  ctx: ToolContext
  task: Task
  addArtifact: ReturnType<typeof vi.fn>
  setPlan: ReturnType<typeof vi.fn>
  workspace: string
} {
  const workspace = mkdtempSync(join(tmpdir(), 'plan-tool-'))
  const task = {
    id: 'task-plan',
    title: 'Plan',
    objective: '',
    mode: 'chat',
    status: 'running',
    permissionMode: 'plan',
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    folders: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z'
  } as unknown as Task
  const addArtifact = vi.fn(async (absPath: string) => ({
    id: 'artifact-1',
    name: absPath.split(/[\\/]/).pop(),
    relPath: 'plans/plan.md',
    kind: 'markdown',
    mimeType: 'text/markdown',
    size: 1,
    createdAt: '2026-01-01T00:00:00Z'
  }))
  const setPlan = vi.fn()
  const ctx = {
    task,
    workspace,
    roots: [workspace],
    allowShell: false,
    addArtifact,
    setBrowser: vi.fn(),
    setPlan,
    toast: vi.fn(),
    ...overrides
  } as unknown as ToolContext
  return { ctx, task, addArtifact, setPlan, workspace }
}

beforeEach(() => {
  ask.mockReset()
})

describe('plan mode tool surface', () => {
  it('keeps the plan tools and refuses write tools', () => {
    expect(planTools.map((tool) => tool.name)).toEqual(['update_plan', 'exit_plan_mode'])
    expect(isAllowedInPlanMode(updatePlanTool)).toBe(true)
    expect(isAllowedInPlanMode(exitPlanModeTool)).toBe(true)

    const write = {
      ...exitPlanModeTool,
      name: 'write_file',
      sideEffect: 'write' as const,
      risk: 'medium' as const,
      approval: 'policy' as const
    }
    expect(isAllowedInPlanMode(write)).toBe(false)

    const standingGrant = { ...exitPlanModeTool, name: 'review_library_page', approval: 'always' as const }
    expect(isAllowedInPlanMode(standingGrant)).toBe(false)
  })
})

describe('exit_plan_mode', () => {
  it('saves the plan as a task plan and an artifact before asking for approval', async () => {
    const { ctx, addArtifact, setPlan } = makeCtx()
    ask.mockImplementation(async () => {
      expect(setPlan).toHaveBeenCalledWith(['Read the code', 'Write the fix'])
      expect(addArtifact).toHaveBeenCalledTimes(1)
      const saved = addArtifact.mock.calls[0][0] as string
      expect(existsSync(saved)).toBe(true)
      expect(readFileSync(saved, 'utf8')).toContain('# Plan')
      return { approved: true, answer: 'Approve' }
    })

    const result = await exitPlanModeTool.execute(
      {
        plan: '# Plan\n\nFix the bug.',
        steps: ['Read the code', 'Write the fix']
      },
      ctx
    )

    expect(result.isError).toBeFalsy()
    expect(result.planExit).toEqual({ approved: true })
    expect(ask).toHaveBeenCalledWith(
      'task-plan',
      expect.objectContaining({
        question: 'Approve this plan and leave Plan mode?',
        context: expect.stringMatching(/Review the plan/),
        details: '# Plan\n\nFix the bug.',
        options: ['Approve', 'Keep planning'],
        tool: 'exit_plan_mode'
      })
    )
  })

  it('hands back to the mode the user had chosen, and manual when there was none', async () => {
    expect(planExitMode({ planReturnMode: 'auto' })).toBe('auto')
    expect(planExitMode({ planReturnMode: 'skip' })).toBe('skip')
    expect(planExitMode({ planReturnMode: 'manual' })).toBe('manual')
    expect(planExitMode({})).toBe('manual')
    expect(planExitMode({ planReturnMode: 'plan' })).toBe('manual')

    const { ctx, task } = makeCtx()
    task.planReturnMode = 'auto'
    ask.mockResolvedValue({ approved: true, answer: 'Approve' })

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.planExit).toEqual({ approved: true })
    expect(result.content).toContain('auto')
    /* The tool reports; only the runtime changes the task. */
    expect(task.permissionMode).toBe('plan')
    expect(task.planReturnMode).toBe('auto')
  })

  it('accepts an exact affirmative typed instead of the option', async () => {
    const { ctx } = makeCtx()
    ask.mockResolvedValue({ approved: true, answer: 'yes' })

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.planExit).toEqual({ approved: true })
  })

  it.each([
    ['Keep planning', { approved: true, answer: 'Keep planning' }],
    ['a dismissal', { approved: false }],
    ['a lapse', { approved: false, answer: undefined }],
    ['custom feedback', { approved: true, answer: 'Also cover the migration.' }]
  ])('keeps plan mode after %s', async (label, outcome) => {
    const { ctx, task } = makeCtx()
    ask.mockResolvedValue(outcome)

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.planExit, label).toBeUndefined()
    expect(result.isError, label).toBeFalsy()
    expect(task.permissionMode).toBe('plan')
  })

  it('carries custom feedback back to the model', async () => {
    const { ctx } = makeCtx()
    ask.mockResolvedValue({ approved: true, answer: 'Also cover the migration.' })

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.content).toContain('Also cover the migration.')
    expect(result.content).toMatch(/stays on/i)
  })

  it('asks nothing outside plan mode', async () => {
    const { ctx, task, addArtifact } = makeCtx()
    task.permissionMode = 'manual'

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/only works while Plan mode is on/i)
    expect(ask).not.toHaveBeenCalled()
    expect(addArtifact).not.toHaveBeenCalled()
  })

  it('asks nothing when the plan cannot be saved', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'plan-tool-file-'))
    const asFile = join(workspace, 'not-a-folder')
    writeFileSync(asFile, 'x')
    const { ctx } = makeCtx({ workspace: asFile })

    const result = await exitPlanModeTool.execute({ plan: 'Do it.' }, ctx)

    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/could not be saved/i)
    expect(ask).not.toHaveBeenCalled()
  })
})
