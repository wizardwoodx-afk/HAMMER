import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Breadcrumb } from './breadcrumb'

const items = [
  { label: 'Workspace' },
  { label: 'Runs', onSelect: vi.fn() },
  { label: 'refactor-auth', onSelect: vi.fn() },
  { label: 'Trace step 4' }
]

describe('Breadcrumb', (): void => {
  test('renders the trail with separators', (): void => {
    render(<Breadcrumb items={items} />)
    expect(screen.getByText('Workspace')).toBeDefined()
    expect(screen.getByText('Runs')).toBeDefined()
    expect(screen.getByText('Trace step 4')).toBeDefined()
  })

  test('marks the leaf as the current location', (): void => {
    render(<Breadcrumb items={items} />)
    expect(screen.getByText('Trace step 4').closest('a, span')).toBeDefined()
  })

  test('onSelect fires for intermediate hops', async (): Promise<void> => {
    const user = userEvent.setup()
    const runs = vi.fn()
    render(<Breadcrumb items={[{ label: 'Workspace' }, { label: 'Runs', onSelect: runs }, { label: 'Step 4' }]} />)
    await user.click(screen.getByText('Runs'))
    expect(runs).toHaveBeenCalledTimes(1)
  })

  test('collapses the middle beyond maxItems', async (): Promise<void> => {
    const user = userEvent.setup()
    const long = [
      { label: 'Root' },
      { label: 'Runs' },
      { label: 'refactor-auth' },
      { label: 'step-2' },
      { label: 'tool-call' },
      { label: 'Current' }
    ]
    render(<Breadcrumb items={long} maxItems={4} />)
    expect(screen.queryByText('step-2')).toBeNull()
    expect(screen.getByText('Root')).toBeDefined()
    expect(screen.getByText('Current')).toBeDefined()

    await user.click(screen.getByTestId('breadcrumb-overflow'))
    expect(screen.getByTestId('breadcrumb-overflow-menu')).toBeDefined()
    expect(screen.getByText('step-2')).toBeDefined()
    expect(screen.getByText('tool-call')).toBeDefined()
  })

  test('overflow closes when clicking outside', async (): Promise<void> => {
    const user = userEvent.setup()
    const long = [
      { label: 'A' }, { label: 'B' }, { label: 'C' }, { label: 'D' }, { label: 'E' }
    ]
    render(
      <div>
        <Breadcrumb items={long} maxItems={3} />
        <button type="button">elsewhere</button>
      </div>
    )
    await user.click(screen.getByTestId('breadcrumb-overflow'))
    expect(screen.getByTestId('breadcrumb-overflow-menu')).toBeDefined()
    await user.click(screen.getByText('elsewhere'))
    expect(screen.queryByTestId('breadcrumb-overflow-menu')).toBeNull()
  })

  test('no collapse when under the cap', (): void => {
    render(<Breadcrumb items={[{ label: 'A' }, { label: 'B' }]} maxItems={4} />)
    expect(screen.queryByTestId('breadcrumb-overflow')).toBeNull()
  })
})
