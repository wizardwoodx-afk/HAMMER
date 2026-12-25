import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  AgentActionProvider,
  AgentUiRenderer,
  ToolFallback,
  formatToolPreview
} from './agent-ui'
import {
  clearAgentActions,
  defineAgentAction,
  getAgentAction,
  getAgentActions,
  subscribeAgentActions,
  undefineAgentAction
} from './registry'

/**
 * The registry is module state shared across this file's tests — every
 * test starts from an empty store so registrations never leak between
 * cases (the same discipline the app gets from `clearAgentActions`).
 */
beforeEach((): void => {
  clearAgentActions()
})

describe('formatToolPreview', (): void => {
  test('pretty-prints JSON payloads', (): void => {
    expect(formatToolPreview({ query: 'x', path: '/src' })).toBe(
      '{\n  "query": "x",\n  "path": "/src"\n}'
    )
  })

  test('truncates past the limit with an ellipsis', (): void => {
    expect(formatToolPreview('abcdefghij', 6)).toBe('"abcde…')
  })

  test('falls back to String for values JSON cannot serialize', (): void => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(formatToolPreview(circular, 16)).toBe('[object Object]')
  })
})

describe('registry', (): void => {
  test('defineAgentAction registers, keys by tool and returns an id', (): void => {
    const id = defineAgentAction({ tool: 'fs.search', title: 'Search', render: (): null => null })
    expect(getAgentAction('fs.search')?.id).toBe(id)
    expect(getAgentAction('fs.search')?.title).toBe('Search')
    expect(getAgentAction('fs.missing')).toBeUndefined()
  })

  test('re-registering a tool replaces the entry; the stale id is inert', (): void => {
    const first = defineAgentAction({ tool: 'demo', title: 'First', render: (): null => null })
    const second = defineAgentAction({ tool: 'demo', title: 'Second', render: (): null => null })
    expect(getAgentActions().size).toBe(1)
    expect(getAgentAction('demo')?.id).toBe(second)
    undefineAgentAction(first)
    expect(getAgentAction('demo')?.id).toBe(second)
    undefineAgentAction(second)
    expect(getAgentAction('demo')).toBeUndefined()
  })

  test('subscribeAgentActions notifies on mutations and unsubscribes cleanly', (): void => {
    const listener = vi.fn()
    const unsubscribe = subscribeAgentActions(listener)
    expect(listener).not.toHaveBeenCalled()
    const id = defineAgentAction({ tool: 'demo', title: 'Demo', render: (): null => null })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    undefineAgentAction(id)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('defineAgentAction rejects an empty tool name', (): void => {
    expect((): string =>
      defineAgentAction({ tool: '', title: 'Broken', render: (): null => null })
    ).toThrow()
  })
})

describe('AgentUiRenderer', (): void => {
  test('renders the registered component for the tool call', (): void => {
    defineAgentAction<{ query: string }>({
      tool: 'fs.search',
      title: 'Search',
      render: (args) => <span>results for {args.query}</span>
    })
    render(
      <AgentUiRenderer
        toolCall={{ tool: 'fs.search', args: { query: 'agent' }, status: 'running' }}
      />
    )
    const rendered = screen.getByTestId('generative-renderer')
    expect(rendered).toHaveAttribute('data-tool', 'fs.search')
    expect(rendered).toHaveAttribute('data-status', 'running')
    expect(rendered.textContent).toBe('results for agent')
  })

  test('the render function receives args, status and result', (): void => {
    const renderSpy = vi.fn((): null => null)
    defineAgentAction({ tool: 'spy.tool', title: 'Spy', render: renderSpy })
    render(
      <AgentUiRenderer
        toolCall={{ tool: 'spy.tool', args: { q: 1 }, status: 'succeeded', result: 42 }}
      />
    )
    expect(renderSpy).toHaveBeenCalledWith({ q: 1 }, 'succeeded', 42)
  })

  test('unknown tools render the graceful ToolFallback, never a crash', (): void => {
    render(
      <AgentUiRenderer
        toolCall={{ tool: 'fs.unregistered', args: { path: '/tmp' }, status: 'failed' }}
      />
    )
    const fallback = screen.getByTestId('tool-fallback')
    expect(fallback).toHaveAttribute('data-status', 'failed')
    expect(fallback.textContent).toContain('fs.unregistered')
    expect(screen.getByTestId('tool-fallback-args').textContent).toContain('"path": "/tmp"')
  })

  test('a registered renderer that throws degrades to the fallback', (): void => {
    defineAgentAction({
      tool: 'broken.tool',
      title: 'Broken',
      render: () => {
        throw new Error('renderer exploded')
      }
    })
    render(<AgentUiRenderer toolCall={{ tool: 'broken.tool', args: 'raw', status: 'running' }} />)
    expect(screen.getByTestId('tool-fallback').textContent).toContain('broken.tool')
    expect(screen.queryByTestId('generative-renderer')).toBeNull()
  })

  test('the renderer re-renders when the registry mutates', (): void => {
    render(<AgentUiRenderer toolCall={{ tool: 'late.tool', status: 'running' }} />)
    expect(screen.getByTestId('tool-fallback')).toBeDefined()
    act((): void => {
      defineAgentAction({
        tool: 'late.tool',
        title: 'Late',
        render: () => <em>registered now</em>
      })
    })
    expect(screen.getByTestId('generative-renderer').textContent).toBe('registered now')
  })

  test('provider overrides shadow the module registry', (): void => {
    defineAgentAction({
      tool: 'shared.tool',
      title: 'Global',
      render: () => <span>global</span>
    })
    render(
      <AgentActionProvider
        actions={[{ tool: 'shared.tool', title: 'Local', render: () => <span>local</span> }]}
      >
        <AgentUiRenderer toolCall={{ tool: 'shared.tool', status: 'running' }} />
      </AgentActionProvider>
    )
    expect(screen.getByTestId('generative-renderer').textContent).toBe('local')
  })
})

describe('ToolFallback', (): void => {
  test('standalone mode renders the mono name row, status dot and preview', (): void => {
    render(<ToolFallback tool="web.fetch" args={{ url: 'https://selfimpulse.dev' }} status="succeeded" />)
    const header = screen.getByTestId('tool-fallback-header')
    expect(header.textContent).toContain('web.fetch')
    expect(screen.getByTestId('tool-fallback-dot')).toHaveAttribute('data-status', 'succeeded')
    expect(screen.getByTestId('tool-fallback-dot').className).toContain('bg-status-success')
    expect(screen.getByTestId('tool-fallback-args').textContent).toContain('selfimpulse.dev')
  })

  test('without args it reports the empty state; embedded mode drops the name row', (): void => {
    const { rerender } = render(<ToolFallback tool="noop.tool" />)
    expect(screen.getByTestId('tool-fallback-empty').textContent).toBe('no arguments')
    rerender(<ToolFallback args="cargo build" />)
    expect(screen.queryByTestId('tool-fallback-header')).toBeNull()
    expect(screen.queryByTestId('tool-fallback-dot')).toBeNull()
    expect(screen.getByTestId('tool-fallback-args').textContent).toBe('"cargo build"')
  })
})
