import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
  Field,
  FieldContent,
  FieldError,
  FieldHint,
  FieldLabel,
  useField,
  type FieldControlState
} from './field'

/** Stand-in for any control that consumes useField wiring. */
function ProbeControl(
  props: React.InputHTMLAttributes<HTMLInputElement>
): React.ReactElement {
  const field: FieldControlState = useField()
  return (
    <input
      {...props}
      data-testid="probe-control"
      id={props.id ?? field.id}
      aria-describedby={field.describedBy}
      aria-invalid={field.invalid || undefined}
      aria-required={field.required || undefined}
      disabled={props.disabled ?? field.disabled}
    />
  )
}

function mountField(props: Parameters<typeof Field>[0] = {}): ReturnType<typeof render> {
  return render(
    <Field {...props}>
      <FieldLabel>Workspace name</FieldLabel>
      <FieldContent>
        <ProbeControl />
      </FieldContent>
      <FieldHint>Shown in the run header.</FieldHint>
      <FieldError>Name is already taken.</FieldError>
    </Field>
  )
}

describe('Field', (): void => {
  test('wires label htmlFor and control aria-describedby to the hint', (): void => {
    mountField()
    const control = screen.getByTestId('probe-control')
    const label = screen.getByTestId('form-label')
    expect(label).toHaveAttribute('for', control.id)
    expect(control).toHaveAttribute('aria-describedby')
    const hint = screen.getByTestId('field-hint')
    expect(control.getAttribute('aria-describedby')).toContain(hint.id)
    expect(screen.queryByTestId('field-error')).toBeNull()
  })

  test('invalid shows the error, hides the hint, and flags the control', (): void => {
    mountField({ invalid: true })
    const control = screen.getByTestId('probe-control')
    const error = screen.getByRole('alert')
    expect(screen.queryByTestId('field-hint')).toBeNull()
    expect(control).toHaveAttribute('aria-invalid', 'true')
    expect(control.getAttribute('aria-describedby')).toContain(error.id)
  })

  test('hint returns once the error clears', (): void => {
    const { rerender } = mountField({ invalid: true })
    rerender(
      <Field>
        <FieldLabel>Workspace name</FieldLabel>
        <FieldContent>
          <ProbeControl />
        </FieldContent>
        <FieldHint>Shown in the run header.</FieldHint>
        <FieldError>Name is already taken.</FieldError>
      </Field>
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('field-hint')).toBeDefined()
    expect(screen.getByTestId('probe-control')).not.toHaveAttribute('aria-invalid', 'true')
  })

  test('required marks the label and the control', (): void => {
    mountField({ required: true })
    expect(screen.getByTestId('form-label-required')).toBeDefined()
    expect(screen.getByTestId('probe-control')).toHaveAttribute('aria-required', 'true')
  })

  test('disabled dims the label and disables the control', (): void => {
    mountField({ disabled: true })
    expect(screen.getByTestId('form-label')).toHaveAttribute('data-disabled', 'true')
    expect(screen.getByTestId('probe-control')).toBeDisabled()
  })

  test('useField degrades to inert defaults outside a field', async (): Promise<void> => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ProbeControl onChange={onChange} />)
    const control = screen.getByTestId('probe-control')
    expect(control).not.toHaveAttribute('aria-invalid')
    expect(control).not.toHaveAttribute('aria-describedby')
    await user.type(control, 'solo')
    expect(
      (onChange.mock.calls.at(-1)?.[0] as unknown as { target: { value: string } }).target.value
    ).toBe('solo')
  })
})
