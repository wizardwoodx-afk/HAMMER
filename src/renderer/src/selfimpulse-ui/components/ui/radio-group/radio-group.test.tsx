import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Radio, RadioGroup } from './radio-group'

function mountGroup(
  props: Partial<Parameters<typeof RadioGroup>[0]> = {}
): ReturnType<typeof render> {
  return render(
    <RadioGroup aria-label="Model" defaultValue="small" {...props}>
      <Radio value="small" description="Fast drafts, cheaper runs.">
        Sonnet
      </Radio>
      <Radio value="large">Opus</Radio>
      <Radio value="xlarge" disabled>
        Custom
      </Radio>
    </RadioGroup>
  )
}

function item(name: string): HTMLElement {
  return screen.getByRole('radio', { name })
}

describe('RadioGroup', (): void => {
  test('checks an item on click and reports the commit', async (): Promise<void> => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    mountGroup({ onValueChange })
    await user.click(item('Opus'))
    expect(item('Opus')).toHaveAttribute('aria-checked', 'true')
    expect(item('Sonnet')).toHaveAttribute('aria-checked', 'false')
    expect(onValueChange).toHaveBeenCalledWith('large')
  })

  test('arrow keys move the selection, not just focus', async (): Promise<void> => {
    const user = userEvent.setup()
    mountGroup()
    item('Sonnet').focus()
    await user.keyboard('{ArrowDown}')
    expect(item('Opus')).toHaveAttribute('aria-checked', 'true')
    expect(item('Opus')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    // The disabled Custom is skipped — the selection wraps to Sonnet.
    expect(item('Sonnet')).toHaveAttribute('aria-checked', 'true')
    expect(item('Sonnet')).toHaveFocus()
    expect(item('Custom')).toHaveAttribute('aria-checked', 'false')
  })

  test('the checked radio owns the tab stop', (): void => {
    mountGroup()
    expect(item('Sonnet')).toHaveAttribute('tabindex', '0')
    expect(item('Opus')).toHaveAttribute('tabindex', '-1')
    expect(item('Custom')).toHaveAttribute('tabindex', '-1')
  })

  test('descriptions render and wire through aria-describedby', (): void => {
    mountGroup()
    const sonnet = item('Sonnet')
    const description = screen.getByTestId('radio-description')
    expect(description).toHaveTextContent('Fast drafts, cheaper runs.')
    expect(sonnet.getAttribute('aria-describedby')).toContain(description.id)
  })

  test('a disabled radio is skipped by arrows and clicks', async (): Promise<void> => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    mountGroup({ defaultValue: 'large', onValueChange })
    item('Opus').focus()
    await user.keyboard('{ArrowDown}')
    expect(item('Sonnet')).toHaveAttribute('aria-checked', 'true')
    await user.click(item('Custom'))
    expect(item('Custom')).toHaveAttribute('aria-checked', 'false')
    expect(onValueChange).not.toHaveBeenCalledWith('xlarge')
  })

  test('horizontal orientation lays the items in a row', (): void => {
    mountGroup({ orientation: 'horizontal' })
    expect(screen.getByRole('radiogroup')).toHaveClass('flex-row')
  })

  test('invalid group flags aria-invalid on the container', (): void => {
    mountGroup({ invalid: true })
    const group = screen.getByRole('radiogroup')
    expect(group).toHaveAttribute('aria-invalid', 'true')
    expect(group).toHaveAttribute('data-invalid', 'true')
  })
})
