import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { FormLabel } from './label'

describe('FormLabel', (): void => {
  test('renders a label element wired to the control by htmlFor', (): void => {
    render(
      <>
        <FormLabel htmlFor="model">Model</FormLabel>
        <input id="model" />
      </>
    )
    const label = screen.getByTestId('form-label')
    expect(label.tagName).toBe('LABEL')
    expect(label).toHaveAttribute('for', 'model')
    expect(screen.getByLabelText('Model')).toBeDefined()
  })

  test('required labels append the status-danger asterisk', (): void => {
    render(<FormLabel htmlFor="x" required>API key</FormLabel>)
    const marker = screen.getByTestId('form-label-required')
    expect(marker).toBeDefined()
    expect(marker.textContent).toBe('*')
    expect(marker.className).toContain('text-status-danger')
  })

  test('optional labels omit the marker entirely', (): void => {
    render(<FormLabel htmlFor="x">API key</FormLabel>)
    expect(screen.queryByTestId('form-label-required')).toBeNull()
    expect(screen.getByTestId('form-label').textContent).toBe('API key')
  })

  test('micro mode switches to the mono uppercase voice', (): void => {
    render(<FormLabel htmlFor="x" micro>Endpoint</FormLabel>)
    const className = screen.getByTestId('form-label').className
    expect(className).toContain('font-mono')
    expect(className).toContain('uppercase')
    expect(className).toContain('tracking-[0.14em]')
  })

  test('disabled labels dim and expose data-disabled', (): void => {
    render(<FormLabel htmlFor="x" disabled>Endpoint</FormLabel>)
    const label = screen.getByTestId('form-label')
    expect(label).toHaveAttribute('data-disabled', 'true')
    expect(label.className).toContain('opacity-40')
  })
})
