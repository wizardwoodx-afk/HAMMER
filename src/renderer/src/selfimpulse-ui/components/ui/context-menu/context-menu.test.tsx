import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from './context-menu'
import { CircleXIcon, DownloadIcon } from '../../icons'

function mountMenu(): ReturnType<typeof render> {
  return render(
    <div>
      <ContextMenu>
        <ContextMenuTrigger>
          <p data-testid="canvas">Run trace canvas</p>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel>Run</ContextMenuLabel>
          <ContextMenuItem leadingIcon={<DownloadIcon size={14} />}>Export trace</ContextMenuItem>
          <ContextMenuItem>Duplicate</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem destructive leadingIcon={<CircleXIcon size={14} />}>
            Delete run
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <button type="button" data-testid="outside">
        elsewhere
      </button>
    </div>
  )
}

describe('ContextMenu', (): void => {
  test('right-click opens the menu at the pointer with menu semantics', (): void => {
    mountMenu()
    const trigger = screen.getByTestId('context-menu-trigger')
    expect(trigger).toHaveAttribute('data-state', 'closed')
    fireEvent.contextMenu(trigger, { clientX: 120, clientY: 80 })
    expect(trigger).toHaveAttribute('data-state', 'open')
    const menu = screen.getByTestId('context-menu-content')
    expect(menu).toHaveAttribute('role', 'menu')
    expect(menu).toHaveAttribute('aria-orientation', 'vertical')
  })

  test('the native context menu is suppressed inside the guarded area', (): void => {
    const onContextMenu = vi.fn()
    render(
      <ContextMenu>
        <ContextMenuTrigger onContextMenu={onContextMenu}>
          <p>canvas</p>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Export trace</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
    fireEvent.contextMenu(screen.getByTestId('context-menu-trigger'))
    expect(onContextMenu).toHaveBeenCalledTimes(1)
    expect(onContextMenu.mock.calls[0][0].defaultPrevented).toBe(true)
  })

  test('items carry the menuitem role and furniture', (): void => {
    mountMenu()
    fireEvent.contextMenu(screen.getByTestId('context-menu-trigger'))
    const items = screen.getAllByTestId('context-menu-item')
    expect(items).toHaveLength(3)
    for (const item of items) {
      expect(item).toHaveAttribute('role', 'menuitem')
    }
    expect(screen.getByRole('separator')).toBeDefined()
    expect(screen.getByTestId('context-menu-label').textContent).toBe('Run')
  })

  test('arrows move the active item and typeahead jumps to a match', async (): Promise<void> => {
    const user = userEvent.setup()
    mountMenu()
    fireEvent.contextMenu(screen.getByTestId('context-menu-trigger'))
    const menu = screen.getByTestId('context-menu-content')
    const items = screen.getAllByTestId('context-menu-item')
    expect(menu).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[0]).toHaveAttribute('data-active', 'true')
    await user.keyboard('{End}')
    expect(items[2]).toHaveAttribute('data-active', 'true')
    await user.keyboard('{Home}')
    expect(items[0]).toHaveAttribute('data-active', 'true')
    await user.keyboard('d')
    expect(items[1]).toHaveAttribute('data-active', 'true')
  })

  test('onSelect reports and closes the menu', async (): Promise<void> => {
    const user = userEvent.setup()
    const onExport = vi.fn()
    render(
      <ContextMenu>
        <ContextMenuTrigger>
          <p>canvas</p>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={onExport}>Export trace</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
    const trigger = screen.getByTestId('context-menu-trigger')
    fireEvent.contextMenu(trigger)
    await user.click(screen.getAllByTestId('context-menu-item')[0])
    expect(onExport).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })

  test('escape and outside presses close the menu', async (): Promise<void> => {
    const user = userEvent.setup()
    mountMenu()
    const trigger = screen.getByTestId('context-menu-trigger')
    fireEvent.contextMenu(trigger)
    await user.keyboard('{Escape}')
    expect(trigger).toHaveAttribute('data-state', 'closed')
    fireEvent.contextMenu(trigger)
    await user.click(screen.getByTestId('outside'))
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })

  test('disabled items do not select', async (): Promise<void> => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <ContextMenu>
        <ContextMenuTrigger>
          <p>canvas</p>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem disabled onSelect={onSelect}>
            Export trace
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
    const trigger = screen.getByTestId('context-menu-trigger')
    fireEvent.contextMenu(trigger)
    const item = screen.getAllByTestId('context-menu-item')[0]
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.click(item)
    expect(onSelect).not.toHaveBeenCalled()
    expect(trigger).toHaveAttribute('data-state', 'open')
  })

  test('the destructive variant reads as danger', (): void => {
    mountMenu()
    fireEvent.contextMenu(screen.getByTestId('context-menu-trigger'))
    const deleteItem = screen
      .getAllByTestId('context-menu-item')
      .find((item) => item.textContent === 'Delete run')
    expect(deleteItem).toBeDefined()
    expect(deleteItem as HTMLElement).toHaveClass('text-status-danger')
  })
})
