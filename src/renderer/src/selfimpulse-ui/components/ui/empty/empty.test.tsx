import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { InboxIcon } from '../../icons'
import { EmptyState } from './empty'

describe('EmptyState', (): void => {
  test('renders title and description', (): void => {
    render(<EmptyState title="No runs yet" description="Start a run to see it here." />)
    expect(screen.getByText('No runs yet')).toBeDefined()
    expect(screen.getByText('Start a run to see it here.')).toBeDefined()
  })

  test('renders the glyph slot', (): void => {
    render(<EmptyState glyph={<InboxIcon size={24} />} title="No runs yet" />)
    expect(screen.getByTestId('empty-state-glyph')).toBeDefined()
    expect(screen.getByTestId('empty-state-glyph').getAttribute('aria-hidden')).toBe('true')
  })

  test('renders the action slot when provided', (): void => {
    render(
      <EmptyState
        title="No runs yet"
        action={<button type="button">New run</button>}
      />
    )
    expect(screen.getByRole('button', { name: 'New run' })).toBeDefined()
  })

  test('omits glyph and action slots when not provided', (): void => {
    render(<EmptyState title="No runs yet" />)
    expect(screen.queryByTestId('empty-state-glyph')).toBeNull()
    expect(screen.queryByTestId('empty-state-action')).toBeNull()
  })

  test('frames the region with a dashed hairline on surface', (): void => {
    render(<EmptyState title="No runs yet" />)
    const frame = screen.getByTestId('empty-state')
    expect(frame.className).toContain('border-dashed')
    expect(frame.className).toContain('border-line')
    expect(frame.className).toContain('bg-surface')
  })
})
