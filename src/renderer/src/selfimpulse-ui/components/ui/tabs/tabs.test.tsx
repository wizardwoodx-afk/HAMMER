import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { TabsRoot, TabsList, TabsTrigger, TabsContent } from './tabs'

function mountTabs(): ReturnType<typeof render> {
  return render(
    <TabsRoot defaultValue="account">
      <TabsList aria-label="Settings sections">
        <TabsTrigger value="account">Account</TabsTrigger>
        <TabsTrigger value="billing">Billing</TabsTrigger>
        <TabsTrigger value="team">Team</TabsTrigger>
      </TabsList>
      <TabsContent value="account">Account content</TabsContent>
      <TabsContent value="billing">Billing content</TabsContent>
      <TabsContent value="team">Team content</TabsContent>
    </TabsRoot>
  )
}

describe('TabsRoot', (): void => {
  test('renders the tablist and tab roles with wired ids', (): void => {
    mountTabs()
    const list = screen.getByRole('tablist')
    expect(list).toHaveAttribute('aria-orientation', 'horizontal')
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(3)
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false')
    expect(tabs[0].id).toBeDefined()
    expect(tabs[0]).toHaveAttribute('aria-controls', `${tabs[0].id.replace('-trigger-account', '')}-panel-account`)
  })

  test('the active tab carries the indicator and data-active', (): void => {
    mountTabs()
    const account = screen.getByRole('tab', { name: 'Account' })
    expect(account).toHaveAttribute('data-active', 'true')
    expect(account.querySelector('[data-testid="tabs-indicator"]')).not.toBeNull()
  })

  test('arrow keys move selection and swap the panel (automatic activation)', async (): Promise<void> => {
    const user = userEvent.setup()
    mountTabs()
    expect(screen.getByText('Account content')).toBeDefined()
    await user.click(screen.getByRole('tab', { name: 'Account' }))
    await user.keyboard('{ArrowRight}')
    const billing = screen.getByRole('tab', { name: 'Billing' })
    expect(billing).toHaveAttribute('aria-selected', 'true')
    expect(billing).toHaveAttribute('data-active', 'true')
    expect(billing).toHaveFocus()
    expect(screen.getByText('Billing content')).toBeDefined()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true')
  })

  test('Home and End jump to the list edges', async (): Promise<void> => {
    const user = userEvent.setup()
    mountTabs()
    await user.click(screen.getByRole('tab', { name: 'Account' }))
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Team' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true')
  })

  test('only the selected tab panel is rendered', (): void => {
    mountTabs()
    const panels = screen.getAllByRole('tabpanel')
    expect(panels).toHaveLength(1)
    expect(panels[0]).toHaveTextContent('Account content')
    expect(panels[0].getAttribute('aria-labelledby')).toBe(screen.getByRole('tab', { name: 'Account' }).id)
  })

  test('controlled value switches panels from the parent', async (): Promise<void> => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    const { rerender } = render(
      <TabsRoot value="account" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>
        <TabsContent value="account">Account content</TabsContent>
        <TabsContent value="billing">Billing content</TabsContent>
      </TabsRoot>
    )
    await user.click(screen.getByRole('tab', { name: 'Billing' }))
    expect(onValueChange).toHaveBeenCalledWith('billing')
    rerender(
      <TabsRoot value="billing" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>
        <TabsContent value="account">Account content</TabsContent>
        <TabsContent value="billing">Billing content</TabsContent>
      </TabsRoot>
    )
    // The exiting account panel may still be mid-fade — assert the
    // billing panel is mounted and committed, not that the old one is gone.
    const panels = screen.getAllByRole('tabpanel')
    expect(panels.some((panel) => panel.textContent?.includes('Billing content'))).toBe(true)
    expect(screen.getByRole('tab', { name: 'Billing' })).toHaveAttribute('aria-selected', 'true')
  })
})
