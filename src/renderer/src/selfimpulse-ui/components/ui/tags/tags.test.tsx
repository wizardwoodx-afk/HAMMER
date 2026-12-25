import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { TagInput } from './tags'

function input(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Add tag' })
}

function chips(): HTMLElement[] {
  return screen.queryAllByTestId('tag-chip')
}

describe('TagInput', (): void => {
  test('Enter commits a trimmed tag, clears the draft, and reports', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TagInput onChange={onChange} />)
    await user.type(input(), '  alpha {Enter}')
    expect(chips()).toHaveLength(1)
    expect(chips()[0]?.textContent).toContain('alpha')
    expect(input()).toHaveValue('')
    expect(onChange).toHaveBeenCalledWith(['alpha'])
  })

  test('comma commits without polluting the draft', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<TagInput />)
    await user.type(input(), 'beta,')
    expect(chips()).toHaveLength(1)
    expect(chips()[0]?.textContent).toContain('beta')
    expect(input()).toHaveValue('')
  })

  test('duplicates are refused unless allowed', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { rerender } = render(<TagInput defaultValue={['alpha']} onChange={onChange} />)
    await user.type(input(), 'alpha{Enter}')
    expect(chips()).toHaveLength(1)
    expect(onChange).not.toHaveBeenCalled()

    rerender(<TagInput defaultValue={['alpha']} allowDuplicates onChange={onChange} />)
    await user.type(input(), 'alpha{Enter}')
    expect(chips()).toHaveLength(2)
    expect(onChange).toHaveBeenCalledWith(['alpha', 'alpha'])
  })

  test('Backspace on an empty draft removes the last chip', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<TagInput defaultValue={['first', 'last']} />)
    await user.type(input(), '{Backspace}')
    expect(chips()).toHaveLength(1)
    expect(chips()[0]?.textContent).toContain('first')
  })

  test('Escape clears only the draft; the row is untouched', async (): Promise<void> => {
    const user = userEvent.setup()
    render(<TagInput defaultValue={['alpha']} />)
    await user.type(input(), 'discarded{Escape}')
    expect(input()).toHaveValue('')
    expect(chips()).toHaveLength(1)
  })

  test('max clamps the row and disables the input at the cap', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { rerender } = render(<TagInput max={2} defaultValue={['alpha']} onChange={onChange} />)
    await user.type(input(), 'omega{Enter}')
    expect(chips()).toHaveLength(2)
    expect(input()).toBeDisabled()
    expect(screen.getByTestId('tag-input')).toHaveAttribute('data-disabled', 'true')

    rerender(<TagInput max={2} value={['alpha', 'beta']} onChange={onChange} />)
    expect(input()).toBeDisabled()
    expect(chips()).toHaveLength(2)
  })

  test('the chip remove button is labelled and removes its tag', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TagInput defaultValue={['alpha', 'beta']} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'Remove beta' }))
    expect(chips()).toHaveLength(1)
    expect(chips()[0]?.textContent).toContain('alpha')
    expect(onChange).toHaveBeenCalledWith(['alpha'])
  })
})
