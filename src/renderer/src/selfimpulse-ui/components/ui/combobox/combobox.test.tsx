import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Combobox, ComboboxContent, ComboboxInput, ComboboxOption } from './combobox'
import type { ComboboxProps } from './combobox'

function mountCombobox(props: Partial<ComboboxProps> = {}): ReturnType<typeof render> {
  return render(
    <div>
      <Combobox {...props}>
        <ComboboxInput placeholder="Search models" />
        <ComboboxContent>
          <ComboboxOption value="java">Java</ComboboxOption>
          <ComboboxOption value="javascript">JavaScript</ComboboxOption>
          <ComboboxOption value="python">Python</ComboboxOption>
          <ComboboxOption value="rust">Rust</ComboboxOption>
        </ComboboxContent>
      </Combobox>
      <button type="button" data-testid="outside">
        elsewhere
      </button>
    </div>
  )
}

describe('Combobox', (): void => {
  test('carries the combobox aria contract while typing', async (): Promise<void> => {
    const user = userEvent.setup()
    mountCombobox()
    const input = screen.getByRole('combobox')
    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    await user.type(input, 'ja')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    const listbox = screen.getByRole('listbox')
    expect(input).toHaveAttribute('aria-controls', listbox.id)
  })

  test('typing filters the listbox, prefix matches first', async (): Promise<void> => {
    const user = userEvent.setup()
    mountCombobox()
    const input = screen.getByRole('combobox')
    await user.type(input, 'ja')
    const listbox = screen.getByRole('listbox')
    const visible = within(listbox).getAllByRole('option')
    expect(visible).toHaveLength(2)
    expect(visible[0]).toHaveTextContent('Java')
    expect(visible[1]).toHaveTextContent('JavaScript')
  })

  test('the no-match status appears when nothing matches', async (): Promise<void> => {
    const user = userEvent.setup()
    mountCombobox()
    await user.type(screen.getByRole('combobox'), 'zz')
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('No matches')
    expect(screen.queryByRole('option')).toBeNull()
  })

  test('arrows move the highlight and Enter commits it', async (): Promise<void> => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    mountCombobox({ onValueChange })
    const input = screen.getByRole('combobox')
    await user.type(input, 'ja')
    const listbox = screen.getByRole('listbox')
    const visible = within(listbox).getAllByRole('option')
    await user.keyboard('{ArrowDown}')
    expect(visible[0]).toHaveAttribute('data-active', 'true')
    expect(input.getAttribute('aria-activedescendant')).toBe(visible[0].id)
    await user.keyboard('{ArrowDown}')
    expect(visible[1]).toHaveAttribute('data-active', 'true')
    await user.keyboard('{Enter}')
    expect(onValueChange).toHaveBeenLastCalledWith('javascript')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    // The input restores to the committed label.
    expect(input).toHaveValue('JavaScript')
  })

  test('clicking an option commits and reports', async (): Promise<void> => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    const onInputChange = vi.fn()
    mountCombobox({ onValueChange, onInputChange })
    const input = screen.getByRole('combobox')
    await user.click(input)
    const options = screen.getAllByRole('option')
    await user.click(options[2])
    expect(onValueChange).toHaveBeenLastCalledWith('python')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).toHaveValue('Python')
  })

  test('onInputChange reports every keystroke', async (): Promise<void> => {
    const user = userEvent.setup()
    const onInputChange = vi.fn()
    mountCombobox({ onInputChange })
    await user.type(screen.getByRole('combobox'), 'py')
    expect(onInputChange).toHaveBeenLastCalledWith('py')
    expect(onInputChange).toHaveBeenCalledTimes(2)
  })

  test('escape closes the listbox and restores the input', async (): Promise<void> => {
    const user = userEvent.setup()
    mountCombobox()
    const input = screen.getByRole('combobox')
    await user.type(input, 'jav')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Escape}')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).toHaveValue('')
  })

  test('a controlled value restores the committed label on dismissal', async (): Promise<void> => {
    const user = userEvent.setup()
    mountCombobox({ value: 'rust' })
    const input = screen.getByRole('combobox')
    await user.click(input)
    await user.type(input, 'zz')
    await user.keyboard('{Escape}')
    expect(input).toHaveValue('Rust')
    expect(input).toHaveAttribute('aria-expanded', 'false')
  })

  test('options filter on declared labels and support render-prop rows', async (): Promise<void> => {
    const user = userEvent.setup()
    render(
      <Combobox>
        <ComboboxInput placeholder="Search models" />
        <ComboboxContent>
          <ComboboxOption value="gpt" label="General Purpose Transformer">
            <span>gpt-4o</span>
          </ComboboxOption>
          <ComboboxOption value="opus" label="Opus">
            {({ active }): React.ReactNode => (
              <span data-testid="opus-row">{active ? 'OPUS-ACTIVE' : 'OPUS-IDLE'}</span>
            )}
          </ComboboxOption>
        </ComboboxContent>
      </Combobox>
    )
    const input = screen.getByRole('combobox')
    await user.type(input, 'ge')
    const gptOnly = screen.getAllByRole('option')
    expect(gptOnly).toHaveLength(1)
    expect(gptOnly[0]).toHaveTextContent('gpt-4o')
    await user.keyboard('{Escape}')
    await user.type(input, 'o')
    const options = screen.getAllByRole('option')
    // 'Opus' starts with 'o' so the prefix match wins the top slot.
    expect(options).toHaveLength(2)
    expect(options[0]).toHaveAttribute('data-active', 'false')
    expect(screen.getByTestId('opus-row').textContent).toBe('OPUS-IDLE')
    await user.keyboard('{ArrowDown}')
    expect(options[0]).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('opus-row').textContent).toBe('OPUS-ACTIVE')
  })
})
