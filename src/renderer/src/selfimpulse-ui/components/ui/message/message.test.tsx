import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Message, MessageActions } from './message'

const TEN_LINES: string = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join('\n')

describe('Message', (): void => {
  test('renders the four variants with their voice geometry', (): void => {
    const { container, unmount } = render(
      <div>
        <Message variant="user" sender="Ada">Reindex the workspace.</Message>
        <Message variant="agent" sender="SelfImpulse" model="gpt-x" timestamp="14:02:11">Done — 42 files.</Message>
        <Message variant="system">Context window cleared</Message>
        <Message variant="tool" sender="fs.search" status="complete" duration="240ms">matched 3 files</Message>
      </div>
    )
    const messages = screen.getAllByTestId('message')
    expect(messages).toHaveLength(4)
    const [user, agent, system, tool] = messages
    expect(user.getAttribute('data-variant')).toBe('user')
    expect(user.querySelector('[data-testid="message-panel"]')?.className).toContain('bg-accent-soft')
    expect(user.querySelector('[data-testid="message-panel"]')?.className).toContain('rounded-tr-xs')
    expect(agent.getAttribute('data-variant')).toBe('agent')
    expect(agent.querySelector('[data-testid="message-panel"]')?.className).toContain('border-line')
    expect(agent.querySelector('[data-testid="message-panel"]')?.className).toContain('rounded-tl-xs')
    expect(agent.textContent).toContain('gpt-x')
    expect(agent.textContent).toContain('14:02:11')
    expect(system.getAttribute('data-variant')).toBe('system')
    expect(system.querySelector('p')?.className).toContain('font-mono')
    expect(tool.getAttribute('data-variant')).toBe('tool')
    expect(container.querySelectorAll('[data-testid="message"]').length).toBe(4)
    unmount()
  })

  test('string bodies render pre-wrapped at 13px', (): void => {
    render(<Message variant="user">{'First line\nsecond line'}</Message>)
    const body = screen.getByTestId('message-panel').querySelector('p')
    expect(body?.className).toContain('whitespace-pre-wrap')
    expect(body?.className).toContain('text-[13px]')
    expect(body?.className).toContain('leading-[1.65]')
    expect(body?.textContent).toBe('First line\nsecond line')
  })

  test('the tool header shows name, duration and the status dot class', (): void => {
    render(
      <Message variant="tool" sender="web.fetch" status="error" duration="240ms">
        {'GET /models\n408 timeout'}
      </Message>
    )
    const header = screen.getByTestId('message-tool-header')
    expect(header).toHaveAttribute('data-status', 'error')
    expect(header.textContent).toContain('web.fetch')
    expect(header.textContent).toContain('· 240ms')
    expect(screen.getByTestId('message-tool-dot').className).toContain('bg-status-danger')
    expect(screen.getByTestId('message-tool-dot').className).not.toContain('animate-pulse')
  })

  test('a running tool call pulses its status dot', (): void => {
    render(
      <Message variant="tool" sender="shell.run" status="running">
        compiling…
      </Message>
    )
    expect(screen.getByTestId('message-tool-dot').className).toContain('bg-accent')
    expect(screen.getByTestId('message-tool-dot').className).toContain('animate-pulse')
  })

  test('streaming agent turns show the blinking cursor block', (): void => {
    render(
      <Message variant="agent" streaming>
        Working through the dependency graph
      </Message>
    )
    const cursor = screen.getByTestId('message-cursor')
    expect(cursor.className).toContain('bg-accent')
    expect(cursor.className).toContain('animate-pulse')
    expect(cursor.getAttribute('aria-hidden')).toBe('true')
  })

  test('a tool body over six lines collapses behind Show more and toggles open', async (): Promise<void> => {
    const user = userEvent.setup()
    render(
      <Message variant="tool" sender="shell.run" status="complete" duration="1.2s">
        {TEN_LINES}
      </Message>
    )
    const body = screen.getByTestId('message-tool-body')
    expect(body.textContent).toContain('line 6')
    expect(body.textContent).not.toContain('line 7')
    const toggle = screen.getByTestId('message-tool-toggle')
    expect(toggle).toHaveAttribute('data-state', 'closed')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('data-state', 'open')
    expect(toggle.textContent).toBe('Show less')
    const extras = screen.getByTestId('message-tool-extras')
    expect(extras.textContent).toContain('line 7')
    expect(extras.textContent).toContain('line 10')
  })

  test('short tool bodies render in full with no toggle', (): void => {
    render(
      <Message variant="tool" sender="fs.read" status="complete">
        {'one\ntwo'}
      </Message>
    )
    expect(screen.queryByTestId('message-tool-toggle')).toBeNull()
    expect(screen.getByTestId('message-tool-body').textContent).toContain('two')
  })

  test('MessageActions reveals on hover and fires regenerate', async (): Promise<void> => {
    const user = userEvent.setup()
    const onReactivate = vi.fn()
    render(
      <Message variant="agent" sender="SelfImpulse">
        Drafted the migration plan.
        <MessageActions onReactivate={onReactivate} />
      </Message>
    )
    const row = screen.getByTestId('message-actions')
    expect(row.className).toContain('opacity-0')
    expect(row.className).toContain('group-hover:opacity-100')
    expect(screen.queryByTestId('message-reactivate')).not.toBeNull()
    await user.click(screen.getByTestId('message-reactivate'))
    expect(onReactivate).toHaveBeenCalledTimes(1)

    // Without a handler the row (and its buttons) render nothing.
    const bare = render(<MessageActions />)
    expect(bare.container.querySelector('[data-testid="message-actions"]')).toBeNull()
  })
})
