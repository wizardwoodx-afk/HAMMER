import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { NativeSelect } from './native-select'

function mountSelect(props: Parameters<typeof NativeSelect>[0] = {}): ReturnType<typeof render> {
  return render(
    <NativeSelect label="Model" hint="Local models only" {...props}>
      <option value="glm-4.7">GLM 4.7</option>
      <option value="glm-4.7-air">GLM 4.7 Air</option>
    </NativeSelect>
  )
}

describe('NativeSelect', (): void => {
  test('renders a combobox with its options', (): void => {
    mountSelect()
    expect(screen.getByTestId('native-select')).toBeDefined()
    const select = screen.getByRole('combobox')
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(select).toHaveDisplayValue('GLM 4.7')
  })

  test('change events report the picked value', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    mountSelect({ onChange })
    await user.selectOptions(screen.getByRole('combobox'), 'glm-4.7-air')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0].target.value).toBe('glm-4.7-air')
  })

  test('label wires to the select by id', (): void => {
    mountSelect()
    const select = screen.getByRole('combobox')
    const label = screen.getByText('Model')
    expect(label).toHaveAttribute('for', select.id)
    expect(screen.getByLabelText('Model')).toBe(select)
  })

  test('hint renders under the control', (): void => {
    mountSelect()
    expect(screen.getByTestId('native-select-hint').textContent).toBe('Local models only')
  })

  test('disabled selects refuse interaction', (): void => {
    mountSelect({ disabled: true })
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(screen.getByTestId('native-select-input').className).toContain('opacity-40')
  })

  test('controlled value passes through to the element', (): void => {
    mountSelect({ value: 'glm-4.7-air' })
    expect(screen.getByRole('combobox')).toHaveDisplayValue('GLM 4.7 Air')
  })
})
