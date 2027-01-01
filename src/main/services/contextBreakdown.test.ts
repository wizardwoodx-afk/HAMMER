import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@shared/types'
import { breakdownContext, type ContextTaskLike } from './contextBreakdown'

function message(over: Partial<ChatMessage> & Pick<ChatMessage, 'role' | 'content'>): ChatMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over
  }
}

/** Six sent rows: two ordinary turns, one tool result, one sub-agent report,
 *  one reasoned answer, one compacted checkpoint. */
function task(over: Partial<ContextTaskLike> = {}): ContextTaskLike {
  return {
    id: 'task_fixture',
    messages: [
      message({ role: 'user', content: 'hello' }), // 5 chars -> 2
      message({
        role: 'assistant',
        content: 'worked',
        toolCalls: [{ id: 'call-1', name: 'run_command', arguments: { cmd: 'ls' } }]
      }), // 6 + 11 + 12 chars -> 8
      message({ role: 'tool', name: 'run_command', content: 'file.txt' }), // 8 -> 2
      message({ role: 'tool', name: 'delegate_to_subagent', content: 'report: ok' }), // 10 -> 3
      message({ role: 'assistant', content: 'answer', thinking: 'why: because' }), // 6 -> 2, thinking 12 -> 3
      message({ role: 'assistant', content: 'summary of old stuff', isCompacted: true }) // 19 -> 5
    ],
    artifacts: [{ size: 400 }],
    ...over
  }
}

const inputs = (over: Partial<Parameters<typeof breakdownContext>[1]> = {}) => ({
  budget: 500,
  systemPrompt: 'S'.repeat(400), // 100
  skills: 'K'.repeat(40), // 10
  projectRules: { text: 'R'.repeat(80), files: 1 }, // 20
  tools: [{ name: 'tool_a', description: 'D'.repeat(36) }], // 43 chars -> 11
  mcpInstructions: '',
  ...over
})

const byId = (view: ReturnType<typeof breakdownContext>, id: string) =>
  view.categories.find((category) => category.id === id)!

describe('breakdownContext', () => {
  it('partitions the transcript and the setup catalogs into categories', () => {
    const view = breakdownContext(task(), inputs())
    expect(byId(view, 'messages').tokens).toBe(12)
    expect(byId(view, 'messages').meta).toBe('3 messages')
    expect(byId(view, 'subagents').tokens).toBe(3)
    expect(byId(view, 'subagents').meta).toBe('1 report')
    expect(byId(view, 'toolResults').tokens).toBe(2)
    expect(byId(view, 'thinking').tokens).toBe(3)
    expect(byId(view, 'checkpoint').tokens).toBe(5)
    expect(byId(view, 'files').tokens).toBe(100) // 400 bytes / 4
    expect(byId(view, 'files').meta).toBe('1 artifact')
    // the sections embedded in the system prompt are carved out of it
    expect(byId(view, 'system').tokens).toBe(70)
    expect(byId(view, 'skills').tokens).toBe(10)
    expect(byId(view, 'rules').tokens).toBe(20)
    expect(byId(view, 'tools').tokens).toBe(11)
    expect(byId(view, 'mcp').tokens).toBe(0)
  })

  it('sets total, percent and a zero remainder when the estimate is all we have', () => {
    const view = breakdownContext(task(), inputs())
    expect(view.total).toBe(236)
    expect(view.budget).toBe(500)
    expect(view.percent).toBe(47)
    expect(byId(view, 'unattributed').tokens).toBe(0)
    const sum = view.categories.reduce((acc, category) => acc + category.tokens, 0)
    expect(sum).toBe(view.total)
  })

  it('calibrates the categories onto a plausible provider measurement', () => {
    const larger = breakdownContext(task(), inputs({ measuredPromptTokens: 300 }))
    expect(larger.total).toBe(300)
    expect(byId(larger, 'unattributed').tokens).toBe(0)
    const sum = larger.categories.reduce((acc, category) => acc + category.tokens, 0)
    expect(sum).toBe(300)
    expect(larger.percent).toBe(60)

    const smaller = breakdownContext(task(), inputs({ measuredPromptTokens: 118 }))
    expect(smaller.total).toBe(118)
    expect(byId(smaller, 'unattributed').tokens).toBe(0)
  })

  it('keeps Unattributed when the measurement is implausibly far from the estimate', () => {
    const huge = breakdownContext(task(), inputs({ measuredPromptTokens: 5000 }))
    expect(huge.total).toBe(5000)
    expect(byId(huge, 'unattributed').tokens).toBe(5000 - 236)

    const tiny = breakdownContext(task(), inputs({ measuredPromptTokens: 100 }))
    expect(tiny.total).toBe(236)
    expect(byId(tiny, 'unattributed').tokens).toBe(0)
  })

  it('names what takes the room, biggest first, by the call that asked for it', () => {
    const view = breakdownContext(
      task({
        messages: [
          message({ role: 'user', content: 'Clean the build folder' }),
          message({
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'c1', name: 'run_command', arguments: { command: 'git status' } }]
          } as never),
          message({ role: 'tool', name: 'run_command', toolCallId: 'c1', content: 'x'.repeat(200) })
        ]
      }),
      inputs()
    )
    expect(byId(view, 'toolResults').items).toEqual([{ label: 'git status', tokens: 50 }])
    expect(byId(view, 'messages').items!.map((item) => item.label)).toContain(
      'Clean the build folder'
    )
    expect(byId(view, 'tools').itemCount).toBe(1)
    /* the bars are the same numbers as the running total */
    const added = view.series.reduce((sum, point) => sum + point.added!, 0)
    expect(added).toBe(view.series.at(-1)!.tokens - 111)
    expect(view.series.at(-1)!.category).toBe('toolResults')
  })

  it('scales the series with the calibrated total', () => {
    const view = breakdownContext(task(), inputs({ measuredPromptTokens: 300 }))
    /* The series tracks the transcript only (artifacts are not in it by
       design), so its end is the pre-calibration 136 scaled by 300/236. */
    expect(view.series[view.series.length - 1]!.tokens).toBe(Math.round(136 * (300 / 236)))
    for (let i = 1; i < view.series.length; i += 1) {
      expect(view.series[i]!.tokens).toBeGreaterThanOrEqual(view.series[i - 1]!.tokens)
    }
  })

  it('builds a monotonic per-message series that starts from the setup sources', () => {
    const view = breakdownContext(task(), inputs())
    expect(view.series.map((point) => point.tokens)).toEqual([113, 121, 123, 126, 131, 136])
    expect(view.series.map((point) => point.index)).toEqual([1, 2, 3, 4, 5, 6])
    expect(view.series.filter((point) => point.peak).map((point) => point.index)).toEqual([6])
  })

  it('reports no cache hit without a real source, and keeps one that is given', () => {
    expect(breakdownContext(task(), inputs()).cacheHitPercent).toBeNull()
    expect(breakdownContext(task(), inputs({ cacheHitPercent: null })).cacheHitPercent).toBeNull()
    expect(breakdownContext(task(), inputs({ cacheHitPercent: 42.55 })).cacheHitPercent).toBe(42.6)
    expect(breakdownContext(task(), inputs({ cacheHitPercent: 140 })).cacheHitPercent).toBe(100)
  })

  it('skips rows the engine never sends', () => {
    const view = breakdownContext(
      task({
        messages: [
          message({ role: 'system', content: 'not sent by toEngineHistory' }),
          message({ role: 'assistant', content: '   ' })
        ]
      }),
      inputs()
    )
    expect(byId(view, 'messages').tokens).toBe(0)
    expect(view.series).toEqual([])
  })

  it('is an honest zero on an empty task', () => {
    const view = breakdownContext({ id: 'task_empty', messages: [] }, { budget: 1000 })
    expect(view.total).toBe(0)
    expect(view.percent).toBe(0)
    expect(view.series).toEqual([])
    expect(view.categories.every((category) => category.tokens === 0)).toBe(true)
  })

  it('refuses a budget that is not a positive finite number', () => {
    for (const budget of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => breakdownContext(task(), inputs({ budget }))).toThrow(RangeError)
    }
  })
})
