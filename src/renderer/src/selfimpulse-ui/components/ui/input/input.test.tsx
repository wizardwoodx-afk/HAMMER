import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { SearchIcon } from '../../icons'
import { Field, FieldError, FieldHint, FieldLabel } from '../field'
import { Input } from './input'

describe('Input', (): void => {
  test('renders with native props forwarded', (): void => {
    render(
      <Input type="email" inputMode="email" placeholder="name@studio.si" readOnly data-name="email" />
    )
    const input = screen.getByRole('textbox')
    expect(input).toHaveAttribute('type', 'email')
    expect(input).toHaveAttribute('inputmode', 'email')
    expect(input).toHaveAttribute('placeholder', 'name@studio.si')
    expect(input).toHaveAttribute('readonly')
    expect(screen.getByTestId('input')).toBeDefined()
  })

  test('leading icon renders inset and adjusts input padding', (): void => {
    render(<Input leadingIcon={<SearchIcon size={15} />} />)
    expect(screen.getByTestId('input-leading-icon')).toHaveClass('pointer-events-none')
    expect(screen.getByRole('textbox')).toHaveClass('pl-8')
    expect(screen.getByRole('textbox')).not.toHaveClass('pl-3')
  })

  test('invalid state adds the danger border and aria-invalid', (): void => {
    render(<Input invalid />)
    expect(screen.getByTestId('input')).toHaveClass('border-status-danger')
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true')
  })

  test('disabled attribute lands on the input and dims the frame', (): void => {
    render(<Input disabled />)
    expect(screen.getByRole('textbox')).toBeDisabled()
    expect(screen.getByTestId('input')).toHaveAttribute('data-disabled', 'true')
  })

  test('typing fires onChange with the typed value', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Input onChange={onChange} />)
    await user.type(screen.getByRole('textbox'), 'tok_9f2')
    expect(onChange).toHaveBeenCalledTimes(7)
    expect(
      (onChange.mock.calls.at(-1)?.[0] as unknown as { target: { value: string } }).target.value
    ).toBe('tok_9f2')
  })

  test('monospace variant switches the input voice', (): void => {
    render(<Input monospace defaultValue="1,024 tokens" readOnly />)
    expect(screen.getByRole('textbox')).toHaveClass('font-mono')
  })

  test('inside a Field it inherits wiring from the context', (): void => {
    render(
      <Field invalid>
        <FieldLabel>API key</FieldLabel>
        <Input />
        <FieldHint>Scoped to this workspace.</FieldHint>
        <FieldError>Key is malformed.</FieldError>
      </Field>
    )
    const input = screen.getByRole('textbox')
    expect(screen.getByTestId('form-label')).toHaveAttribute('for', input.id)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id)
  })
})
