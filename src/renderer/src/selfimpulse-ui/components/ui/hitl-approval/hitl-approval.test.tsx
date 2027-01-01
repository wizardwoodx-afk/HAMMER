import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { HITLApprovalCard } from './hitl-approval'

describe('HITLApprovalCard', (): void => {
  test('renders the gate: title, summary, footer micro-label, group semantics', (): void => {
    render(<HITLApprovalCard title="Deploy to production" summary="Ship v2 to the cluster." />)
    const root = screen.getByTestId('hitl-approval')
    expect(root).toHaveAttribute('role', 'group')
    expect(root).toHaveAttribute('aria-label', 'Deploy to production')
    expect(screen.getByTestId('hitl-approval-title').textContent).toBe('Deploy to production')
    expect(screen.getByTestId('hitl-approval').textContent).toContain('Ship v2 to the cluster.')
    expect(screen.getByTestId('hitl-approval-status').textContent).toBe('awaiting human decision')
    // Without handlers the decision buttons render disabled — a gate
    // that can fire nothing must not look pressable.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled()
  })

  test('read-only input renders as text and approve passes the proposed payload', async (): Promise<void> => {
    const user = userEvent.setup()
    const onApprove = vi.fn()
    render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput="ship v2 to production"
        onApprove={onApprove}
      />
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByTestId('hitl-approval-input').textContent).toBe('ship v2 to production')
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onApprove).toHaveBeenCalledWith('ship v2 to production')
  })

  test('editable input seeds the textarea and carries edits into the approval', async (): Promise<void> => {
    const user = userEvent.setup()
    const onApprove = vi.fn()
    render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput="ship v2"
        editable
        onApprove={onApprove}
      />
    )
    const note = screen.getByRole('textbox', { name: 'Decision note' }) as HTMLTextAreaElement
    expect(note.value).toBe('ship v2')
    await user.type(note, ' now')
    expect(note.value).toBe('ship v2 now')
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onApprove).toHaveBeenCalledWith('ship v2 now')
  })

  test('reject carries the note as reason when editable, nothing when read-only', async (): Promise<void> => {
    const user = userEvent.setup()
    const onReject = vi.fn()
    const { rerender } = render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput="not the full cluster"
        editable
        onReject={onReject}
      />
    )
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    expect(onReject).toHaveBeenCalledWith('not the full cluster')
    rerender(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput="not the full cluster"
        onReject={onReject}
      />
    )
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    expect(onReject).toHaveBeenCalledWith(undefined)
  })

  test('Enter on the button fires the native click exactly once', async (): Promise<void> => {
    const user = userEvent.setup()
    const onReject = vi.fn()
    render(<HITLApprovalCard title="Deploy" summary="Ship v2." onReject={onReject} />)
    const reject = screen.getByRole('button', { name: 'Reject' })
    await user.click(reject)
    reject.focus()
    await user.keyboard('{Enter}')
    // Click plus one native Enter-activation — never a double-fire from
    // the document-level shortcut layering on top.
    expect(onReject).toHaveBeenCalledTimes(2)
  })

  test('Enter approves from the note; Shift+Enter keeps the newline', async (): Promise<void> => {
    const user = userEvent.setup()
    const onApprove = vi.fn()
    const onReject = vi.fn()
    render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput=""
        editable
        onApprove={onApprove}
        onReject={onReject}
      />
    )
    const note = screen.getByRole('textbox', { name: 'Decision note' }) as HTMLTextAreaElement
    note.focus()
    await user.type(note, 'green light{Enter}')
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove).toHaveBeenCalledWith('green light')
    // The newline was swallowed by the approve shortcut…
    expect(note.value).toBe('green light')
    await user.type(note, '{shift>}{enter}{/shift}notes below')
    expect(onReject).not.toHaveBeenCalled()
    expect(note.value).toBe('green light\nnotes below')
  })

  test('Escape rejects only while focus is inside the card', async (): Promise<void> => {
    const user = userEvent.setup()
    const onReject = vi.fn()
    render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput=""
        editable
        onReject={onReject}
      />
    )
    // Focus outside the card: the document listener must stay quiet —
    // Escape in the composer below can never decide this gate.
    await user.click(document.body)
    await user.keyboard('{Escape}')
    expect(onReject).not.toHaveBeenCalled()
    screen.getByRole('textbox', { name: 'Decision note' }).focus()
    await user.keyboard('{Escape}')
    expect(onReject).toHaveBeenCalledTimes(1)
    expect(onReject).toHaveBeenCalledWith(undefined)
  })

  test('pending disables the doors, swaps the footer label and blocks the keyboard', async (): Promise<void> => {
    const user = userEvent.setup()
    const onApprove = vi.fn()
    render(
      <HITLApprovalCard
        title="Deploy"
        summary="Ship v2."
        defaultInput=""
        editable
        pending
        onApprove={onApprove}
      />
    )
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Decision note' })).toBeDisabled()
    expect(screen.getByTestId('hitl-approval-status').textContent).toBe('resolving decision…')
    expect(screen.getByTestId('hitl-approval')).toHaveAttribute('data-pending', 'true')
    const note = screen.getByRole('textbox', { name: 'Decision note' }) as HTMLTextAreaElement
    note.focus()
    await user.keyboard('{Enter}')
    await user.keyboard('{Escape}')
    expect(onApprove).not.toHaveBeenCalled()
  })
})
