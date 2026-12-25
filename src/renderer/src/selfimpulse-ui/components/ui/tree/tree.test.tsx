import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Tree } from './tree'
import type { TreeNode } from './tree'

const NODES: TreeNode[] = [
  {
    id: 'runs',
    label: 'Runs',
    meta: '12',
    children: [
      { id: 'nightly', label: 'Nightly sweep', meta: '8' },
      { id: 'adhoc', label: 'Ad-hoc probes', children: [{ id: 'probe-42', label: 'Probe 42' }] }
    ]
  },
  { id: 'archive', label: 'Archive' }
]

/** Rows are queried by node id — accessible names fold nested rows in. */
function item(id: string): HTMLElement {
  const found = screen
    .getAllByTestId('tree-item')
    .find((node) => node.getAttribute('data-node-id') === id)
  if (found === undefined) throw new Error(`tree item "${id}" is not rendered`)
  return found
}

/** The visual row inside an item — the click target for pointer tests. */
function row(id: string): HTMLElement {
  const found = item(id).querySelector<HTMLElement>('[data-testid="tree-item-row"]')
  if (found === null) throw new Error(`tree row "${id}" is not rendered`)
  return found
}

/** The expand/collapse affordance of a branch, by node id. */
function chevron(id: string): HTMLElement {
  const found = screen
    .getAllByTestId('tree-chevron')
    .find((node) => node.getAttribute('data-node-id') === id)
  if (found === undefined) throw new Error(`tree chevron "${id}" is not rendered`)
  return found
}

describe('Tree', (): void => {
  test('renders the aria contract with levels, setsize and posinset', (): void => {
    render(<Tree aria-label="Workspace" nodes={NODES} />)
    expect(screen.getByRole('tree')).toHaveAttribute('aria-label', 'Workspace')
    // Collapsed branches are absent from the DOM entirely.
    expect(screen.getAllByRole('treeitem')).toHaveLength(2)
    expect(screen.queryByRole('group')).toBeNull()

    const runs = item('runs')
    expect(runs).toHaveAttribute('aria-level', '1')
    expect(runs).toHaveAttribute('aria-setsize', '2')
    expect(runs).toHaveAttribute('aria-posinset', '1')
    expect(runs).toHaveAttribute('aria-expanded', 'false')
    expect(item('archive')).not.toHaveAttribute('aria-expanded')
    expect(screen.getByTestId('tree-item-meta').textContent).toBe('12')
  })

  test('the chevron toggles its branch without stealing selection', async (): Promise<void> => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Tree aria-label="Workspace" nodes={NODES} onSelect={onSelect} />)

    await user.click(chevron('runs'))
    expect(item('runs')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('treeitem')).toHaveLength(4)
    expect(screen.getByRole('group')).toBeDefined()
    expect(item('nightly')).toHaveAttribute('aria-level', '2')
    expect(item('nightly')).toHaveAttribute('aria-setsize', '2')
    expect(item('nightly')).toHaveAttribute('aria-posinset', '1')
    expect(onSelect).not.toHaveBeenCalled()

    await user.click(chevron('runs'))
    expect(item('runs')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByRole('treeitem')).toHaveLength(2)
  })

  test('clicking a row commits selection with aria-selected and aria-current', async (): Promise<void> => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Tree aria-label="Workspace" nodes={NODES} onSelect={onSelect} />)
    await user.click(row('archive'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'archive' }))
    expect(item('archive')).toHaveAttribute('aria-selected', 'true')
    expect(item('archive')).toHaveAttribute('aria-current', 'true')
    expect(item('runs')).toHaveAttribute('aria-selected', 'false')
    expect(item('runs')).not.toHaveAttribute('aria-current')
  })

  test('ArrowRight expands then deepens; ArrowLeft collapses and returns', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<Tree aria-label="Workspace" nodes={NODES} />)

    item('runs').focus()
    await user.keyboard('{ArrowRight}')
    expect(item('runs')).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{ArrowRight}')
    expect(item('nightly')).toHaveFocus()

    await user.keyboard('{ArrowDown}')
    expect(item('adhoc')).toHaveFocus()

    // Collapsed non-root: ArrowLeft returns to the parent.
    await user.keyboard('{ArrowLeft}')
    expect(item('runs')).toHaveFocus()

    // Expanded: ArrowLeft collapses without moving focus.
    await user.keyboard('{ArrowLeft}')
    expect(item('runs')).toHaveAttribute('aria-expanded', 'false')
    expect(item('runs')).toHaveFocus()
  })

  test('Home and End roam the visible rows', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<Tree aria-label="Workspace" nodes={NODES} defaultExpandedIds={['runs', 'adhoc']} />)
    item('runs').focus()
    await user.keyboard('{End}')
    expect(item('archive')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(item('runs')).toHaveFocus()
  })

  test('typeahead jumps to the first matching label', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<Tree aria-label="Workspace" nodes={NODES} />)
    item('runs').focus()
    await user.keyboard('a')
    expect(item('archive')).toHaveFocus()
  })

  test('Enter commits the focused row, and only one tab stop exists', async (): Promise<void> => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Tree aria-label="Workspace" nodes={NODES} onSelect={onSelect} defaultExpandedIds={['runs']} />)
    item('nightly').focus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'nightly' }))
    expect(item('nightly')).toHaveAttribute('aria-selected', 'true')

    const tabbable = screen
      .getAllByTestId('tree-item')
      .filter((node) => node.getAttribute('tabindex') === '0')
    expect(tabbable).toHaveLength(1)
    expect(tabbable[0]).toBe(item('nightly'))
  })
})
