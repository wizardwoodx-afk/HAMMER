import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from './types'

const h = vi.hoisted(() => ({
  run: vi.fn(),
  list: vi.fn(() => [] as Array<{ id: string; instruction: string; role: string; status: string }>)
}))

vi.mock('../subagents', () => ({
  subagentService: {
    run: h.run,
    list: h.list
  }
}))

import {
  delegateToSubagentTool,
  listMarkdownAgentsTool,
  subagentTools
} from './subagentTool'

function context(): ToolContext {
  return {
    task: { id: 'task-1' } as ToolContext['task'],
    workspace: 'C:\\work',
    roots: ['C:\\work'],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

const instruction = 'Summarize the three options and name the cheapest.'
const report = {
  summary: 'Option B is cheapest.',
  findings: ['A costs 10', 'B costs 4', 'C costs 7']
}

beforeEach(() => {
  vi.clearAllMocks()
  h.run.mockResolvedValue(report)
  h.list.mockReturnValue([
    {
      id: 'subagent-1',
      instruction,
      role: 'analyze',
      status: 'completed'
    }
  ])
})

describe('delegate_to_subagent tool contract', () => {
  it('has the plain description and a read-only, ungated profile', () => {
    expect(delegateToSubagentTool.name).toBe('delegate_to_subagent')
    expect(delegateToSubagentTool.description).toBe(
      'Give a self-contained task to a focused helper that works in its own context and returns a short report. It cannot see this conversation or talk to the user. The helper has READ-ONLY governed tools only (file reads/search and web, inside the folders this task already has) — no writes, shell, browser control, or vault access. Include everything it needs in the instruction; it can verify claims against files and the web itself, but anything it could not check stays unverified.'
    )
    expect(delegateToSubagentTool.sideEffect).toBe('read')
    expect(delegateToSubagentTool.risk).toBe('low')
    expect(delegateToSubagentTool.approval).toBe('never')
    expect(delegateToSubagentTool.requiresCapability).toBeUndefined()
    expect(subagentTools).toEqual([delegateToSubagentTool, listMarkdownAgentsTool])
  })

  it('accepts the staff roles and a non-empty instruction', () => {
    for (const role of ['research', 'verify', 'analyze', 'lead', 'engineering']) {
      expect(delegateToSubagentTool.schema!.safeParse({ role, instruction }).success).toBe(true)
    }
    expect(
      delegateToSubagentTool.schema!.safeParse({ role: 'planner', instruction }).success
    ).toBe(false)
    expect(
      delegateToSubagentTool.schema!.safeParse({ role: 'research', instruction: '   ' }).success
    ).toBe(false)
    expect(delegateToSubagentTool.schema!.safeParse({ role: 'research' }).success).toBe(false)
  })

  it('accepts a markdown enterprise role and files it under the staff role', async () => {
    const result = await delegateToSubagentTool.execute(
      { role: 'ceo', instruction },
      context()
    )

    expect(h.run).toHaveBeenCalledWith({
      taskId: 'task-1',
      role: 'research',
      instruction,
      markdownRole: 'ceo'
    })
    expect(result.content).toContain('role ceo')
    expect(result.isError).toBeFalsy()
  })

  it('rejects an unknown role id before running anything', () => {
    expect(
      delegateToSubagentTool.schema!.safeParse({ role: 'not-a-real-role', instruction }).success
    ).toBe(false)
  })

  it('lists the markdown roster and can filter by department', async () => {
    const all = await listMarkdownAgentsTool.execute({}, context())
    expect(all.content).toContain('ceo — Chief Executive Agent')
    expect(all.content).toContain('mission: Own the company objective')

    const finance = await listMarkdownAgentsTool.execute({ department: 'Finance' }, context())
    expect(finance.content).toContain('finance-controller')
    expect(finance.content).not.toContain('ceo — Chief Executive Agent')
  })
})

describe('delegate_to_subagent execution', () => {
  it('runs one bounded job with the task id and returns a compact attributed report', async () => {
    const result = await delegateToSubagentTool.execute(
      { role: 'analyze', instruction },
      context()
    )

    expect(h.run).toHaveBeenCalledTimes(1)
    expect(h.run).toHaveBeenCalledWith({
      taskId: 'task-1',
      role: 'analyze',
      instruction
    })
    expect(result.content).toContain('run subagent-1')
    expect(result.content).toContain('role analyze')
    expect(result.content).toContain('Option B is cheapest.')
    expect(result.content).toContain('1. A costs 10')
    expect(result.content).toContain('3. C costs 7')
    /* The instruction is not echoed back as a stand-in for the helper's report. */
    expect(result.content).not.toContain('Summarize the three options')
    expect(result.isError).toBeFalsy()
  })

  it('caps the findings in the returned report', async () => {
    h.run.mockResolvedValueOnce({
      summary: 'Many findings.',
      findings: Array.from({ length: 12 }, (_, index) => `finding ${index + 1}`)
    })

    const result = await delegateToSubagentTool.execute(
      { role: 'research', instruction },
      context()
    )

    expect(result.content).toContain('6. finding 6')
    expect(result.content).not.toContain('7. finding 7')
  })

  it('says so when the helper reported no findings', async () => {
    h.run.mockResolvedValueOnce({ summary: 'Nothing to add.', findings: [] })

    const result = await delegateToSubagentTool.execute(
      { role: 'verify', instruction },
      context()
    )

    expect(result.content).toContain('Findings: none')
    expect(result.isError).toBeFalsy()
  })

  it('marks a failed run as an error in the tool result', async () => {
    h.list.mockReturnValueOnce([
      { id: 'subagent-2', instruction, role: 'verify', status: 'failed' }
    ])

    const result = await delegateToSubagentTool.execute(
      { role: 'verify', instruction },
      context()
    )

    expect(result.isError).toBe(true)
    expect(result.content).toContain('run subagent-2')
  })

  it('turns a service failure into a readable tool error', async () => {
    h.run.mockRejectedValueOnce(new Error('Connect an AI provider in Settings.'))

    const result = await delegateToSubagentTool.execute(
      { role: 'research', instruction },
      context()
    )

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Connect an AI provider in Settings.')
  })
})
